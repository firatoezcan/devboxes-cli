import { afterAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { cliEntrypoint, fixtureDirectory, runCli, unusedOrigin } from "./test/run-cli";

describe("devboxes runner listen", () => {
  const runnerTokenFile = join(fixtureDirectory, "runner-token");
  const engine = { name: "Test Engine", gateway: "127.0.0.1" };
  const fixtureDocker = { DOCKER_HOST: `unix://${join(fixtureDirectory, "docker.sock")}` };
  const containers = new Map<
    string,
    {
      Id: string;
      Image: string;
      State: object;
      Config: { Env: string[]; Labels: Record<string, string> };
    }
  >();
  const fixtureRunnerId = "runner-fixture";
  const containerChanges: string[] = [];
  const vanishing = new Set<string>();
  const workspaces: string[] = [];
  const imageRemovals: string[] = [];
  let removalFails = false;
  let imagesSize: Record<"before" | "after", () => Response>;
  type RemovalAnswer = { Untagged?: string; Deleted?: string }[];
  let removalAnswer: RemovalAnswer;
  let imagePulls = 0;
  let stalledPull: ReturnType<typeof Promise.withResolvers<void>> | null = null;
  // @ts-expect-error
  const docker = Bun.serve({
    unix: join(fixtureDirectory, "docker.sock"),
    idleTimeout: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/events")) return new Response(new ReadableStream());
      if (pathname.endsWith("/containers/json")) {
        const wanted: string[] = JSON.parse(
          new URL(request.url).searchParams.get("filters") ?? "{}",
        ).label;
        return Response.json(
          [...containers.values()]
            .filter(({ Config }) =>
              wanted.every((label) => {
                const [name = "", value] = label.split("=");
                return Config.Labels[name] === value;
              }),
            )
            .map(({ Id, Config }) => ({ Id, Labels: Config.Labels })),
        );
      }
      const inspected = /\/containers\/([^/]+)\/json$/.exec(pathname);
      if (inspected && containers.has(inspected[1]!))
        return Response.json(containers.get(inspected[1]!));
      if (pathname.includes("/containers/") && !inspected) {
        if (request.method !== "GET")
          containerChanges.push(`${request.method} ${pathname.replace(/^\/v[\d.]+/, "")}`);
        for (const id of vanishing) if (pathname.includes(id)) containers.delete(id);
        return new Response(null, { status: 204 });
      }
      if (pathname.endsWith("/info"))
        return Response.json({
          ID: "test-engine",
          OperatingSystem: engine.name,
          Architecture: "aarch64",
          SecurityOptions: [],
          NCPU: 8,
          MemTotal: 16 * 1024 ** 3,
          MemoryLimit: true,
          CpuCfsQuota: true,
        });
      if (pathname.endsWith("/networks/bridge"))
        return Response.json({ IPAM: { Config: [{ Gateway: engine.gateway }] } });
      if (/\/containers\/[^/]+\/json$/.test(pathname))
        return Response.json({ message: "No such container" }, { status: 404 });
      if (pathname.endsWith("/system/df"))
        return (imageRemovals.length === 0 ? imagesSize.before : imagesSize.after)();
      if (pathname.endsWith("/images/json"))
        return Response.json(workspaces.map((name) => ({ Id: name, RepoTags: [name] })));
      if (pathname.includes("/images/") && request.method === "DELETE") {
        imageRemovals.push(decodeURIComponent(pathname.split("/images/")[1]!));
        return removalFails
          ? Response.json({ message: "The disk can't be written." }, { status: 500 })
          : Response.json(removalAnswer);
      }
      if (/\/images\/.+\/json$/.test(pathname))
        return Response.json({ message: "No such image" }, { status: 404 });
      if (pathname.endsWith("/images/create")) {
        imagePulls += 1;
        if (stalledPull) {
          const stalled = stalledPull;
          return new Response(
            new ReadableStream({
              start: (controller) =>
                controller.enqueue(
                  new TextEncoder().encode('{"status":"Pulling fs layer","id":"a"}\n'),
                ),
              cancel: () => stalled.resolve(),
            }),
          );
        }
      }
      return Response.json({ message: `Unexpected ${pathname}` }, { status: 500 });
    },
  });
  afterAll(() => docker.stop(true));
  const listenTo = async (origin: string) => [
    "--api",
    origin,
    "runner",
    "listen",
    "--token-file",
    runnerTokenFile,
    "--state-directory",
    await mkdtemp(join(fixtureDirectory, "state-")),
  ];
  const until = async (condition: () => boolean) => {
    while (!condition()) await Bun.sleep(50);
  };
  const absentExecutor = (request: Request) => ({
    sha256: "0".repeat(64),
    version: "test",
    url: `${new URL(request.url).origin}/executor`,
  });
  const wakeFrame = new TextEncoder().encode("event: wake\ndata: null\n\n");
  const spawnListener = async (
    origin: string,
    env: Record<string, string | undefined> = {},
    flags: string[] = [],
    refuseEvents?: () => Response,
    identity: { name?: string; organization?: string } = {},
  ) => {
    await writeFile(runnerTokenFile, "devboxes_runner_fixture\n", { mode: 0o600 });
    const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
    let refusal: Response | null = null;
    const front = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/internal/execution/runners/identify")
          return refusal?.clone() ?? Response.json({ id: fixtureRunnerId, ...identity });
        if (url.pathname === "/api/internal/execution/runners/events") {
          if (refuseEvents) return refuseEvents();
          let opened: ReadableStreamDefaultController<Uint8Array> | undefined;
          return new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                opened = controller;
                streams.add(controller);
                controller.enqueue(wakeFrame);
              },
              cancel: () => {
                if (opened) streams.delete(opened);
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        const answer = await fetch(new URL(`${url.pathname}${url.search}`, origin), {
          method: request.method,
          headers: request.headers,
          body: request.method === "GET" ? undefined : await request.arrayBuffer(),
          redirect: "manual",
        });
        if (answer.status === 401 || answer.status === 403) refusal = answer.clone();
        return answer;
      },
    });
    const listener = Bun.spawn(
      [process.execPath, cliEntrypoint, ...(await listenTo(front.url.origin)), ...flags],
      {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, ...fixtureDocker, ...env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const output = { stdout: "", stderr: "" };
    const reading = Promise.all(
      (["stdout", "stderr"] as const).map((name) =>
        listener[name].pipeThrough(new TextDecoderStream()).pipeTo(
          new WritableStream({
            write: (chunk) => {
              output[name] += chunk;
            },
          }),
        ),
      ),
    );
    return {
      listener,
      output,
      wake: () => {
        for (const stream of streams) stream.enqueue(wakeFrame);
      },
      [Symbol.asyncDispose]: async () => {
        listener.kill();
        await listener.exited;
        await reading;
        await front.stop(true);
      },
    };
  };

  it("retries a server error and a 404 after its first answered request, and stops without finishing its wait", async () => {
    const serve = (failure: {
      path: "assignments" | "claim";
      status: number;
      code: string;
      message: string;
    }) => {
      const requests = { failed: false, retried: false };
      return {
        requests,
        server: Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: (request) => {
            const path = new URL(request.url).pathname.split("/").at(-1);
            if (path === failure.path && !requests.failed) {
              requests.failed = true;
              const { status, code, message } = failure;
              return Response.json({ error: { code, message } }, { status });
            }
            if (requests.failed) requests.retried = true;
            return path === "assignments"
              ? Response.json({ tasks: [] })
              : Response.json({ task: null, executor: null });
          },
        }),
      };
    };
    const serverErrorApi = serve({
      path: "assignments",
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "The API is restarting.",
    });
    const lateNotFoundApi = serve({
      path: "claim",
      status: 404,
      code: "TASK_NOT_FOUND",
      message: "The Task is not assigned.",
    });
    try {
      await using serverError = await spawnListener(serverErrorApi.server.url.origin);
      await using lateNotFound = await spawnListener(lateNotFoundApi.server.url.origin);
      const runners = [serverError, lateNotFound];
      await until(
        () =>
          (serverErrorApi.requests.retried && lateNotFoundApi.requests.retried) ||
          runners.some((runner) => runner.listener.exitCode !== null),
      );

      expect(serverError.output.stderr).toContain(
        "SERVICE_UNAVAILABLE (HTTP 503): The API is restarting.",
      );
      expect(lateNotFound.output.stderr).toContain(
        "TASK_NOT_FOUND (HTTP 404): The Task is not assigned.",
      );
      for (const runner of runners) {
        const stopping = performance.now();
        runner.listener.kill("SIGTERM");
        expect(await runner.listener.exited).toBe(0);
        expect(performance.now() - stopping).toBeLessThan(2_000);
      }
    } finally {
      await Promise.all([serverErrorApi.server.stop(true), lateNotFoundApi.server.stop(true)]);
    }
  }, 30_000);

  it.each([
    [
      { name: "Office computer", organization: "Kontor" },
      "Runner Office computer is online for Kontor.\n",
    ],
    [{}, "This Runner is online.\n"],
  ])(
    "says which Runner is online and for whom, as far as devboxes tells it: %j",
    async (identity, said) => {
      using api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
          Response.json(
            new URL(request.url).pathname.endsWith("/assignments")
              ? { tasks: [] }
              : { task: null, executor: null },
          ),
      });
      await using runner = await spawnListener(api.url.origin, {}, [], undefined, identity);
      await until(() => runner.output.stdout !== "" || runner.listener.exitCode !== null);

      expect(runner.output.stdout).toBe(said);
    },
  );

  it("says it's online once devboxes answers, and again only after an outage", async () => {
    let answered = 0;
    let down = false;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        if (down) {
          down = false;
          return Response.json(
            { error: { code: "SERVICE_UNAVAILABLE", message: "The API is restarting." } },
            { status: 503 },
          );
        }
        if (new URL(request.url).pathname.endsWith("/assignments"))
          return Response.json({ tasks: [] });
        answered += 1;
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    const looked = (times: number) =>
      until(() => answered >= times || runner.listener.exitCode !== null);
    await looked(1);
    await Bun.sleep(200);
    runner.wake();
    await looked(2);
    await Bun.sleep(200);
    const online = runner.output.stdout;
    down = true;
    runner.wake();
    await looked(3);
    await Bun.sleep(200);

    expect([online, runner.output.stdout]).toEqual([
      "This Runner is online.\n",
      "This Runner is online.\nThis Runner is online.\n",
    ]);
  }, 60_000);

  it.each([
    ["fails too", true],
    ["succeeds", false],
  ])(
    "drops a failed look's wait when something else wakes it first and that look %s",
    async (_outcome, stillAway) => {
      const looks: number[] = [];
      using api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          if (!new URL(request.url).pathname.endsWith("/assignments"))
            return Response.json({ task: null, executor: null });
          looks.push(Date.now());
          return looks.length === 1 || stillAway
            ? Response.json(
                { error: { code: "SERVICE_UNAVAILABLE", message: "The API is restarting." } },
                { status: 503 },
              )
            : Response.json({ tasks: [] });
        },
      });
      await using runner = await spawnListener(api.url.origin);
      const looked = (times: number) =>
        until(() => looks.length >= times || runner.listener.exitCode !== null);
      await looked(1);
      await Bun.sleep(1_000);
      runner.wake();
      await looked(2);
      await Bun.sleep(10_000);

      const [, second = 0] = looks;
      expect(looks.filter((at) => at < second + 10_000)).toHaveLength(2);
    },
    30_000,
  );

  it("reports and removes a container that finished before the stop, and lets go of the Runner without calling its Task running", async () => {
    const taskId = crypto.randomUUID();
    const calls: string[] = [];
    let claims = 0;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({
            tasks:
              containers.has(`devboxes-task-${taskId}`) && !calls.includes("stopped")
                ? [assigned(taskId, "succeeded")]
                : [],
          });
        if (path === "reconcile") {
          calls.push(((await request.json()) as { observation: string }).observation);
          return Response.json({ status: "succeeded" });
        }
        if (path === "release") {
          const released = calls.includes("stopped");
          calls.push("release");
          return Response.json(
            released
              ? { released }
              : { released, heldUntil: new Date(Date.now() + 600_000).toISOString() },
          );
        }
        claims += 1;
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => claims > 0 || runner.listener.exitCode !== null);
    await Bun.sleep(200);
    containers.set(`devboxes-task-${taskId}`, executor(taskId, "exited"));
    runner.listener.kill("SIGINT");
    const exitCode = await runner.listener.exited;
    containers.delete(`devboxes-task-${taskId}`);

    expect({
      exitCode,
      calls,
      removed: containerChanges.filter((change) => change.includes(taskId)),
      said: runner.output.stdout,
    }).toEqual({
      exitCode: 0,
      calls: ["stopped", "release"],
      removed: [`DELETE /containers/devboxes-task-${taskId}`],
      said: `This Runner is online.\nTask ${taskId} ended as succeeded.\n`,
    });
  }, 30_000);

  it("says each Task's end once, and at a stop until when a running Task holds the Runner, in the computer's own time", async () => {
    const ended = crypto.randomUUID();
    containers.set(`devboxes-task-${ended}`, executor(ended, "exited"));
    const observations: string[] = [];
    let claims = 0;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({
            tasks: observations.includes("absent") ? [] : [assigned(ended, "succeeded")],
          });
        if (path === "reconcile") {
          observations.push(((await request.json()) as { observation: string }).observation);
          containers.delete(`devboxes-task-${ended}`);
          return Response.json({ status: "succeeded" });
        }
        if (path === "release")
          return Response.json({ released: false, heldUntil: "2026-12-24T18:47:28.990Z" });
        claims += 1;
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin, { TZ: "Europe/Berlin" });
    await until(() => claims > 0 || runner.listener.exitCode !== null);
    await Bun.sleep(200);
    runner.wake();
    await until(() => observations.includes("absent") || runner.listener.exitCode !== null);
    runner.listener.kill("SIGINT");
    await runner.listener.exited;

    expect({ observations, said: runner.output.stdout }).toEqual({
      observations: ["stopped", "absent"],
      said: [
        `Task ${ended} ended as succeeded.`,
        "This Runner is online.",
        "Tasks still run on this machine, so the Runner stays held until 19:47. Run devboxes runner listen here again to finish them.",
        "",
      ].join("\n"),
    });
  }, 30_000);

  it("ends when another listener holds its Runner, and says until when in the computer's own time", async () => {
    const heldUntil = "2026-12-24T18:47:28.990Z";
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json(
          {
            error: {
              code: "RUNNER_LISTENING_ELSEWHERE",
              message: `Another devboxes runner listen holds this Runner. Stop that listener, or wait until ${heldUntil}, when its hold lapses, then run devboxes runner listen again.`,
              details: { heldUntil },
            },
          },
          { status: 409 },
        ),
    });
    await using runner = await spawnListener(api.url.origin, { TZ: "Europe/Berlin" });
    const exitCode = await runner.listener.exited;
    await until(() => runner.output.stderr.includes("\n"));

    expect({ exitCode, said: runner.output.stderr.split("\n")[0] }).toEqual({
      exitCode: 1,
      said: "RUNNER_LISTENING_ELSEWHERE (HTTP 409): Another devboxes runner listen holds this Runner. Stop that listener, or wait until 19:47, when its hold lapses, then run devboxes runner listen again.",
    });
  }, 30_000);

  it("says why it lost the API's wake stream, once, and keeps asking for work", async () => {
    let claims = 0;
    let streamRefusals = 0;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        if (new URL(request.url).pathname.endsWith("/assignments"))
          return Response.json({ tasks: [] });
        claims += 1;
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin, {}, [], () => {
      streamRefusals += 1;
      return Response.json(
        { error: { code: "SERVICE_UNAVAILABLE", message: "The wake stream is restarting." } },
        { status: 503 },
      );
    });
    await until(() => (streamRefusals >= 2 && claims >= 2) || runner.listener.exitCode !== null);

    expect({
      exitCode: runner.listener.exitCode,
      said: runner.output.stderr.match(
        /devboxes lost the API's wake stream, and reads it again: .*The wake stream is restarting\./g,
      )?.length,
    }).toEqual({ exitCode: null, said: 1 });
  }, 60_000);

  it.each([
    ["key file it was given", false],
    ["key it saved", true],
  ])(
    "keeps trying with the %s while it can't reach the API, and names the address in each line about it",
    async (_key, saved) => {
      const config = await mkdtemp(join(fixtureDirectory, "away-"));
      const savedKeyFile = join(config, "devboxes", "runner", "token");
      await mkdir(dirname(savedKeyFile), { recursive: true, mode: 0o700 });
      await writeFile(saved ? savedKeyFile : runnerTokenFile, "devboxes_runner_fixture\n", {
        mode: 0o600,
      });
      const listener = Bun.spawn(
        [
          process.execPath,
          cliEntrypoint,
          ...(saved ? ["--api", unusedOrigin, "runner", "listen"] : await listenTo(unusedOrigin)),
        ],
        {
          cwd: join(import.meta.dir, ".."),
          env: { ...process.env, ...fixtureDocker, XDG_CONFIG_HOME: config },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
        },
      );
      let said = "";
      for await (const chunk of listener.stderr.pipeThrough(new TextDecoderStream())) {
        said += chunk;
        if (said.split("\n").length > 2) listener.kill();
      }

      expect(said.trim().split("\n").slice(0, 2).sort()).toEqual(
        [
          "^Looking for work again in \\d+s: COMMAND_FAILED: ECONNREFUSED: ",
          "^devboxes lost the API's wake stream, and reads it again: ECONNREFUSED: ",
        ].map((line) => expect.stringMatching(new RegExp(`${line}.+ \\(${unusedOrigin}\\)$`))),
      );
    },
    30_000,
  );

  it("asks again with backoff at an answer it can't read, says so once with the install link, and recovers once the answer reads", async () => {
    let claims = 0;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        if (new URL(request.url).pathname.endsWith("/assignments"))
          return Response.json({ tasks: [] });
        claims += 1;
        return claims <= 2
          ? Response.json({ task: { id: 7 }, executor: null })
          : Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => claims >= 3 || runner.listener.exitCode !== null);

    expect({
      exitCode: runner.listener.exitCode,
      notices: runner.output.stderr.match(/This devboxes CLI can't read the claim response/g)
        ?.length,
    }).toEqual({ exitCode: null, notices: 1 });
    expect(runner.output.stderr).toMatch(
      /This devboxes CLI can't read the claim response \(.*\/task.*\)\. Install the current CLI from https:\/\/devboxes\.ai\/install\./,
    );
  }, 60_000);

  it.each([
    {
      refusal: { status: 404, code: "TASK_NOT_FOUND", message: "The Task does not exist." },
      outcome: { exitCode: null, logged: 1 },
    },
    {
      refusal: { status: 401, code: "UNAUTHORIZED", message: "The Runner key was revoked." },
      outcome: { exitCode: 1, logged: 0 },
    },
  ])(
    "reports a start that failed before its container existed again after a server error, and logs a refusal of the report with HTTP $refusal.status only if the refusal leaves the listener running",
    async ({ refusal, outcome }) => {
      const taskId = crypto.randomUUID();
      const reports: unknown[] = [];
      let claims = 0;
      using api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
          const path = new URL(request.url).pathname.split("/").at(-1);
          if (path === "assignments") return Response.json({ tasks: [] });
          if (path === "claim") {
            claims += 1;
            const executor = absentExecutor(request);
            if (claims > 1) return Response.json({ task: null, executor });
            return Response.json({
              executor,
              task: {
                id: taskId,
                executorId: null,
                containerId: null,
                status: "queued",
                image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
                platform: "linux/amd64",
                machineSize: "medium",
                projectId: "cli-project",
                toolCache: { organizationId: "cli-test", paths: [] },
                daemon: executor,
                claudeCode: null,
                traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
              },
            });
          }
          if (path === "reconcile") {
            reports.push(await request.json());
            return reports.length === 1
              ? Response.json(
                  { error: { code: "SERVICE_UNAVAILABLE", message: "The API is restarting." } },
                  { status: 503 },
                )
              : Response.json(
                  { error: { code: refusal.code, message: refusal.message } },
                  { status: refusal.status },
                );
          }
          return new Response(null, { status: 404 });
        },
      });
      await using runner = await spawnListener(api.url.origin);

      await until(
        () =>
          runner.output.stderr.includes(`The report about Task ${taskId} was refused`) ||
          claims >= 2 ||
          runner.listener.exitCode !== null,
      );

      const report = {
        taskId,
        observation: "start-failed",
        reason: expect.stringMatching(
          /^127\.0\.0\.1:\d+ answered 404 to the download of devboxes-executor\.$/,
        ),
      };
      expect({
        reports,
        exitCode: runner.listener.exitCode,
        logged:
          runner.output.stderr.split(`The report about Task ${taskId} was refused`).length - 1,
      }).toEqual({ reports: [report, report], ...outcome });
    },
    60_000,
  );

  it("says which Task couldn't start and which address refused its download, and blames no request to the API", async () => {
    const taskId = crypto.randomUUID();
    const reasons: string[] = [];
    let claims = 0;
    const daemon = {
      sha256: "0".repeat(64),
      version: "test",
      url: `${unusedOrigin}/blobs/devboxes-executor`,
    };
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments") return Response.json({ tasks: [] });
        if (path === "reconcile") {
          reasons.push(((await request.json()) as { reason: string }).reason);
          return Response.json({ status: "queued" });
        }
        claims += 1;
        return Response.json({
          executor: daemon,
          task:
            claims > 1
              ? null
              : {
                  ...assigned(taskId, "queued"),
                  image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
                  platform: "linux/amd64",
                  machineSize: "medium",
                  projectId: "cli-project",
                  toolCache: { organizationId: "cli-test", paths: [] },
                  daemon,
                  claudeCode: null,
                  traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
                },
        });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => claims > 1 || runner.listener.exitCode !== null);

    const refused = `ECONNREFUSED: .+ \\(${unusedOrigin}\\)`;
    expect({
      reasons,
      said: [...new Set(runner.output.stderr.trim().split("\n"))],
    }).toEqual({
      reasons: [expect.stringMatching(new RegExp(`^${refused}$`))],
      said: [
        `^Downloading executor test ahead of its Tasks failed: ${refused}$`,
        `^Looking for work again in \\d+s: COMMAND_FAILED: Task ${taskId} couldn't start: ${refused}$`,
      ].map((line) => expect.stringMatching(new RegExp(line))),
    });
  }, 60_000);

  it("reports each Task's executor on its own, so a report the API refuses holds up no other Task", async () => {
    const [refused, accepted] = [crypto.randomUUID(), crypto.randomUUID()];
    const reports: { taskId: string; observation: string }[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        const executor = absentExecutor(request);
        if (path === "assignments")
          return Response.json({
            tasks: [refused, accepted].map((id) => ({
              id,
              executorId: null,
              containerId: null,
              status: "succeeded",
              image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
              platform: "linux/amd64",
              machineSize: "medium",
              projectId: "cli-project",
              toolCache: { organizationId: "cli-test", paths: [] },
              daemon: executor,
              claudeCode: null,
              traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
            })),
          });
        if (path === "claim") return Response.json({ task: null, executor });
        if (path === "reconcile") {
          const report = (await request.json()) as { taskId: string; observation: string };
          reports.push(report);
          return report.taskId === refused
            ? Response.json(
                {
                  error: {
                    code: "EXECUTOR_IDENTITY_CONFLICT",
                    message: "A different executor already owns this Task.",
                  },
                },
                { status: 409 },
              )
            : Response.json({ status: "succeeded" });
        }
        return new Response(null, { status: 404 });
      },
    });
    await using runner = await spawnListener(api.url.origin);

    await until(
      () =>
        reports.some(({ taskId }) => taskId === accepted) ||
        runner.output.stderr.split("Looking for work again in").length > 2 ||
        runner.listener.exitCode !== null,
    );

    expect({
      reported: reports.slice(0, 2).map(({ taskId, observation }) => ({ taskId, observation })),
      refusal: runner.output.stderr.includes(
        `The report about Task ${refused} was refused: EXECUTOR_IDENTITY_CONFLICT (HTTP 409)`,
      ),
    }).toEqual({
      reported: [
        { taskId: refused, observation: "absent" },
        { taskId: accepted, observation: "absent" },
      ],
      refusal: true,
    });
  }, 60_000);

  const executor = (taskId: string, state: "exited" | "created") => ({
    Id: `devboxes-task-${taskId}`,
    Config: {
      Env: [`DEVBOX_EXECUTOR_ID=devboxes-task-${taskId}`],
      Labels: { "devboxes.task": taskId, "devboxes.runner": fixtureRunnerId },
    },
    Image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
    State: {
      Status: state,
      Running: false,
      StartedAt: state === "exited" ? "2026-11-04T10:00:00Z" : "0001-01-01T00:00:00Z",
    },
  });
  const assigned = (id: string, status: string) => ({
    id,
    executorId: `devboxes-task-${id}`,
    containerId: null,
    status,
  });

  it("reports a finished Task's executor also while another Task's container doesn't start", async () => {
    const [refused, finished] = [crypto.randomUUID(), crypto.randomUUID()];
    containers.set(`devboxes-task-${refused}`, executor(refused, "created"));
    containers.set(`devboxes-task-${finished}`, executor(finished, "exited"));
    const reports: { taskId: string; observation: string }[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({
            tasks: [assigned(refused, "queued"), assigned(finished, "succeeded")],
          });
        if (path === "reconcile") {
          const { taskId, observation } = (await request.json()) as (typeof reports)[number];
          reports.push({ taskId, observation });
          return Response.json({ status: taskId === refused ? "queued" : "succeeded" });
        }
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(
      () =>
        runner.output.stderr.includes("Looking for work again in") ||
        runner.listener.exitCode !== null,
    );
    containers.delete(`devboxes-task-${refused}`);

    expect({ reports: reports.slice(0, 2), said: runner.output.stderr }).toEqual({
      reports: [
        { taskId: refused, observation: "created" },
        { taskId: finished, observation: "stopped" },
      ],
      said: expect.stringContaining(`Task ${refused} couldn't start: Docker answered (HTTP code`),
    });
  }, 30_000);

  it("names and reports every Task whose container Docker refuses to start, and removes each container", async () => {
    const refused = [crypto.randomUUID(), crypto.randomUUID()];
    for (const taskId of refused)
      containers.set(`devboxes-task-${taskId}`, executor(taskId, "created"));
    const waiting = new Set<string>(refused);
    const reports: object[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({ tasks: [...waiting].map((id) => assigned(id, "queued")) });
        if (path === "reconcile") {
          const report = (await request.json()) as { taskId: string; observation: string };
          if (report.observation === "start-failed") {
            reports.push(report);
            waiting.delete(report.taskId);
            containers.delete(`devboxes-task-${report.taskId}`);
          }
          return Response.json({ status: "queued" });
        }
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(
      () =>
        runner.output.stderr.split("Looking for work again in").length > 2 ||
        runner.listener.exitCode !== null,
    );

    expect({ reports, said: runner.output.stderr.trim().split("\n") }).toEqual({
      reports: refused.map((taskId) => ({
        taskId,
        observation: "start-failed",
        reason: expect.stringMatching(/^Docker answered \(HTTP code/),
        executorId: `devboxes-task-${taskId}`,
        containerId: `devboxes-task-${taskId}`,
      })),
      said: refused.map((taskId) =>
        expect.stringContaining(`Task ${taskId} couldn't start: Docker answered (HTTP code`),
      ),
    });
    expect(containerChanges).toEqual(
      expect.arrayContaining(refused.map((taskId) => `DELETE /containers/devboxes-task-${taskId}`)),
    );
  }, 60_000);

  it("reports a container that vanished at its start as absent, and not as a failed start", async () => {
    const taskId = crypto.randomUUID();
    containers.set(`devboxes-task-${taskId}`, executor(taskId, "created"));
    vanishing.add(`devboxes-task-${taskId}`);
    const observations: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({
            tasks: observations.includes("absent") ? [] : [assigned(taskId, "queued")],
          });
        if (path === "reconcile") {
          observations.push(((await request.json()) as { observation: string }).observation);
          return Response.json({ status: "queued" });
        }
        return Response.json({ task: null, executor: null });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => observations.includes("absent") || runner.listener.exitCode !== null);

    expect(observations).toEqual(["created", "absent"]);
  }, 30_000);

  it("leaves a Task whose Run status it doesn't know, and its executor, as they are, and says so once", async () => {
    const [unknown, known] = [crypto.randomUUID(), crypto.randomUUID()];
    containers.set(`devboxes-task-${unknown}`, executor(unknown, "exited"));
    const reported: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({
            tasks: [assigned(unknown, "archived"), assigned(known, "succeeded")],
          });
        if (path === "reconcile") {
          reported.push(((await request.json()) as { taskId: string }).taskId);
          return Response.json({ status: "succeeded" });
        }
        return Response.json({ task: null, executor: absentExecutor(request) });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => reported.length >= 1 || runner.listener.exitCode !== null);
    runner.wake();
    await until(() => reported.length >= 2 || runner.listener.exitCode !== null);

    expect({
      reported: [...new Set(reported)],
      changed: containerChanges.filter((change) => change.includes(unknown)),
      notices:
        runner.output.stderr.split(
          `Task ${unknown} has the Run status archived, which this devboxes CLI doesn't know, so it leaves the Task and its executor as they are. Install the current CLI from https://devboxes.ai/install.\n`,
        ).length - 1,
      exitCode: runner.listener.exitCode,
    }).toEqual({ reported: [known], changed: [], notices: 1, exitCode: null });
  }, 30_000);

  it("keeps a stopped or created executor whose Run the API answers with a status it doesn't know", async () => {
    const [stopped, created] = [crypto.randomUUID(), crypto.randomUUID()];
    containers.set(`devboxes-task-${stopped}`, executor(stopped, "exited"));
    containers.set(`devboxes-task-${created}`, executor(created, "created"));
    const reports: { taskId: string; observation: string }[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "assignments")
          return Response.json({
            tasks: [assigned(stopped, "running"), assigned(created, "queued")],
          });
        if (path === "reconcile") {
          reports.push((await request.json()) as { taskId: string; observation: string });
          return Response.json({ status: "archived" });
        }
        return Response.json({ task: null, executor: absentExecutor(request) });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => reports.length >= 2 || runner.listener.exitCode !== null);
    runner.wake();
    await until(() => reports.length >= 4 || runner.listener.exitCode !== null);

    expect({
      reported: reports.slice(0, 2).map(({ taskId, observation }) => [taskId, observation]),
      changed: containerChanges.filter(
        (change) => change.includes(stopped) || change.includes(created),
      ),
      notices: [stopped, created].map(
        (id) => runner.output.stderr.split(`Task ${id} has the Run status archived`).length - 1,
      ),
      exitCode: runner.listener.exitCode,
    }).toEqual({
      reported: [
        [stopped, "stopped"],
        [created, "created"],
      ],
      changed: [],
      notices: [1, 1],
      exitCode: null,
    });
  }, 30_000);

  const installCurrentCli = "Install the current CLI from https://devboxes.ai/install.";
  it.each([
    {
      part: "machine size it doesn't know",
      task: { machineSize: "gpu", platform: "linux/amd64", status: "queued" },
      reason: `This devboxes CLI can't start the Task, because it doesn't know the machine size gpu. ${installCurrentCli}`,
    },
    {
      part: "platform it doesn't know",
      task: { machineSize: "medium", platform: "linux/riscv64", status: "queued" },
      reason: `This devboxes CLI can't start the Task, because it doesn't know the platform linux/riscv64. ${installCurrentCli}`,
    },
    {
      part: "Run status it doesn't know",
      task: { machineSize: "medium", platform: "linux/amd64", status: "archived" },
      reason: `This devboxes CLI can't start the Task, because it doesn't know the Run status archived. ${installCurrentCli}`,
    },
    {
      part: "claim it can't read",
      task: { machineSize: 5, platform: "linux/amd64", status: "queued" },
      reason: expect.stringMatching(
        /^This devboxes CLI can't read the claim response \(\/task\/machineSize .+\)\. Install the current CLI from https:\/\/devboxes\.ai\/install\.$/,
      ),
    },
  ])(
    "reports a claimed Task whose $part as a start failure with the install link",
    async ({ task, reason }) => {
      const taskId = crypto.randomUUID();
      const failures: { taskId: string; reason: string }[] = [];
      let claims = 0;
      using api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
          const path = new URL(request.url).pathname.split("/").at(-1);
          const executor = absentExecutor(request);
          if (path === "assignments") return Response.json({ tasks: [] });
          if (path === "reconcile") {
            const report = (await request.json()) as {
              taskId: string;
              observation: string;
              reason: string;
            };
            if (report.observation === "start-failed") failures.push(report);
            return Response.json({ status: "queued" });
          }
          if (path !== "claim") return new Response(null, { status: 404 });
          claims += 1;
          return Response.json({
            executor,
            task:
              failures.length === 0
                ? {
                    ...assigned(taskId, task.status),
                    image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
                    platform: task.platform,
                    machineSize: task.machineSize,
                    projectId: "cli-project",
                    toolCache: { organizationId: "cli-test", paths: [] },
                    daemon: executor,
                    claudeCode: null,
                    traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
                  }
                : null,
          });
        },
      });
      await using runner = await spawnListener(api.url.origin);
      await until(() => failures.length > 0 || claims >= 2 || runner.listener.exitCode !== null);

      expect({
        failures: failures.map((failure) => [failure.taskId, failure.reason]),
        changed: containerChanges.filter((change) => change.includes(taskId)),
        exitCode: runner.listener.exitCode,
      }).toEqual({ failures: [[taskId, reason]], changed: [], exitCode: null });
    },
    60_000,
  );

  it("downloads the current executor while idle, so the next Task's launch needs no download", async () => {
    const taskId = crypto.randomUUID();
    const executorBytes = "#!/bin/sh\nexit 0\n";
    const reports: { reason?: string }[] = [];
    let claims = 0;
    let executorRequests = 0;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        const executor = {
          sha256: new Bun.CryptoHasher("sha256").update(executorBytes).digest("hex"),
          version: "release",
          url: `${new URL(request.url).origin}/executor`,
        };
        if (path === "executor") {
          executorRequests += 1;
          return claims < 2 ? new Response(executorBytes) : new Response(null, { status: 404 });
        }
        if (path === "assignments") return Response.json({ tasks: [] });
        if (path === "claim") {
          claims += 1;
          if (claims !== 2) return Response.json({ task: null, executor });
          return Response.json({
            executor,
            task: {
              id: taskId,
              executorId: null,
              containerId: null,
              status: "queued",
              image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
              platform: "linux/amd64",
              machineSize: "medium",
              projectId: "cli-project",
              toolCache: { organizationId: "cli-test", paths: [] },
              daemon: executor,
              claudeCode: null,
              traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
            },
          });
        }
        if (path === "reconcile") {
          reports.push(await request.json());
          return Response.json({ status: "queued" });
        }
        return new Response(null, { status: 404 });
      },
    });
    const pulls = imagePulls;
    await using runner = await spawnListener(api.url.origin);
    await until(() => executorRequests === 1 || runner.listener.exitCode !== null);
    await Bun.sleep(500);
    runner.wake();

    await until(
      () => imagePulls > pulls || reports.length > 0 || runner.listener.exitCode !== null,
    );

    expect({ executorRequests, pulled: imagePulls > pulls }).toEqual({
      executorRequests: 1,
      pulled: true,
    });
  }, 60_000);

  it("claims with the lower of its owner's cap and what Docker reports, for CPUs and memory alike, and with the platform Docker runs", async () => {
    const claimsTo = () => {
      const bodies: unknown[] = [];
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
          if (new URL(request.url).pathname.endsWith("/assignments"))
            return Response.json({ tasks: [] });
          bodies.push(await request.json());
          return Response.json({ task: null, executor: null });
        },
      });
      return { server, bodies, [Symbol.dispose]: () => server.stop(true) };
    };
    using whole = claimsTo();
    using capped = claimsTo();
    using above = claimsTo();
    await using wholeRunner = await spawnListener(whole.server.url.origin);
    await using cappedRunner = await spawnListener(capped.server.url.origin, {}, [
      "--cpus",
      "2.5",
      "--memory",
      "3",
    ]);
    await using aboveRunner = await spawnListener(above.server.url.origin, {}, [
      "--cpus",
      "32",
      "--memory",
      "64",
    ]);
    const runners = [wholeRunner, cappedRunner, aboveRunner];
    await until(
      () =>
        [whole, capped, above].every(({ bodies }) => bodies.length > 0) ||
        runners.some((runner) => runner.listener.exitCode !== null),
    );

    expect([whole.bodies[0], capped.bodies[0], above.bodies[0]]).toEqual([
      { cpus: 8, memoryBytes: 16 * 1024 ** 3, platform: "linux/arm64" },
      { cpus: 2.5, memoryBytes: 3 * 1024 ** 3, platform: "linux/arm64" },
      { cpus: 8, memoryBytes: 16 * 1024 ** 3, platform: "linux/arm64" },
    ]);
  }, 60_000);

  const claimRefusal = (status: number, code: string) => () =>
    Response.json({ error: { code, message: "Refused." } }, { status });
  const ownOld = `devboxes-workspace:${fixtureRunnerId}-a-project-old`;

  const size = (TotalSize: number) => () => Response.json({ ImageUsage: { TotalSize } });
  const noneLeft = () => Response.json({ ImageUsage: { TotalCount: 0 } });
  const sizeBeforeApi152 = (LayersSize: number) => () => Response.json({ LayersSize });
  const sizeRefused = () =>
    Response.json(
      { message: "failed to calculate image disk usage: NotFound: snapshot a-init-key" },
      { status: 404 },
    );
  const onlyUnnamed: RemovalAnswer = [{ Untagged: ownOld }];
  const gone: RemovalAnswer = [...onlyUnnamed, { Deleted: "sha256:old" }];

  it.each([
    {
      when: "it was removed from devboxes",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      removed: [ownOld],
      says: "Removed old workspaces and freed 1.4 GB.",
    },
    {
      when: "it was removed from devboxes, and Docker is older than API 1.52",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      sizes: { before: sizeBeforeApi152(3e9), after: sizeBeforeApi152(2.6e9) },
      removed: [ownOld],
      says: "Removed old workspaces and freed 400 MB.",
    },
    {
      when: "it was removed from devboxes, and Docker refuses the images' size before",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      sizes: { before: sizeRefused, after: size(3e9) },
      removed: [ownOld],
      says: "Removed old workspaces.",
    },
    {
      when: "it was removed from devboxes, and Docker refuses the images' size afterwards",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      sizes: { before: size(3e9), after: sizeRefused },
      removed: [ownOld],
      says: "Removed old workspaces.",
    },
    {
      when: "it was removed from devboxes, and somebody downloads more meanwhile",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      sizes: { before: size(3e9), after: size(4e9) },
      removed: [ownOld],
      says: "Removed old workspaces.",
    },
    {
      when: "it was removed from devboxes, and the image has another name",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      answer: onlyUnnamed,
      removed: [ownOld],
      says: null,
    },
    {
      when: "it was removed from devboxes, and Docker can't remove them",
      refusal: claimRefusal(401, "RUNNER_REMOVED"),
      fails: true,
      removed: [ownOld],
      says: null,
    },
    {
      when: "its key isn't accepted",
      refusal: claimRefusal(401, "RUNNER_TOKEN_REVOKED"),
      removed: [],
      says: null,
    },
    {
      when: "its account lost the right",
      refusal: claimRefusal(403, "SETUP_AUTHORITY_REVOKED"),
      removed: [],
      says: null,
    },
  ])(
    "removes these of its workspaces when it ends because $when: $removed",
    async ({
      refusal,
      fails = false,
      sizes = { before: size(1.4e9), after: noneLeft },
      answer = gone,
      removed,
      says,
    }) => {
      removalFails = fails;
      imagesSize = sizes;
      removalAnswer = answer;
      workspaces.push(ownOld, "devboxes-workspace:another-runner-old", "somebodys-own:1");
      imageRemovals.length = 0;
      let claims = 0;
      using api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          if (new URL(request.url).pathname.endsWith("/assignments"))
            return Response.json({ tasks: [] });
          claims += 1;
          return claims === 1 ? Response.json({ task: null, executor: null }) : refusal();
        },
      });
      await using runner = await spawnListener(api.url.origin);
      await until(() => claims > 0 || runner.listener.exitCode !== null);
      runner.wake();
      await runner.listener.exited;
      await runner[Symbol.asyncDispose]();
      workspaces.length = 0;

      expect(new Set(imageRemovals)).toEqual(new Set<string>(removed));
      expect(/Removed old workspaces.*/.exec(runner.output.stdout)?.[0] ?? null).toBe(says);
      expect(runner.output.stderr).not.toContain("disk");
    },
    60_000,
  );

  it("stops the download of a workspace when it's stopped, and reports no failed start", async () => {
    const executorBytes = "#!/bin/sh\nexit 0\n";
    const requests: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1)!;
        if (path === "executor") return new Response(executorBytes);
        requests.push(path);
        if (path === "assignments") return Response.json({ tasks: [] });
        if (path === "release") return Response.json({ released: true });
        const executor = {
          sha256: createHash("sha256").update(executorBytes).digest("hex"),
          version: "test",
          url: `${new URL(request.url).origin}/executor`,
        };
        return Response.json({
          executor,
          task: {
            id: crypto.randomUUID(),
            executorId: null,
            containerId: null,
            status: "queued",
            image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
            platform: "linux/amd64",
            machineSize: "medium",
            projectId: "cli-project",
            toolCache: { organizationId: "cli-test", paths: [] },
            daemon: executor,
            claudeCode: null,
            traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
          },
        });
      },
    });
    stalledPull = Promise.withResolvers<void>();
    try {
      await using runner = await spawnListener(api.url.origin);
      await until(
        () =>
          runner.output.stdout.includes("Downloading the workspace") ||
          runner.listener.exitCode !== null,
      );
      const stopping = performance.now();
      runner.listener.kill("SIGINT");

      expect(await runner.listener.exited).toBe(0);
      expect(performance.now() - stopping).toBeLessThan(2_000);
      await stalledPull.promise;
      expect(requests).not.toContain("reconcile");
      expect(requests.at(-1)).toBe("release");
      expect(runner.output.stdout).not.toContain("Downloaded");
    } finally {
      stalledPull = null;
    }
  }, 60_000);

  it("tries a failed executor download again on a later claim", async () => {
    const taskId = crypto.randomUUID();
    const executorBytes = "#!/bin/sh\nexit 0\n";
    const reports: { reason?: string }[] = [];
    let claims = 0;
    let executorRequests = 0;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        const executor = {
          sha256: new Bun.CryptoHasher("sha256").update(executorBytes).digest("hex"),
          version: "release",
          url: `${new URL(request.url).origin}/executor`,
        };
        if (path === "executor") {
          executorRequests += 1;
          if (executorRequests === 1) return new Response(null, { status: 503 });
          return claims < 3 ? new Response(executorBytes) : new Response(null, { status: 404 });
        }
        if (path === "assignments") return Response.json({ tasks: [] });
        if (path === "claim") {
          claims += 1;
          if (claims !== 3) return Response.json({ task: null, executor });
          return Response.json({
            executor,
            task: {
              id: taskId,
              executorId: null,
              containerId: null,
              status: "queued",
              image: `registry.devboxes.test/workspace@sha256:${"a".repeat(64)}`,
              platform: "linux/amd64",
              machineSize: "medium",
              projectId: "cli-project",
              toolCache: { organizationId: "cli-test", paths: [] },
              daemon: executor,
              claudeCode: null,
              traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
            },
          });
        }
        if (path === "reconcile") {
          reports.push(await request.json());
          return Response.json({ status: "queued" });
        }
        return new Response(null, { status: 404 });
      },
    });
    const pulls = imagePulls;
    await using runner = await spawnListener(api.url.origin);
    await until(() => executorRequests === 1 || runner.listener.exitCode !== null);
    await Bun.sleep(500);
    runner.wake();
    await until(() => executorRequests === 2 || runner.listener.exitCode !== null);
    await Bun.sleep(500);
    runner.wake();

    await until(
      () => imagePulls > pulls || reports.length > 0 || runner.listener.exitCode !== null,
    );

    expect({ executorRequests, pulled: imagePulls > pulls }).toEqual({
      executorRequests: 2,
      pulled: true,
    });
  }, 60_000);

  it("stops at once while it downloads an executor that no Task waits for", async () => {
    let downloading = false;
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: (request) => {
        const path = new URL(request.url).pathname.split("/").at(-1);
        if (path === "executor") {
          downloading = true;
          return new Response(
            new ReadableStream({
              async pull(controller) {
                controller.enqueue(new Uint8Array(1));
                await Bun.sleep(1_000);
              },
            }),
          );
        }
        if (path === "assignments") return Response.json({ tasks: [] });
        return Response.json({ task: null, executor: absentExecutor(request) });
      },
    });
    await using runner = await spawnListener(api.url.origin);
    await until(() => downloading || runner.listener.exitCode !== null);

    const stopping = performance.now();
    runner.listener.kill("SIGTERM");

    expect(await runner.listener.exited).toBe(0);
    expect(performance.now() - stopping).toBeLessThan(2_000);
  }, 60_000);

  it.each([
    [401, "RUNNER_TOKEN_REVOKED", "The Runner credential is unavailable."],
    [404, "NOT_FOUND", "The requested route does not exist."],
  ])("stops when the API refuses its first request with HTTP %i", async (status, code, message) => {
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ error: { code, message } }, { status }),
    });
    try {
      await writeFile(runnerTokenFile, "devboxes_runner_fixture\n", { mode: 0o600 });
      const human = await runCli(await listenTo(api.url.origin), fixtureDocker);
      const json = await runCli(["--json", ...(await listenTo(api.url.origin))], fixtureDocker);

      expect(human.exitCode).toBe(1);
      expect(human.stderr).toBe(`${code} (HTTP ${status}): ${message}\n`);
      expect(json.exitCode).toBe(1);
      expect(JSON.parse(json.stderr)).toMatchObject({ error: { code }, status });
    } finally {
      await api.stop(true);
    }
  });

  it("fails with one JSON error that names the Docker CLI's answer when it cannot name its engine", async () => {
    await writeFile(runnerTokenFile, "devboxes_runner_fixture\n", { mode: 0o600 });
    const refused = await runCli(["--json", ...(await listenTo(unusedOrigin))], {
      DOCKER_HOST: undefined,
      DOCKER_CONFIG: await mkdtemp(join(fixtureDirectory, "docker-config-")),
      DOCKER_CONTEXT: "missing-context",
    });

    expect(refused.exitCode).toBe(1);
    expect(JSON.parse(refused.stderr)).toMatchObject({
      error: {
        message: expect.stringContaining(
          'docker context inspect failed, so devboxes cannot tell which Docker engine to use: context "missing-context"',
        ),
      },
    });
  });

  it("refuses a Docker engine whose Task containers cannot reach this host, and names it", async () => {
    engine.name = "Ubuntu 24.04.3 LTS";
    engine.gateway = "192.0.2.1";
    try {
      await writeFile(runnerTokenFile, "devboxes_runner_fixture\n", { mode: 0o600 });
      const refused = await runCli(["--json", ...(await listenTo(unusedOrigin))], fixtureDocker);

      expect(refused.exitCode).toBe(1);
      expect(JSON.parse(refused.stderr)).toMatchObject({
        error: {
          code: "DOCKER_ENGINE_UNSUPPORTED",
          message: expect.stringContaining('"Ubuntu 24.04.3 LTS"'),
        },
      });
    } finally {
      engine.name = "Test Engine";
      engine.gateway = "127.0.0.1";
    }
  });

  it.skipIf(process.platform !== "darwin").each([
    [undefined, "DO_NOT_TRACK=1"],
    ["0", "DO_NOT_TRACK=0"],
  ])(
    "runs with DO_NOT_TRACK %p as %s in its process environment, so Bun uploads a crash report only when asked",
    async (configured, environment) => {
      let asked = false;
      using api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          asked = true;
          return new URL(request.url).pathname.endsWith("/assignments")
            ? Response.json({ tasks: [] })
            : Response.json({ task: null, executor: absentExecutor(request) });
        },
      });
      await using runner = await spawnListener(api.url.origin, { DO_NOT_TRACK: configured });
      await until(() => asked || runner.listener.exitCode !== null);
      const processes = Bun.spawnSync([
        "ps",
        "-E",
        "-ww",
        "-o",
        "command=",
        "-p",
        String(runner.listener.pid),
      ]);

      expect(processes.stdout.toString().split(/\s/)).toContain(environment);
    },
    30_000,
  );
});
