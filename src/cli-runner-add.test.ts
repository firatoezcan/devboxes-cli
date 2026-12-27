import { afterAll, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

import { catalog, cliEntrypoint, fixtureDirectory, inTerminal, runCli } from "./test/run-cli";

describe("devboxes runner add", () => {
  const organizations = [
    { id: "0198a0b0-0000-7000-8000-00000000000a", name: "Acme", role: "owner" },
    { id: "0198a0b0-0000-7000-8000-00000000000c", name: "Client workspace", role: "member" },
    { id: "0198a0b0-0000-7000-8000-00000000000b", name: "Side project", role: "admin" },
  ];
  const registrations: unknown[] = [];
  const refusedKeys = new Set<string>();
  let registerRoles: string[] | string = ["owner", "admin"];
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/openapi/json")
        return Response.json(
          catalog(
            {
              operationId: "organizations.list",
              "x-devboxes": { effect: "read", roles: [], authority: "Current account session" },
            },
            {
              operationId: "runners.add",
              "x-devboxes": {
                effect: "write",
                elevated: false,
                authority: "Organization owner or admin",
                roles: registerRoles,
                delegable: false,
              },
            },
          ),
        );
      if (pathname === "/api/commands/organizations/list") return Response.json({ organizations });
      if (pathname === "/api/internal/execution/runners/events")
        return new Response(null, { status: 404 });
      if (pathname === "/api/internal/execution/runners/identify")
        return refusedKeys.has(request.headers.get("authorization")?.replace("Bearer ", "") ?? "")
          ? Response.json(
              { error: { code: "RUNNER_REVOKED", message: "The Runner is unavailable." } },
              { status: 401 },
            )
          : Response.json({ id: "runner-1" });
      const body = await request.json();
      registrations.push(body);
      return Response.json(
        {
          runner: { id: "runner-1", name: body.name },
          token: `devboxes_runner_${registrations.length}_${crypto.randomUUID()}`,
          projects: registrations.length === 1 ? shops : [],
        },
        { status: 201 },
      );
    },
  });
  afterAll(() => api.stop(true));
  const shops = [
    { id: "project-shop", name: "Shop" },
    { id: "project-website", name: "Website" },
  ];
  const runnerEnvironment = async () => {
    const config = await mkdtemp(join(fixtureDirectory, "runner-"));
    return {
      config,
      tokenFile: join(config, "devboxes", "runner", "token"),
      env: {
        DEVBOXES_API_URL: api.url.origin,
        DEVBOXES_TOKEN: "runner-add-session",
        XDG_CONFIG_HOME: config,
      },
    };
  };

  it("offers the Organizations whose role runners.add's contract names, names the Runner after the computer, says when the Projects run on it, saves its key for this user only, and leaves starting for later", async () => {
    registrations.length = 0;
    const { tokenFile, env } = await runnerEnvironment();
    const cli = await inTerminal(["runner", "add"], env);

    expect(await cli.shows("Whose work should this Runner run?")).toBe(true);
    await cli.answer("Side project", "\x1b[B\r");
    await cli.answer("Start this Runner now?", "\x1b[C\r");
    const exitCode = await cli.exited;

    const token = (await Bun.file(tokenFile).text()).trim();
    expect(exitCode).toBe(0);
    expect(registrations).toEqual([{ organizationId: organizations[2]?.id, name: hostname() }]);
    expect(token).toStartWith("devboxes_runner_1_");
    expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
    expect(cli.screen()).toContain(tokenFile);
    expect(cli.screen()).toContain("Once it's running, your Projects run on it.");
    expect(cli.screen()).toContain("Start it later with: devboxes runner listen");
    expect(cli.screen()).not.toContain(token);
  });

  const saved = async (file: string) => {
    while (!(await Bun.file(file).exists())) await Bun.sleep(50);
  };

  it("has devboxes runner listen ask for the key of a Runner registered in the dashboard, and save it where runner add does, for this user only", async () => {
    const { tokenFile, env } = await runnerEnvironment();
    const cli = await inTerminal(["--api", api.url.origin, "runner", "listen"], env);
    await cli.answer("Paste the Runner key", "devboxes_runner_from_dashboard\r");
    await saved(tokenFile);
    cli.kill();

    expect((await Bun.file(tokenFile).text()).trim()).toBe("devboxes_runner_from_dashboard");
    expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
    expect(cli.screen()).not.toContain("devboxes_runner_from_dashboard");
  });

  it("has devboxes runner listen save a Runner key piped to it", async () => {
    const { tokenFile, env } = await runnerEnvironment();
    const listener = Bun.spawn(
      [process.execPath, cliEntrypoint, "--json", "--api", api.url.origin, "runner", "listen"],
      {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, ...env },
        stdin: new Blob(["devboxes_runner_piped\n"]),
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    await saved(tokenFile);
    listener.kill();

    expect((await Bun.file(tokenFile).text()).trim()).toBe("devboxes_runner_piped");
  });

  it("has devboxes runner listen refuse a Runner key devboxes doesn't accept, and save nothing", async () => {
    refusedKeys.add("devboxes_runner_revoked");
    const { tokenFile, env } = await runnerEnvironment();
    const result = await runCli(
      ["--json", "--api", api.url.origin, "runner", "listen"],
      env,
      undefined,
      "devboxes_runner_revoked\n",
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "RUNNER_KEY_REFUSED" } });
    expect(await Bun.file(tokenFile).exists()).toBe(false);
  });

  const savedKey = async (key: string) => {
    const { tokenFile, env } = await runnerEnvironment();
    await mkdir(dirname(tokenFile), { recursive: true, mode: 0o700 });
    await writeFile(tokenFile, `${key}\n`, { mode: 0o600 });
    return { env, kept: async () => (await Bun.file(tokenFile).text()).trim(), tokenFile };
  };

  it("has devboxes runner listen ask for a new key in a terminal once devboxes refuses the saved one, and replace it only with a key that devboxes accepts", async () => {
    refusedKeys.add("devboxes_runner_removed").add("devboxes_runner_mistyped");
    const { env, kept } = await savedKey("devboxes_runner_removed");
    const listenAgain = () => inTerminal(["--api", api.url.origin, "runner", "listen"], env);
    const asks = "devboxes no longer accepts the saved key. Paste the new one:";

    const refused = [];
    for (const typed of ["devboxes_runner_mistyped", ""]) {
      const answered = await listenAgain();
      await answered.answer(asks, `${typed}\r`);
      refused.push({
        exitCode: await answered.exited,
        pastesTheWholeKeyNext: answered
          .screen()
          .replace(/\s+/g, " ")
          .includes("Run devboxes runner listen again and paste the whole key."),
        kept: await kept(),
      });
    }
    const pasted = await listenAgain();
    await pasted.answer(asks, "devboxes_runner_registered_again\r");
    while ((await kept()) === "devboxes_runner_removed") await Bun.sleep(50);
    pasted.kill();

    const keeps = { exitCode: 1, pastesTheWholeKeyNext: true, kept: "devboxes_runner_removed" };
    expect({ refused, kept: await kept() }).toEqual({
      refused: [keeps, keeps],
      kept: "devboxes_runner_registered_again",
    });
  });

  it("ends devboxes runner listen without a terminal once devboxes refuses the saved key, saying why and where a new one comes from, and keeps the file", async () => {
    refusedKeys.add("devboxes_runner_removed");
    const { env, kept, tokenFile } = await savedKey("devboxes_runner_removed");
    const result = await runCli(["--json", "--api", api.url.origin, "runner", "listen"], env);

    expect({ exitCode: result.exitCode, said: JSON.parse(result.stderr) }).toMatchObject({
      exitCode: 1,
      said: {
        error: {
          code: "RUNNER_KEY_REFUSED",
          message: `devboxes no longer accepts the Runner key saved in ${tokenFile}. The Runner was removed, or the account that added it lost its access. Register this computer again under Settings > Runners, run devboxes runner listen in a terminal and paste the new key. Then choose the new Runner in its Projects.`,
        },
      },
    });
    expect(await kept()).toBe("devboxes_runner_removed");
  });

  it("has devboxes runner listen --json ask nothing in a terminal, with no key saved or with one that devboxes refuses", async () => {
    refusedKeys.add("devboxes_runner_removed");
    const { env } = await runnerEnvironment();
    const refused = await savedKey("devboxes_runner_removed");
    const ends = async (environment: Record<string, string>) => {
      const cli = await inTerminal(
        ["--json", "--api", api.url.origin, "runner", "listen"],
        environment,
      );
      const exitCode = await Promise.race([cli.exited, Bun.sleep(10_000)]);
      cli.kill();
      return { exitCode, code: cli.screen().match(/RUNNER_[A-Z_]+/)?.[0] };
    };

    expect({ none: await ends(env), refused: await ends(refused.env) }).toEqual({
      none: { exitCode: 1, code: "RUNNER_NOT_ADDED" },
      refused: { exitCode: 1, code: "RUNNER_KEY_REFUSED" },
    });
  }, 40_000);

  it("says that the person belongs to no Organization yet, and which commands create one or list the invitations sent to them", async () => {
    const held = organizations.splice(0);
    try {
      const { env } = await runnerEnvironment();
      const cli = await inTerminal(["runner", "add"], env);
      const exitCode = await cli.exited;

      const said =
        "You aren't a member anywhere yet. Create a team with devboxes invoke organizations.create, or list the invitations sent to you with devboxes invoke invitations.received.";
      expect({ exitCode, said: cli.screen().replace(/\s/g, "") }).toEqual({
        exitCode: 1,
        said: expect.stringContaining(said.replace(/\s/g, "")),
      });
    } finally {
      organizations.push(...held);
    }
  });

  it("offers no Organization whose role runners.add's served roles leave out", async () => {
    registerRoles = ["owner"];
    try {
      const { env } = await runnerEnvironment();
      const cli = await inTerminal(["runner", "add"], env);
      expect(await cli.shows("Acme")).toBe(true);
      expect(cli.screen()).not.toContain("Side project");
      cli.kill();
    } finally {
      registerRoles = ["owner", "admin"];
    }
  });

  it("adds a Runner from flags outside a terminal and refuses to add the same computer twice", async () => {
    registrations.length = 0;
    const { tokenFile, env } = await runnerEnvironment();
    const add = [
      "--json",
      "runner",
      "add",
      "--organization",
      organizations[0]?.id ?? "",
      "--name",
      "Build server",
    ];

    const added = await runCli(add, env);
    const again = await runCli(add, env);

    expect(added.exitCode).toBe(0);
    expect(JSON.parse(added.stdout)).toEqual({
      runner: { id: "runner-1", name: "Build server" },
      projects: shops,
      tokenFile,
    });
    expect(again.exitCode).toBe(1);
    expect(JSON.parse(again.stderr)).toMatchObject({ error: { code: "RUNNER_ALREADY_ADDED" } });
    expect(registrations).toEqual([{ organizationId: organizations[0]?.id, name: "Build server" }]);
  });

  it("names a Runner added outside a terminal without --name after the computer, and answers the Projects that will run on it", async () => {
    registrations.length = 0;
    const { env } = await runnerEnvironment();

    const added = await runCli(
      ["--json", "runner", "add", "--organization", organizations[0]?.id ?? ""],
      env,
    );

    expect([added.exitCode, registrations, JSON.parse(added.stdout).projects]).toEqual([
      0,
      [{ organizationId: organizations[0]?.id, name: hostname() }],
      shops,
    ]);
  });

  it("adds a Runner to a named Organization whatever roles runners.add serves, and refuses to offer Organizations by roles it can't read", async () => {
    registerRoles = "owner or admin";
    try {
      const named = await runnerEnvironment();
      const offered = await runnerEnvironment();
      const added = await runCli(
        ["--json", "runner", "add", "--organization", organizations[0]?.id ?? "", "--name", "CI"],
        named.env,
      );
      const offering = await inTerminal(["runner", "add"], offered.env);
      const refused = await offering.shows("This devboxes CLI can't read who may add a Runner (");
      const exitCode = await offering.exited;

      expect({ added: added.exitCode, refused, exitCode }).toEqual({
        added: 0,
        refused: true,
        exitCode: 1,
      });
      expect(offering.screen()).toContain(
        "Install the current CLI from https://devboxes.ai/install.",
      );
    } finally {
      registerRoles = ["owner", "admin"];
    }
  });

  it("adds the Runner again and replaces the saved key when the API refuses it", async () => {
    registrations.length = 0;
    const { tokenFile, env } = await runnerEnvironment();
    const add = [
      "--json",
      "runner",
      "add",
      "--organization",
      organizations[0]?.id ?? "",
      "--name",
      "Build server",
    ];

    await runCli(add, env);
    const removed = (await Bun.file(tokenFile).text()).trim();
    refusedKeys.add(removed);
    const again = await runCli(add, env);

    expect(again.exitCode).toBe(0);
    expect(registrations).toHaveLength(2);
    expect((await Bun.file(tokenFile).text()).trim()).toStartWith("devboxes_runner_2_");
    expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
    expect(again.stderr).toContain(tokenFile);
    expect(again.stderr).not.toContain(removed);
  });
});
