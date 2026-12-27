import { afterAll, describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { JsonValue } from "@devboxes/protocol/json";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Type from "typebox";
import Value from "typebox/value";

import { apiOrigin, commandObjectInputSchema } from "./commands";

const cliEntrypoint = join(import.meta.dir, "cli.ts");

const runCli = async (
  args: string[],
  env: Record<string, string | undefined> = {},
  embeddedApiOrigin?: string,
  stdin?: string,
) => {
  const define =
    embeddedApiOrigin === undefined
      ? []
      : ["--define", `globalThis.DEVBOXES_DEFAULT_API_ORIGIN=${JSON.stringify(embeddedApiOrigin)}`];
  const child = Bun.spawn([process.execPath, ...define, cliEntrypoint, ...args], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, ...env },
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
};

const fixtureDirectory = await mkdtemp(join(tmpdir(), "devboxes-cli-"));
afterAll(() => rm(fixtureDirectory, { recursive: true, force: true }));
const sharedTokenFile = join(fixtureDirectory, "shared-token");
const emptyTokenFile = join(fixtureDirectory, "empty-token");
const malformedInput = join(fixtureDirectory, "malformed.json");
await writeFile(sharedTokenFile, "devboxes_runner_fixture\n");
await chmod(sharedTokenFile, 0o644);
await writeFile(emptyTokenFile, "\n");
await chmod(emptyTokenFile, 0o600);
await writeFile(malformedInput, "{ not json");
const privateTokenFile = join(fixtureDirectory, "private-token");
await writeFile(privateTokenFile, "devboxes_runner_fixture\n");
await chmod(privateTokenFile, 0o600);
const sharedStateDirectory = join(fixtureDirectory, "shared-state");
await mkdir(sharedStateDirectory);
await chmod(sharedStateDirectory, 0o777);
const sharedRelayKeyDirectory = join(fixtureDirectory, "shared-relay-key");
await mkdir(sharedRelayKeyDirectory, { mode: 0o700 });
await writeFile(
  join(sharedRelayKeyDirectory, "relay.json"),
  JSON.stringify({ key: "k".repeat(43), port: 9 }),
);
await chmod(join(sharedRelayKeyDirectory, "relay.json"), 0o644);
const linkedTokenFile = join(fixtureDirectory, "linked-token");
await symlink(privateTokenFile, linkedTokenFile);
const unreadableTokenFile = join(fixtureDirectory, "unreadable-token");
await writeFile(unreadableTokenFile, "devboxes_runner_fixture\n");
await chmod(unreadableTokenFile, 0o000);
const fifoTokenFile = join(fixtureDirectory, "fifo-token");
if (!Bun.spawnSync(["mkfifo", "-m", "600", fifoTokenFile]).success)
  throw new Error("mkfifo did not create the FIFO token file.");
const linkedRelayKeyDirectory = join(fixtureDirectory, "linked-relay-key");
await mkdir(linkedRelayKeyDirectory, { mode: 0o700 });
await writeFile(
  join(fixtureDirectory, "private-relay.json"),
  JSON.stringify({ key: "k".repeat(43), port: 9 }),
);
await chmod(join(fixtureDirectory, "private-relay.json"), 0o600);
await symlink(
  join(fixtureDirectory, "private-relay.json"),
  join(linkedRelayKeyDirectory, "relay.json"),
);
const scoped = { DEVBOXES_API_URL: "https://api.example.com", DEVBOXES_TOKEN: "scoped" };
const unusedOrigin = "http://127.0.0.1:9";
const listen = ["--json", "--api", "https://api.example.com", "runner", "listen"];
const everyRole = ["owner", "admin", "member"];

const catalog = <Operation extends { operationId: string }>(...operations: Operation[]) => ({
  openapi: "3.0.3",
  paths: Object.fromEntries(
    operations.map((operation) => [
      `/api/commands/${operation.operationId.replace(".", "/")}`,
      { post: { summary: "Run the command", responses: {}, ...operation } },
    ]),
  ),
});

const mcpClient = async (env: Record<string, string>, args: string[] = []) => {
  const client = new Client({ name: "devboxes-cli-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cliEntrypoint, ...args, "mcp"],
      cwd: join(import.meta.dir, ".."),
      env: { PATH: process.env.PATH ?? "", ...env },
    }),
  );
  return Object.assign(client, { [Symbol.asyncDispose]: () => client.close() });
};

const inTerminal = async (args: string[], env: Record<string, string>) => {
  const bin = await mkdtemp(join(fixtureDirectory, "bin-"));
  const opened = join(bin, "opened");
  for (const launcher of ["open", "xdg-open"]) {
    await writeFile(join(bin, launcher), `#!/bin/sh\necho "$@" >> ${opened}\n`);
    await chmod(join(bin, launcher), 0o755);
  }
  let screen = "";
  let answered: number | null = null;
  const child = Bun.spawn([process.execPath, cliEntrypoint, ...args], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}`, TERM: "xterm-256color" },
    terminal: {
      cols: 120,
      rows: 40,
      data: (_terminal, data) => {
        screen += new TextDecoder().decode(data);
      },
    },
  });
  const prompting = (text: string) => {
    const active = screen.lastIndexOf("◆");
    return (
      active > screen.lastIndexOf("◇") &&
      (answered === null || screen.indexOf("◇", answered) !== -1) &&
      screen.slice(active).includes(text)
    );
  };
  return {
    screen: () => screen,
    shows: async (text: string) => {
      for (let waited = 0; !screen.includes(text) && waited < 10_000; waited += 50)
        await Bun.sleep(50);
      return screen.includes(text);
    },
    answer: async (text: string, keys: string) => {
      for (let waited = 0; !prompting(text); waited += 25) {
        if (waited >= 10_000) throw new Error(`No open prompt shows "${text}":\n${screen}`);
        await Bun.sleep(25);
      }
      answered = screen.length;
      child.terminal?.write(keys);
    },
    type: (text: string) => child.terminal?.write(text),
    exited: child.exited,
    kill: () => child.kill(),
    opened: () => Bun.file(opened).exists(),
  };
};

describe("devboxes entrypoint", () => {
  it.each([
    ["nothing", []],
    ["only --json", ["--json"]],
    ["only --api", ["--api", "https://api.example.com"]],
  ])("prints help when invoked with %s", async (_case, args) => {
    const result = await runCli(args);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Usage: devboxes");
    expect(result.stderr).toBe("");
  });

  it("keeps help available in JSON mode", async () => {
    const result = await runCli(["--json", "--help"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Usage: devboxes");
  });

  it.each([
    ["a missing required argument", ["--json", "describe"]],
    ["a trailing JSON flag", ["describe", "--json"]],
    ["an unexpected argument", ["--json", "unknown-command"]],
  ])("writes %s as a structured error in JSON mode", async (_case, args) => {
    const result = await runCli(args);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: "INVALID_USAGE", message: expect.any(String) },
    });
  });

  it.each([
    [
      "an option's invalid value",
      ["runner", "listen", "--cpus", "all"],
      "error: option '--cpus <count>' argument 'all' is invalid. Give a number above 0.\n",
    ],
    [
      "an unknown command",
      ["runer", "listen", "--cpus", "4"],
      "error: unknown command 'runer'\n(Did you mean runner?)\n",
    ],
  ])("answers %s with the error alone", async (_case, args, said) => {
    const { exitCode, stdout, stderr } = await runCli(args);

    expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 1, stdout: "", stderr: said });
  });

  it.each([
    [
      "a shared token file",
      [...listen, "--token-file", sharedTokenFile],
      {},
      "INVALID_RUNNER_TOKEN_FILE",
    ],
    [
      "an empty token file",
      [...listen, "--token-file", emptyTokenFile],
      {},
      "INVALID_RUNNER_TOKEN_FILE",
    ],
    [
      "a missing token file",
      [...listen, "--token-file", join(fixtureDirectory, "absent")],
      {},
      "INVALID_RUNNER_TOKEN_FILE",
    ],
    [
      "a state directory other users can write",
      [...listen, "--token-file", privateTokenFile, "--state-directory", sharedStateDirectory],
      {},
      "INVALID_RUNNER_STATE_DIRECTORY",
    ],
    [
      "a state directory other users can write, after a token file that links to a private file",
      [...listen, "--token-file", linkedTokenFile, "--state-directory", sharedStateDirectory],
      {},
      "INVALID_RUNNER_STATE_DIRECTORY",
    ],
    [
      "a token file this user cannot read",
      [...listen, "--token-file", unreadableTokenFile],
      {},
      "INVALID_RUNNER_TOKEN_FILE",
    ],
    [
      "a token file that is a FIFO",
      [...listen, "--token-file", fifoTokenFile],
      {},
      "INVALID_RUNNER_TOKEN_FILE",
    ],
    [
      "a relay key that is a symbolic link",
      [...listen, "--token-file", privateTokenFile, "--state-directory", linkedRelayKeyDirectory],
      {},
      "INVALID_RUNNER_STATE_DIRECTORY",
    ],
    [
      "a relay key other users can read",
      [...listen, "--token-file", privateTokenFile, "--state-directory", sharedRelayKeyDirectory],
      {},
      "INVALID_RUNNER_STATE_DIRECTORY",
    ],
    [
      "a Runner that was never added",
      listen,
      { XDG_CONFIG_HOME: join(fixtureDirectory, "never-added") },
      "RUNNER_NOT_ADDED",
    ],
    [
      "an Organization missing outside a terminal",
      ["--json", "runner", "add", "--name", "Office Mac"],
      { ...scoped, XDG_CONFIG_HOME: join(fixtureDirectory, "never-added") },
      "ORGANIZATION_REQUIRED",
    ],
    [
      "an Organization missing outside a terminal",
      ["--json", "connect", "openai", "--label", "OpenAI"],
      scoped,
      "ORGANIZATION_REQUIRED",
    ],
    [
      "an unparseable API origin",
      ["--json", "commands"],
      { ...scoped, DEVBOXES_API_URL: "not a url" },
      "INVALID_API_URL",
    ],
    [
      "an empty delegation token",
      ["--json", "commands"],
      { DEVBOXES_API_URL: undefined, DEVBOXES_TOKEN: "" },
      "INVALID_DEVBOXES_TOKEN",
    ],
    [
      "a delegation token without an API origin in a source run",
      ["--json", "commands"],
      { DEVBOXES_API_URL: undefined, DEVBOXES_TOKEN: "scoped" },
      "API_URL_REQUIRED",
    ],
  ])("reports %s with its own error code", async (_case, args, env, code) => {
    const result = await runCli(
      ["--config", join(fixtureDirectory, "absent-config.json"), ...args],
      env,
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });
});

describe("devboxes invoke", () => {
  const traceparents: (string | null)[] = [];
  const apiTraceresponse = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  const authorizations: (string | null)[] = [];
  const events = Array.from({ length: 600 }, (_, index) => ({
    index,
    text: `\u009b1m${"x".repeat(200)}`,
  }));
  let eventsServed = Promise.withResolvers<void>();
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      traceparents.push(request.headers.get("traceparent"));
      authorizations.push(request.headers.get("authorization"));
      if (pathname === "/api/openapi/json")
        return Response.json(
          catalog(
            {
              operationId: "sessions.dispatch",
              summary: "Start Sessions in the Project",
              "x-devboxes": {
                effect: "write",
                elevated: false,
                roles: everyRole,
                authority: "Organization member",
              },
            },
            {
              operationId: "sessions.list",
              summary: "List the Organization's Sessions",
              "x-devboxes": { effect: "read", roles: everyRole, authority: "Organization member" },
            },
            {
              operationId: "delegations.create",
              summary: "Create a token that acts for a member with limited access",
              "x-devboxes": {
                effect: "write",
                elevated: false,
                roles: everyRole,
                authority: "Current account session",
              },
            },
            {
              operationId: "sessions.events",
              summary: "Read a Session's agent log",
              "x-devboxes": { effect: "read", roles: everyRole, authority: "Organization member" },
            },
            {
              operationId: "sessions.inspect",
              summary: "Read Sessions and their results",
              "x-devboxes": { effect: "read", roles: everyRole, authority: "Organization member" },
            },
          ),
        );
      if (pathname === "/api/commands/sessions/inspect") {
        const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
        return Response.json({
          output: [token, encodeURIComponent(token), Buffer.from(`:${token}`).toString("base64")],
        });
      }
      if (pathname === "/api/commands/sessions/events") {
        eventsServed.resolve();
        return Response.json(events, { headers: { "x-request-id": "request-events" } });
      }
      if (pathname === "/api/commands/sessions/list")
        return Response.json([], {
          headers: { "x-request-id": "request-list", traceresponse: apiTraceresponse },
        });
      if (pathname === "/api/commands/delegations/create")
        return Response.json(
          { delegation: { expiresAt: null }, token: "devboxes_delegate_ci", warning },
          { status: 201 },
        );
      return Response.json(
        {
          error: {
            code: "CONCURRENT_MODIFICATION",
            message: "The command conflicted with another change. Submit it again.",
          },
        },
        { status: 409 },
      );
    },
  });
  afterAll(() => api.stop(true));
  const dispatchInput = join(fixtureDirectory, "dispatch.json");
  const connection = { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: "scoped" };
  const dispatch = ["invoke", "sessions.dispatch", "--input", `@${dispatchInput}`];
  const warning = "This token never expires. Revoke it when you no longer need it.";

  it("connects with only DEVBOXES_TOKEN to --api or the embedded API origin", async () => {
    await writeFile(dispatchInput, "{}");
    const list = ["--json", "invoke", "sessions.list", "--input", `@${dispatchInput}`];
    const tokenOnly = { DEVBOXES_API_URL: undefined, DEVBOXES_TOKEN: "devboxes_delegate_ci" };
    authorizations.length = 0;
    const selected = await runCli(["--api", api.url.origin, ...list], tokenOnly);
    const embedded = await runCli(list, tokenOnly, api.url.origin);

    for (const result of [selected, embedded]) {
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ status: 200, data: [] });
    }
    expect(new Set(authorizations)).toEqual(new Set(["Bearer devboxes_delegate_ci"]));
  });

  it("prints no form of its token that a result quotes", async () => {
    await writeFile(dispatchInput, "{}");
    const token = "devboxes_delegate_a+b/c=d?e";
    const result = await runCli(
      ["--json", "invoke", "sessions.inspect", "--input", `@${dispatchInput}`],
      { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: token },
    );

    expect(result.exitCode).toBe(0);
    const { output } = JSON.parse(result.stdout).data;
    expect(output).toHaveLength(3);
    for (const [index, read] of [
      (printed: string) => printed,
      decodeURIComponent,
      (printed: string) => Buffer.from(printed, "base64").toString("latin1"),
    ].entries()) {
      expect(output[index]).toContain("[redacted]");
      expect(read(output[index])).not.toContain(token);
    }
  });

  it("sends a delegation token to --api ahead of DEVBOXES_API_URL", async () => {
    await writeFile(dispatchInput, "{}");
    const result = await runCli(
      [
        "--json",
        "--api",
        api.url.origin,
        "invoke",
        "sessions.list",
        "--input",
        `@${dispatchInput}`,
      ],
      { DEVBOXES_API_URL: unusedOrigin, DEVBOXES_TOKEN: "devboxes_delegate_ci" },
    );

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 200, data: [] });
  });

  it("says when used-up usage renews and when a plan ends on the computer's clock, and leaves the clock the API chose for the member", async () => {
    await writeFile(dispatchInput, "{}");
    const refusedWith = async (sentence: string, details: JsonValue) => {
      using refusing = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          Response.json(
            { error: { code: "NO_CREDIT", message: sentence, details } },
            { status: 409 },
          ),
      });
      const result = await runCli(dispatch, {
        DEVBOXES_API_URL: refusing.url.origin,
        DEVBOXES_TOKEN: "scoped",
        TZ: "Europe/Berlin",
      });
      return result.stderr.trim();
    };
    const at = "2026-12-31T23:00:00.000Z";

    expect({
      renews: await refusedWith("The usage renews on December 31, 2026 at 23:00 UTC.", {
        renewsAt: at,
      }),
      ends: await refusedWith("The plan ends on December 31, 2026 at 23:00 UTC.", { endsAt: at }),
      onTheMembersClock: await refusedWith(
        "The usage renews on January 1, 2027 at 08:00 Tokyo time.",
        { renewsAt: at },
      ),
    }).toEqual({
      renews: "NO_CREDIT (HTTP 409): The usage renews on January 1, 2027 at 00:00 Berlin time.",
      ends: "NO_CREDIT (HTTP 409): The plan ends on January 1, 2027 at 00:00 Berlin time.",
      onTheMembersClock:
        "NO_CREDIT (HTTP 409): The usage renews on January 1, 2027 at 08:00 Tokyo time.",
    });
  });

  it("reports a concurrent modification as retryable", async () => {
    await writeFile(dispatchInput, "{}");
    const human = await runCli(dispatch, connection);
    const json = await runCli(["--json", ...dispatch], connection);

    expect(human.exitCode).toBe(1);
    expect(human.stderr).toStartWith("CONCURRENT_MODIFICATION (HTTP 409, retryable): ");
    expect(json.exitCode).toBe(1);
    expect(JSON.parse(json.stderr)).toMatchObject({
      error: { code: "CONCURRENT_MODIFICATION", retryable: true },
      status: 409,
    });
  });

  it("prints the warning of a result on stderr and keeps it in the result", async () => {
    await writeFile(dispatchInput, "{}");
    const create = ["invoke", "delegations.create", "--input", `@${dispatchInput}`];
    const human = await runCli(create, connection);
    const json = await runCli(["--json", ...create], connection);

    expect(human.exitCode).toBe(0);
    expect(human.stderr).toBe(`Warning: ${warning}\n`);
    expect(JSON.parse(human.stdout).data.warning).toBe(warning);
    expect(json.exitCode).toBe(0);
    expect(json.stderr).toBe("");
    expect(JSON.parse(json.stdout).data.warning).toBe(warning);
  });

  it("writes output larger than a pipe buffer exactly once to a reader that starts late", async () => {
    await writeFile(dispatchInput, "{}");
    const outputFile = join(fixtureDirectory, "events.json");
    const statusFile = join(fixtureDirectory, "events.status");
    const command = [
      process.execPath,
      cliEntrypoint,
      "invoke",
      "sessions.events",
      "--input",
      `@${dispatchInput}`,
    ];
    const options = {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        ...connection,
        TRACEPARENT: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      },
      stdin: "ignore",
      stderr: "ignore",
    } as const;
    const toFile = Bun.spawn(command, { ...options, stdout: Bun.file(outputFile) });
    expect(await toFile.exited).toBe(0);
    const expected = await Bun.file(outputFile).bytes();
    eventsServed = Promise.withResolvers<void>();
    const toPipe = Bun.spawn(
      [
        "sh",
        "-c",
        'status_file=$1; shift; { "$@"; echo $? > "$status_file"; } | cat',
        "sh",
        statusFile,
        ...command,
      ],
      { ...options, stdout: "pipe" },
    );
    await eventsServed.promise;
    await Bun.sleep(1_000);
    const received = await new Response(toPipe.stdout).bytes();

    await toPipe.exited;
    expect((await Bun.file(statusFile).text()).trim()).toBe("0");
    expect(expected.length).toBeGreaterThan(64 * 1024);
    expect(JSON.parse(new TextDecoder().decode(expected)).data).toEqual(events);
    expect(received.length).toBe(expected.length);
    expect(Buffer.from(received).equals(Buffer.from(expected))).toBe(true);
  });

  it("joins TRACEPARENT, sends no traceparent without one, and reports the trace the API names", async () => {
    await writeFile(dispatchInput, "{}");
    const list = ["--json", "invoke", "sessions.list", "--input", `@${dispatchInput}`];
    const callerTraceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    traceparents.length = 0;
    const joined = await runCli(list, { ...connection, TRACEPARENT: callerTraceparent });
    const joinedTraceparents = traceparents.splice(0);
    const unjoined = await runCli(list, { ...connection, TRACEPARENT: undefined });

    expect(joinedTraceparents.length).toBeGreaterThan(0);
    expect(new Set(joinedTraceparents)).toEqual(new Set([callerTraceparent]));
    expect(traceparents.length).toBeGreaterThan(0);
    expect(new Set(traceparents)).toEqual(new Set([null]));
    for (const result of [joined, unjoined])
      expect(JSON.parse(result.stdout)).toEqual({
        status: 200,
        data: [],
        traceId: "0af7651916cd43dd8448eb211c80319c",
        requestId: "request-list",
      });
  });
});

describe("devboxes commands", () => {
  type Operation = {
    operationId: string;
    summary: string;
    "x-devboxes": {
      effect: string;
      elevated?: string | boolean;
      roles?: string[];
      authority: string;
      approval?: { required: boolean };
    };
    responses: object;
  };
  const portal: Operation = {
    operationId: "billing.portal",
    summary: "Open the Stripe customer portal for the Organization's subscription",
    "x-devboxes": {
      effect: "write",
      elevated: false,
      roles: ["owner"],
      authority: "Organization owner",
    },
    responses: {},
  };
  const inspect: Operation = {
    operationId: "account.inspect",
    summary: "Show the signed-in account",
    "x-devboxes": { effect: "read", roles: [], authority: "Signed-in account" },
    responses: {},
  };
  const run = async (operations: Operation[], args: string[]) => {
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/openapi/json") return Response.json(catalog(...operations));
        return Response.json({ called: pathname });
      },
    });
    return await runCli(
      args,
      { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: "scoped" },
      undefined,
      "{}",
    );
  };

  it("lists with --json what devboxes_describe lists without a command", async () => {
    const listed = await run([{ ...portal, summary: "" }, inspect], ["--json", "commands"]);

    expect(JSON.parse(listed.stdout)).toEqual({
      commands: [
        { operationId: "account.inspect", effect: "read", summary: "Show the signed-in account" },
      ],
      unreadable: [
        {
          operationId: "billing.portal",
          notice: expect.stringContaining(
            "Install the current CLI from https://devboxes.ai/install.",
          ),
        },
      ],
    });
  });

  it("describes a command with the manual the API serves, and the full one with --detail full", async () => {
    const requested: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        requested.push(`${url.pathname}${url.search}`);
        return Response.json({ detail: url.searchParams.get("detail") });
      },
    });
    const env = { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: "scoped" };
    const short = await runCli(["--json", "describe", "sessions.dispatch"], env);
    const full = await runCli(["--json", "describe", "sessions.dispatch", "--detail", "full"], env);

    expect({
      short: JSON.parse(short.stdout),
      full: JSON.parse(full.stdout),
      requested,
    }).toEqual({
      short: { detail: null },
      full: { detail: "full" },
      requested: [
        "/api/openapi/json?command=sessions.dispatch",
        "/api/openapi/json?command=sessions.dispatch&detail=full",
      ],
    });
  });

  it("lists an elevated write and a write that isn't", async () => {
    for (const elevated of ["money", false]) {
      const listed = await run(
        [{ ...portal, "x-devboxes": { ...portal["x-devboxes"], elevated } }],
        ["commands"],
      );
      expect(listed.stdout).toBe(
        "billing.portal\twrite\tOpen the Stripe customer portal for the Organization's subscription\n",
      );
      expect(listed.exitCode).toBe(0);
    }
  });

  it("lists and runs a command whose contract adds a field, an effect or an elevation class this CLI doesn't know", async () => {
    const contracts: Operation["x-devboxes"][] = [
      { ...portal["x-devboxes"], approval: { required: true } },
      { ...portal["x-devboxes"], effect: "approve" },
      { ...portal["x-devboxes"], elevated: "billing" },
      { ...portal["x-devboxes"], elevated: true, roles: undefined },
    ];
    for (const contract of contracts) {
      const operation = { ...portal, "x-devboxes": contract, "x-later": 1 };
      const listed = await run([operation], ["commands"]);
      const invoked = await run([operation], ["invoke", "billing.portal", "--input", "-"]);

      expect({
        listed: listed.stdout,
        invoked: invoked.stdout,
        exits: [listed, invoked].map(({ exitCode }) => exitCode),
      }).toEqual({
        listed: `billing.portal\t${contract.effect}\tOpen the Stripe customer portal for the Organization's subscription\n`,
        invoked: expect.stringContaining('"called": "/api/commands/billing/portal"'),
        exits: [0, 0],
      });
    }
  });

  it("runs every other command when it can't read one command's contract, lists that one as unreadable, and refuses only that one, saying to install the current CLI", async () => {
    const operations = [{ ...portal, summary: "" }, inspect];
    const listed = await run(operations, ["commands"]);
    const other = await run(operations, ["invoke", "account.inspect", "--input", "-"]);
    const unread = await run(operations, ["invoke", "billing.portal", "--input", "-"]);

    expect({
      listed: listed.stdout,
      other: other.stdout,
      exits: [listed, other, unread].map(({ exitCode }) => exitCode !== 0),
    }).toEqual({
      listed: expect.stringMatching(
        /^account\.inspect\tread\tShow the signed-in account\nbilling\.portal\tunreadable\tThis devboxes CLI can't read this command's contract \(\/summary .+\)\. Install the current CLI from https:\/\/devboxes\.ai\/install\.\n$/,
      ),
      other: expect.stringContaining('"called": "/api/commands/account/inspect"'),
      exits: [false, false, true],
    });
    expect(unread.stderr).toMatch(
      /This devboxes CLI can't read the billing\.portal contract \(\/summary .*\)\. Install the current CLI from https:\/\/devboxes\.ai\/install\./,
    );
  });
});

describe("devboxes invoke in a terminal", () => {
  const organizations = [
    { id: "0198a0b0-0000-7000-8000-00000000000a", name: "Acme" },
    { id: "0198a0b0-0000-7000-8000-00000000000b", name: "Side project" },
  ];
  const projects = [
    { id: "0198a0b0-0000-7000-8000-0000000000c1", name: "Operations" },
    { id: "0198a0b0-0000-7000-8000-0000000000c2", name: "Website" },
  ];
  const uuid = { type: "string", pattern: "^[0-9a-f-]{36}$" };
  const runners = [{ id: "0198a0b0-0000-7000-8000-0000000000d1", name: "Desk runner" }];
  const operation = (operationId: string, schema: JsonValue) => ({
    operationId,
    "x-devboxes": {
      effect: "write",
      elevated: false,
      roles: everyRole,
      authority: "Organization member",
    },
    requestBody: { content: { "application/json": { schema } } },
  });
  const requests: { path: string; body: unknown }[] = [];
  let organizationsRefused = false;
  let projectChosen = false;
  let noProject = false;
  let unknownFieldChosen = false;
  let issueRequired = false;
  let blueprintChosen = false;
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/openapi/json")
        return Response.json(
          catalog(
            operation("organizations.list", {
              type: "object",
              properties: {},
            }),
            operation("projects.list", {
              type: "object",
              properties: { organizationId: uuid },
              required: ["organizationId"],
            }),
            operation("sessions.dispatch", {
              type: "object",
              properties: {
                organizationId: uuid,
                projectId: {
                  ...uuid,
                  description:
                    "The Project to start the work in. When it's left out, devboxes starts it in the only Project the caller can start work in, and otherwise refuses with PROJECT_REQUIRED, which lists the Projects.",
                },
                title: { type: "string", minLength: 1, maxLength: 300 },
                instruction: { type: "string", minLength: 1, maxLength: 100000 },
                blueprint: {
                  type: "string",
                  description:
                    "Name of the Blueprint that runs the work. Without it, the work uses the Project's Blueprint.",
                },
                awaitWorkspaceImage: { type: "boolean" },
              },
              required: ["organizationId", "title", "instruction"],
            }),
            operation("invitations.create", {
              type: "object",
              properties: { organizationId: uuid, email: { type: "string", maxLength: 320 } },
              required: ["organizationId", "email"],
            }),
            operation("alerts.connect", {
              type: "object",
              properties: {
                organizationId: uuid,
                tool: { enum: ["sentry", "alertmanager"] },
                clientSecret: {
                  type: "string",
                  minLength: 1,
                  writeOnly: true,
                  description: "The Client Secret of your Sentry integration.",
                },
              },
              required: ["organizationId", "tool"],
            }),
            operation("runners.list", {
              type: "object",
              properties: { organizationId: uuid },
              required: ["organizationId"],
            }),
            operation("projects.configure", {
              type: "object",
              properties: {
                organizationId: uuid,
                projectId: { type: "string", minLength: 1 },
                name: { type: "string", minLength: 1, description: "The Project's name." },
                runnerId: {
                  type: ["string", "null"],
                  pattern: "^[0-9a-f-]{36}$",
                  description:
                    "null to run the Project's work on managed machines, or the UUID of a registered Runner.",
                },
              },
              required: ["organizationId", "projectId"],
            }),
            operation("chat.web-post", {
              type: "object",
              properties: {
                organizationId: uuid,
                text: { type: "string" },
                files: { type: "array", items: uuid },
              },
              required: ["organizationId", "text"],
            }),
            operation("chat.web-upload", {
              type: "object",
              properties: {
                organizationId: uuid,
                name: { type: "string" },
                content: { type: "string" },
              },
              required: ["organizationId", "name", "content"],
            }),
            operation("chat.configure-policy", {
              type: "object",
              properties: {
                organizationId: uuid,
                enabled: { type: "boolean", description: "Whether Chat answers." },
                resources: {
                  type: ["object", "null"],
                  patternProperties: {
                    "^[a-z][a-z0-9-]*$": { type: "string", enum: ["read", "write"] },
                  },
                  description:
                    "The level Chat gets on each resource; null lets Chat use every operation.",
                },
              },
              required: ["organizationId"],
            }),
            operation("model-accounts.add", {
              type: "object",
              properties: {
                organizationId: uuid,
                label: { type: "string", minLength: 1 },
                limit: {
                  type: ["integer", "null"],
                  minimum: 1,
                  description: "The most Runs at once.",
                },
                auth: {
                  anyOf: [
                    {
                      type: "object",
                      properties: {
                        type: { const: "api" },
                        key: { type: "string", writeOnly: true },
                      },
                      required: ["type", "key"],
                    },
                    {
                      type: "object",
                      properties: { type: { const: "oauth" }, refresh: { type: "boolean" } },
                      required: ["type", "refresh"],
                    },
                  ],
                },
                scopes: { type: "array", items: { enum: ["read", "write"] } },
                tier: {
                  anyOf: [
                    { const: "standard", type: "string" },
                    { const: "priority", type: "string" },
                  ],
                },
              },
              required: ["organizationId", "label", "limit", "auth", "scopes", "tier"],
            }),
          ),
        );
      const body = await request.json();
      requests.push({ path: pathname, body });
      if (pathname === "/api/commands/organizations/list")
        return organizationsRefused
          ? Response.json(
              {
                error: {
                  code: "DELEGATION_CAPABILITY_FORBIDDEN",
                  message: "This delegation can't call organizations.list.",
                },
              },
              { status: 403 },
            )
          : Response.json({ organizations });
      if (pathname === "/api/commands/runners/list") return Response.json({ runners });
      if (pathname === "/api/commands/projects/list")
        return Response.json(noProject ? [] : projects);
      if (
        pathname === "/api/commands/projects/configure" &&
        Value.Check(commandObjectInputSchema, body) &&
        !("name" in body) &&
        !("runnerId" in body)
      )
        return Response.json(
          {
            error: {
              code: "PROJECT_UPDATE_EMPTY",
              message: "Pass at least one of name and runnerId.",
              details: { fields: ["name", "runnerId"], pick: "some" },
            },
          },
          { status: 400 },
        );
      if (pathname === "/api/commands/projects/configure") return Response.json({ project: body });
      if (
        pathname === "/api/commands/chat/configure-policy" &&
        Value.Check(commandObjectInputSchema, body) &&
        !("enabled" in body) &&
        !("resources" in body)
      )
        return Response.json(
          {
            error: {
              code: "CHAT_POLICY_UPDATE_EMPTY",
              message: "Pass at least one of enabled and resources.",
              details: { fields: ["enabled", "resources"], pick: "some" },
            },
          },
          { status: 400 },
        );
      if (pathname === "/api/commands/chat/configure-policy")
        return Response.json({ policy: body });
      if (
        pathname === "/api/commands/alerts/connect" &&
        (!Value.Check(Type.Object({ clientSecret: Type.String() }), body) ||
          Value.Check(Type.Object({ tool: Type.Literal("alertmanager") }), body))
      )
        return Response.json(
          {
            error: {
              code: "ALERT_SOURCE_INVALID",
              message: "Sentry needs its integration's clientSecret, and Alertmanager takes none.",
              details: { fields: ["clientSecret"], pick: "one" },
            },
          },
          { status: 400 },
        );
      if (pathname === "/api/commands/alerts/connect")
        return Response.json({ sourceId: "source-1" });
      if (unknownFieldChosen && pathname === "/api/commands/sessions/dispatch")
        return Response.json(
          {
            error: {
              code: "BLUEPRINT_CHOICE_REQUIRED",
              message: 'Project "Website" has several Blueprints.',
              details: {
                field: "lane",
                choices: [{ value: "Fix a bug", name: "Fix a bug" }],
              },
            },
          },
          { status: 409 },
        );
      if (
        projectChosen &&
        pathname === "/api/commands/sessions/dispatch" &&
        !Value.Check(Type.Object({ projectId: Type.String() }), body)
      )
        return Response.json(
          {
            error: {
              code: "PROJECT_REQUIRED",
              message:
                "Nothing started: name the Project to start the work in, one of Operations, Website.",
              details: {
                field: "projectId",
                choices: projects.map(({ id, name }) => ({ value: id, name })),
              },
            },
          },
          { status: 422 },
        );
      if (
        issueRequired &&
        pathname === "/api/commands/sessions/dispatch" &&
        !Value.Check(
          Type.Object({ issue: Type.String(), inputs: Type.Object({ dryRun: Type.Boolean() }) }),
          body,
        )
      )
        return Response.json(
          {
            error: {
              code: "BLUEPRINT_INPUT_MISSING",
              message:
                "Inputs without a usable value: issue (missing; pass it as `issue`), dryRun (missing; pass it in `inputs`).",
              details: {
                inputs: [
                  {
                    name: "issue",
                    source: "issue",
                    type: "string",
                    description: "The issue to work on, such as ENG-224 or 123.",
                    problem: "missing",
                  },
                  { name: "dryRun", source: "dispatch", type: "boolean", problem: "missing" },
                ],
              },
            },
          },
          { status: 409 },
        );
      if (
        blueprintChosen &&
        pathname === "/api/commands/sessions/dispatch" &&
        !Value.Check(Type.Object({ blueprint: Type.String() }), body)
      )
        return Response.json(
          {
            error: {
              code: "BLUEPRINT_CHOICE_REQUIRED",
              message:
                'Project "Website" has several Blueprints. Choose the one that fits the work and pass its name as `blueprint`.\n- "Fix a bug": Fixes a reported bug.\n- "Weekly churn report": Writes the churn report.',
              details: {
                field: "blueprint",
                choices: [
                  { value: "Fix a bug", name: "Fix a bug", description: "Fixes a reported bug." },
                  {
                    value: "Weekly churn report",
                    name: "Weekly churn report",
                    description: "Writes the churn report.",
                  },
                ],
              },
            },
          },
          { status: 409 },
        );
      if (pathname === "/api/commands/chat/web-upload")
        return Response.json({ id: `upload-${requests.length}` });
      return Response.json({ sessionId: "session-1" });
    },
  });
  afterAll(() => api.stop(true));
  const connection = { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: "person" };

  it("asks for the required fields one by one, with pickers for listed IDs, and for no optional field", async () => {
    requests.length = 0;
    const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);

    await cli.answer("Side project", "\r");
    await cli.answer("title", "Churn report\r");
    await cli.answer("instruction", "Write this week's churn report.\r\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(cli.screen()).toContain('"sessionId": "session-1"');
    expect(cli.screen()).not.toContain("blueprint");
    expect(requests.at(-1)).toEqual({
      path: "/api/commands/sessions/dispatch",
      body: {
        organizationId: organizations[0]?.id,
        title: "Churn report",
        instruction: "Write this week's churn report.",
      },
    });
  });

  it("uploads the files that --file names and sends them with the message, after the ones in the input", async () => {
    requests.length = 0;
    const folder = await mkdtemp(join(fixtureDirectory, "files-"));
    const photo = join(folder, "invoice.jpg");
    const notes = join(folder, "notes.txt");
    await writeFile(photo, new Uint8Array([255, 216, 255, 0]));
    await writeFile(notes, "Book it under travel.");
    const organizationId = organizations[0]?.id;
    const input = { organizationId, text: "Enter this invoice.", files: ["upload-0"] };

    const result = await runCli(
      ["--json", "invoke", "chat.web-post", "--input", JSON.stringify(input)].concat(
        ["--file", photo],
        ["--file", notes],
      ),
      connection,
    );

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      {
        path: "/api/commands/chat/web-upload",
        body: { organizationId, name: "invoice.jpg", content: "/9j/AA==" },
      },
      {
        path: "/api/commands/chat/web-upload",
        body: { organizationId, name: "notes.txt", content: btoa("Book it under travel.") },
      },
      {
        path: "/api/commands/chat/web-post",
        body: { ...input, files: ["upload-0", "upload-1", "upload-2"] },
      },
    ]);
  });

  it.each([
    ["a file that isn't there", "chat.web-post", "FILE_NOT_FOUND"],
    ["a file for a command that takes none", "sessions.dispatch", "INVALID_USAGE"],
  ])("sends nothing with %s", async (_case, command, code) => {
    requests.length = 0;
    const result = await runCli(
      ["--json", "invoke", command, "--input", "{}"].concat([
        "--file",
        join(fixtureDirectory, "absent.pdf"),
      ]),
      connection,
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
    expect(requests).toEqual([]);
  });

  it("takes the input as JSON in the command itself", async () => {
    requests.length = 0;
    const input = { organizationId: organizations[0]?.id, instruction: "Say it's done." };
    const result = await runCli(
      ["--json", "invoke", "sessions.dispatch", "--input", JSON.stringify(input)],
      connection,
    );

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([{ path: "/api/commands/sessions/dispatch", body: input }]);
  });

  it.each([
    { form: "JSON", input: '{"auth":{"type":"api","key":"hunter2"}}' },
    { form: "broken JSON", input: '{"auth":{"type":"api","key":hunter2}}' },
  ])(
    "takes no $form in the command itself for a command whose input can hold a secret, and neither repeats nor sends it",
    async ({ input }) => {
      requests.length = 0;
      const result = await runCli(
        ["--json", "invoke", "model-accounts.add", "--input", input],
        connection,
      );

      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "INVALID_INPUT_SOURCE" } });
      expect(result.stdout + result.stderr).not.toContain("hunter2");
      expect(requests).toEqual([]);
    },
  );

  it.each([
    ["malformed input", `@${malformedInput}`, "INVALID_INPUT_JSON"],
    ["input that names a file without @", "dispatch.json", "INVALID_INPUT_JSON"],
    ["a missing input file", `@${join(fixtureDirectory, "absent.json")}`, "INPUT_FILE_NOT_FOUND"],
  ])("reports %s with its own error code", async (_case, input, code) => {
    const result = await runCli(
      ["--json", "invoke", "sessions.dispatch", "--input", input],
      connection,
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });

  it("takes one line, and Enter as its end, for an address, a name or a title", async () => {
    requests.length = 0;
    const cli = await inTerminal(["invoke", "invitations.create"], connection);

    await cli.answer("Side project", "\r");
    await cli.answer("email", "ada@example.com\r");
    const exitCode = await cli.exited;

    expect(exitCode, cli.screen()).toBe(0);
    expect(requests.at(-1)?.body).toEqual({
      organizationId: organizations[0]?.id,
      email: "ada@example.com",
    });
  });

  it("says that there's no Project and which command creates one before it asks for the work", async () => {
    requests.length = 0;
    noProject = true;
    try {
      const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);
      await cli.answer("Side project", "\r");
      const exitCode = await cli.exited;

      expect(exitCode).toBe(1);
      expect(cli.screen()).toContain("projects.create");
      expect(cli.screen()).not.toContain("instruction");
      expect(requests.map(({ path }) => path)).not.toContain("/api/commands/sessions/dispatch");
    } finally {
      noProject = false;
    }
  });

  it("finds a listed ID by the name a person types, and keeps asking when Enter finds none", async () => {
    requests.length = 0;
    const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);

    await cli.answer("organizationId", "zzz\r");
    expect(await cli.shows("Choose one."), cli.screen()).toBe(true);
    cli.type("\x7f\x7f\x7fside\r");
    await cli.answer("title", "Churn report\r");
    await cli.answer("instruction", "Write this week's churn report.\r\r");
    const exitCode = await cli.exited;

    expect(exitCode, cli.screen()).toBe(0);
    expect(requests.at(-1)?.body).toMatchObject({ organizationId: organizations[1]?.id });
  });

  it("takes the fields --input sets, optional ones included, and asks in a terminal only for the required ones it leaves out", async () => {
    requests.length = 0;
    const input = join(fixtureDirectory, "dispatch-blueprint.json");
    await writeFile(input, JSON.stringify({ blueprint: "Weekly churn report" }));
    const cli = await inTerminal(
      ["invoke", "sessions.dispatch", "--input", `@${input}`],
      connection,
    );

    await cli.answer("Side project", "\r");
    await cli.answer("title", "Churn report\r");
    await cli.answer("instruction", "Write this week's churn report.\r\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(requests.at(-1)).toEqual({
      path: "/api/commands/sessions/dispatch",
      body: {
        blueprint: "Weekly churn report",
        organizationId: organizations[0]?.id,
        title: "Churn report",
        instruction: "Write this week's churn report.",
      },
    });
  });

  it("asks in a terminal for the field each refusal lists choices for, by the field's description and without the refusal's text, and sends the call again with each one chosen", async () => {
    requests.length = 0;
    projectChosen = true;
    blueprintChosen = true;
    const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);

    await cli.answer("Side project", "\r");
    await cli.answer("title", "Churn report\r");
    await cli.answer("instruction", "Write this week's churn report.\r\r");
    await cli.answer("projectId: The Project to start the work in.", "\x1b[B\r");
    await cli.answer("blueprint: Name of the Blueprint that runs the work.", "\x1b[B\r");
    const exitCode = await cli.exited;
    projectChosen = false;
    blueprintChosen = false;

    expect(exitCode).toBe(0);
    expect(cli.screen()).not.toContain("Nothing started");
    expect(cli.screen()).not.toContain("has several Blueprints");
    const dispatched = {
      organizationId: organizations[0]?.id,
      title: "Churn report",
      instruction: "Write this week's churn report.",
    };
    expect(requests.filter(({ path }) => path === "/api/commands/sessions/dispatch")).toEqual([
      { path: "/api/commands/sessions/dispatch", body: dispatched },
      {
        path: "/api/commands/sessions/dispatch",
        body: { ...dispatched, projectId: projects[1]?.id },
      },
      {
        path: "/api/commands/sessions/dispatch",
        body: { ...dispatched, projectId: projects[1]?.id, blueprint: "Weekly churn report" },
      },
    ]);
  });

  it("asks in a terminal for a field a refusal names without choices, by the field's own schema, and sends the call again with what was answered before", async () => {
    requests.length = 0;
    const secret = "sentry-client-secret-0123456789";
    const cli = await inTerminal(["invoke", "alerts.connect"], connection);

    await cli.answer("Side project", "\r");
    await cli.answer("tool", "\r");
    await cli.answer("clientSecret: The Client Secret of your Sentry integration.", `${secret}\r`);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(cli.screen()).not.toContain("Sentry needs its integration's clientSecret");
    expect(cli.screen()).not.toContain(secret);
    const sent = { organizationId: organizations[0]?.id, tool: "sentry" };
    expect(requests.filter(({ path }) => path === "/api/commands/alerts/connect")).toEqual([
      { path: "/api/commands/alerts/connect", body: sent },
      { path: "/api/commands/alerts/connect", body: { ...sent, clientSecret: secret } },
    ]);
  });

  it("writes a refusal that names a field the call already set, and asks nothing", async () => {
    requests.length = 0;
    const input = join(fixtureDirectory, "alertmanager-with-secret.json");
    await writeFile(input, JSON.stringify({ tool: "alertmanager", clientSecret: "unused" }));
    const cli = await inTerminal(["invoke", "alerts.connect", "--input", `@${input}`], connection);

    await cli.answer("Side project", "\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain("ALERT_SOURCE_INVALID");
    expect(requests.filter(({ path }) => path === "/api/commands/alerts/connect")).toHaveLength(1);
  });

  it("asks which of an update's fields to set, then an ID field it picks with that field's picker, never sending null for a nullable one", async () => {
    requests.length = 0;
    const input = join(fixtureDirectory, "project-unchanged.json");
    await writeFile(input, JSON.stringify({ projectId: "project-1" }));
    const cli = await inTerminal(
      ["invoke", "projects.configure", "--input", `@${input}`],
      connection,
    );

    await cli.answer("Side project", "\r");
    await cli.answer("Set which?", "\x1b[B \r");
    await cli.answer("Desk runner", "\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    const sent = { organizationId: organizations[0]?.id, projectId: "project-1" };
    expect(requests.filter(({ path }) => path === "/api/commands/projects/configure")).toEqual([
      { path: "/api/commands/projects/configure", body: sent },
      { path: "/api/commands/projects/configure", body: { ...sent, runnerId: runners[0]?.id } },
    ]);
  });

  it("asks a nullable map an update's refusal names for its entries, and never sends null for it", async () => {
    requests.length = 0;
    const input = join(fixtureDirectory, "policy-unchanged.json");
    await writeFile(input, JSON.stringify({}));
    const cli = await inTerminal(
      ["invoke", "chat.configure-policy", "--input", `@${input}`],
      connection,
    );

    await cli.answer("Side project", "\r");
    await cli.answer("Set which?", "\x1b[B \r");
    await cli.answer("name of another entry", "sessions\r");
    await cli.answer("resources.sessions", "\r");
    await cli.answer("name of another entry", "\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    const sent = { organizationId: organizations[0]?.id };
    expect(requests.filter(({ path }) => path === "/api/commands/chat/configure-policy")).toEqual([
      { path: "/api/commands/chat/configure-policy", body: sent },
      {
        path: "/api/commands/chat/configure-policy",
        body: { ...sent, resources: { sessions: "read" } },
      },
    ]);
  });

  it("asks nothing for a field a refusal lists choices for that the command doesn't take, and writes the refusal", async () => {
    requests.length = 0;
    unknownFieldChosen = true;
    const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);

    await cli.answer("Side project", "\r");
    await cli.answer("title", "Churn report\r");
    await cli.answer("instruction", "Write this week's churn report.\r\r");
    const exitCode = await cli.exited;
    unknownFieldChosen = false;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain("BLUEPRINT_CHOICE_REQUIRED");
    expect(requests.filter(({ path }) => path === "/api/commands/sessions/dispatch")).toHaveLength(
      1,
    );
  });

  it("writes a refusal with choices, and asks nothing, outside a terminal", async () => {
    requests.length = 0;
    blueprintChosen = true;
    const input = join(fixtureDirectory, "dispatch-unchosen.json");
    await writeFile(
      input,
      JSON.stringify({
        organizationId: organizations[0]?.id,
        projectId: projects[0]?.id,
        title: "Churn report",
        instruction: "Write this week's churn report.",
      }),
    );
    const result = await runCli(
      ["--json", "invoke", "sessions.dispatch", "--input", `@${input}`],
      connection,
    );
    blueprintChosen = false;

    expect([result.exitCode, JSON.parse(result.stderr)]).toEqual([
      1,
      expect.objectContaining({
        error: expect.objectContaining({
          code: "BLUEPRINT_CHOICE_REQUIRED",
          details: expect.objectContaining({ field: "blueprint" }),
        }),
      }),
    ]);
    expect(requests.filter(({ path }) => path === "/api/commands/sessions/dispatch")).toHaveLength(
      1,
    );
  });

  it("asks in one pass for the issue and every Blueprint input that the dispatch answers is missing, and sends the dispatch again with them", async () => {
    requests.length = 0;
    issueRequired = true;
    const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);

    await cli.answer("Side project", "\r");
    await cli.answer("title", "Reproduce the crash\r");
    await cli.answer("instruction", "Reproduce the crash on an empty timezone.\r\r");
    await cli.answer("issue: The issue to work on, such as ENG-224 or 123.", "58\r");
    await cli.answer("inputs.dryRun", "\r");
    const exitCode = await cli.exited;
    issueRequired = false;

    expect(exitCode).toBe(0);
    expect(cli.screen()).toContain('"sessionId": "session-1"');
    const dispatched = {
      organizationId: organizations[0]?.id,
      title: "Reproduce the crash",
      instruction: "Reproduce the crash on an empty timezone.",
    };
    expect(requests.filter(({ path }) => path === "/api/commands/sessions/dispatch")).toEqual([
      { path: "/api/commands/sessions/dispatch", body: dispatched },
      {
        path: "/api/commands/sessions/dispatch",
        body: { ...dispatched, inputs: { dryRun: true }, issue: "58" },
      },
    ]);
  });

  it("asks for an ID by typing when its list refuses", async () => {
    requests.length = 0;
    organizationsRefused = true;
    const cli = await inTerminal(["invoke", "sessions.dispatch"], connection);

    await cli.answer("organizationId", `${organizations[1]?.id}\r`);
    await cli.answer("title", "Churn report\r");
    await cli.answer("instruction", "Write this week's churn report.\r\r");
    const exitCode = await cli.exited;
    organizationsRefused = false;

    expect(exitCode).toBe(0);
    expect(requests.at(-1)).toEqual({
      path: "/api/commands/sessions/dispatch",
      body: {
        organizationId: organizations[1]?.id,
        title: "Churn report",
        instruction: "Write this week's churn report.",
      },
    });
  });

  it("asks which kind a union is, whether to set a nullable field, and which values an enum list holds, and masks a secret", async () => {
    requests.length = 0;
    const key = `sk-test-${crypto.randomUUID()}`;
    const cli = await inTerminal(["invoke", "model-accounts.add"], connection);

    await cli.answer("Side project", "\x1b[B\r");
    await cli.answer("label", "Claude\r");
    await cli.answer("Set limit", "\r");
    await cli.answer("limit: The most Runs at once.", "5\r");
    await cli.answer("type oauth", "\r");
    await cli.answer("auth.key", `${key}\r`);
    await cli.answer("scopes", "\x1b[B \r");
    await cli.answer("priority", "\x1b[B\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(cli.screen()).not.toContain(key);
    expect(requests.at(-1)).toEqual({
      path: "/api/commands/model-accounts/add",
      body: {
        organizationId: organizations[1]?.id,
        label: "Claude",
        limit: 5,
        auth: { type: "api", key },
        scopes: ["write"],
        tier: "priority",
      },
    });
  });
});

describe("devboxes connect", () => {
  const organizationId = "0198a0b0-0000-7000-8000-000000000001";
  const code = `pasted-code-${crypto.randomUUID()}#state`;
  const key = `sk-ant-api03-${crypto.randomUUID()}`;
  const managersOnly = "Only an Organization owner or admin can connect a model account.";
  let manages = true;
  let completeAnswers: object[] = [];
  const starts: unknown[] = [];
  let startedLabel: string | undefined;
  const completions: unknown[] = [];
  const accountWrites: { operation: string; body: unknown }[] = [];
  const chosen = [{ accountId: "account-0", modelId: "earlier-model" }];
  let candidates: object[] = chosen;
  let refused: { path: string; status: number; code: string; message: string } | undefined;
  const selections: string[] = [];
  let pausedAccounts: { accountId: string; label: string; pausedUntil: string }[] = [];
  const operation = (operationId: string) => ({
    operationId,
    "x-devboxes": {
      effect: "write",
      elevated: false,
      roles: ["owner", "admin"],
      authority: "Organization owner or admin",
    },
  });
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/openapi/json")
        return Response.json(
          catalog(
            ...[
              "model-accounts.providers",
              "model-accounts.inspect",
              "model-accounts.connect-start",
              "model-accounts.connect-complete",
              "model-accounts.add",
              "model-accounts.update",
              "model-accounts.models",
              "chat.policy",
              "chat.configure-policy",
              "organizations.list",
            ].map(operation),
          ),
        );
      if (pathname === "/api/commands/organizations/list")
        return request.headers.get("authorization") === "Bearer connect-session"
          ? Response.json({
              organizations: [
                { id: organizationId, name: "Acme", role: "owner" },
                {
                  id: "0198a0b0-0000-7000-8000-000000000002",
                  name: "Client workspace",
                  role: "member",
                },
              ],
            })
          : Response.json(
              {
                error: {
                  code: "AUTHENTICATION_REQUIRED",
                  message: "A current account session is required.",
                },
              },
              { status: 401 },
            );
      if (pathname === "/api/commands/model-accounts/providers") {
        const unavailable = manages ? null : managersOnly;
        return Response.json([
          {
            id: "openai",
            name: "OpenAI",
            deviceFlow: true,
            apiKey: true,
            plans: "Any plan. Stronger models need Plus or higher.",
            signInName: "ChatGPT",
            unavailable,
          },
          {
            id: "claude-subscription",
            name: "Claude subscription",
            deviceFlow: true,
            apiKey: false,
            plans: "Pro, Max, Team or Enterprise",
            signInName: "Claude",
            unavailable,
          },
          {
            id: "anthropic",
            name: "Anthropic",
            deviceFlow: false,
            apiKey: true,
            plans: null,
            signInName: null,
            unavailable,
          },
          {
            id: "xai",
            name: "xAI",
            deviceFlow: true,
            apiKey: true,
            plans: "SuperGrok",
            signInName: "Grok",
            unavailable: managersOnly,
          },
          {
            id: "local",
            name: "Local",
            deviceFlow: false,
            apiKey: false,
            plans: null,
            signInName: null,
            unavailable,
          },
          {
            id: "handler",
            name: "Handler",
            deviceFlow: true,
            apiKey: false,
            plans: "Any plan",
            signInName: "Handler",
            unavailable,
          },
          {
            id: "cloudflare-workers-ai",
            name: "Cloudflare Workers AI",
            deviceFlow: false,
            apiKey: true,
            plans: null,
            signInName: null,
            unavailable,
            asks: [{ name: "CLOUDFLARE_ACCOUNT_ID", label: "Cloudflare account ID" }],
          },
        ]);
      }
      if (pathname === "/api/commands/model-accounts/inspect") {
        const { accountId } = await request.json();
        return Response.json({
          id: accountId,
          accountLabel: null,
          version: 1,
          credentialRefusedAt: null,
          ...(accountId === "account-endpoint"
            ? {
                providerId: "own-endpoint",
                label: "Lab",
                authType: "api",
                host: "models.example.com",
              }
            : accountId === "account-openai"
              ? { providerId: "openai", label: "OpenAI", authType: "api", host: null }
              : { providerId: "anthropic", label: "Anthropic", authType: "api", host: null }),
        });
      }
      if (pathname === "/api/commands/model-accounts/connect-start") {
        const body = await request.json();
        starts.push(body);
        startedLabel = body.label;
        return Response.json({
          attemptId: "attempt-1",
          userCode: ["openai", "handler"].includes(body.providerId) ? "ABCD-1234" : null,
          verificationUrl:
            body.providerId === "handler"
              ? "file:///Applications/Calculator.app"
              : `https://sign-in.example/${body.providerId}?state=state`,
          signsInAs: body.providerId === "openai" ? "Codex CLI" : "Claude Code",
          intervalSeconds: 0,
          expiresAt: null,
        });
      }
      if (pathname === "/api/commands/model-accounts/connect-complete") {
        completions.push(await request.json());
        return Response.json(
          completeAnswers.shift() ?? {
            status: "completed",
            accountId: "account-1",
            label: startedLabel ?? "Claude subscription 2",
          },
        );
      }
      if (pathname === refused?.path) {
        const { status, code, message } = refused;
        return Response.json({ error: { code, message } }, { status });
      }
      if (pathname === "/api/commands/chat/policy")
        return Response.json({ enabled: true, candidates });
      if (pathname === "/api/commands/model-accounts/models")
        return Response.json(
          [
            { accountId: "account-0", modelId: "other", name: "Other", contextTokens: 400_000 },
            { accountId: "account-2", modelId: "small", name: "Small", contextTokens: 128_000 },
            { accountId: "account-2", modelId: "large", name: "Large", contextTokens: 400_000 },
          ].map((model) => ({
            ...model,
            providerId: "anthropic",
            efforts: [],
            ...(selections.at(-1)?.includes(model.modelId) && {
              newWork: { state: model.modelId === "small" ? "chat-only" : "runs" },
            }),
          })),
        );
      if (pathname === "/api/commands/chat/configure-policy") {
        selections.push(await request.text());
        return Response.json({ enabled: true, candidates: [], pausedAccounts });
      }
      const written = await request.json();
      accountWrites.push({ operation: pathname, body: written });
      return Response.json({
        id: "account-2",
        providerId: "anthropic",
        label: written.label ?? "Anthropic 2",
        authType: "api",
        accountLabel: null,
        version: 1,
      });
    },
  });
  afterAll(() => api.stop(true));
  const connectTo = (...args: string[]) => [
    "connect",
    ...args,
    "--organization",
    organizationId,
    "--label",
    "Claude",
  ];
  const connection = { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: "connect-token" };
  const reset = () => {
    manages = true;
    completeAnswers = [];
    candidates = chosen;
    refused = undefined;
    pausedAccounts = [];
    selections.length = 0;
    starts.length = 0;
    completions.length = 0;
    accountWrites.length = 0;
  };
  it("shows the sign-in URL, sends the pasted code, and never prints the code", async () => {
    reset();
    const result = await runCli(
      connectTo("claude-subscription"),
      connection,
      undefined,
      `${code}\n`,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("Open https://sign-in.example/claude-subscription?state=state");
    expect(result.stdout).toBe("Connected Claude as model account account-1.\n");
    expect(`${result.stdout}${result.stderr}`).not.toContain(code);
    expect(completions).toEqual([{ organizationId, attemptId: "attempt-1", code }]);
  });

  const connectWithoutModel = async () => {
    reset();
    candidates = [];
    const cli = await inTerminal(connectTo("anthropic"), { ...connection, TZ: "Europe/Berlin" });
    await cli.answer("Paste the Anthropic API key", `${key}\r`);
    return cli;
  };
  const where = `${api.url.origin}/settings/chat?organization=${organizationId}`;
  const select = `Select one at ${where} or with devboxes invoke chat.configure-policy.`;
  const question = "Which model should work and Chat run on?";
  const lastLine = (screen: string) =>
    Bun.stripANSI(screen).replaceAll("\r", "").trimEnd().split("\n").at(-1);

  it.each([
    {
      picks: "Large",
      keys: "\x1b[B\x1b[B\r",
      modelId: "large",
      says: "Work and Chat run on Large.",
    },
    {
      picks: "Small, which only Chat can use",
      keys: "\x1b[B\r",
      modelId: "small",
      says: `Chat runs on Small. No model is selected for work yet. ${select}`,
    },
  ])(
    "asks which of the new account's models to use while none is selected, and says what the API runs on it: $picks",
    async ({ keys, modelId, says }) => {
      const cli = await connectWithoutModel();
      await cli.answer(question, keys);

      expect(await cli.exited).toBe(0);
      expect({
        offersAnotherAccounts: Bun.stripANSI(cli.screen()).includes("Other"),
        says: lastLine(cli.screen()),
        selections: selections.map((selection) => JSON.parse(selection)),
      }).toEqual({
        offersAnotherAccounts: false,
        says,
        selections: [{ organizationId, candidates: [{ accountId: "account-2", modelId }] }],
      });
    },
  );

  it("marks a model that is too small for work while it's highlighted", async () => {
    const cli = await connectWithoutModel();
    await cli.answer(question, "\x1b[B");
    const marked = await cli.shows("Chat only");
    cli.type("\x1b");

    expect(await cli.exited).toBe(0);
    expect(marked).toBe(true);
  });

  it.each([
    { left: "with Enter", keys: "\r" },
    { left: "with Esc", keys: "\x1b" },
  ])(
    "ends well and says where to select a model when the person leaves the question $left",
    async ({ keys }) => {
      const cli = await connectWithoutModel();
      await cli.answer(question, keys);

      expect(await cli.exited).toBe(0);
      expect(lastLine(cli.screen())).toBe(`No model is selected yet. ${select}`);
      expect(selections).toEqual([]);
    },
  );

  it("keeps asking for a model when Enter finds none", async () => {
    const cli = await connectWithoutModel();
    await cli.answer(question, "zzz\r");
    const asked = await cli.shows("Choose a model.");
    cli.type("\x7f\x7f\x7flarge\r");

    expect(await cli.exited).toBe(0);
    expect({ asked, says: lastLine(cli.screen()) }).toEqual({
      asked: true,
      says: "Work and Chat run on Large.",
    });
  });

  it("says until when the account's limit is used up, so nobody starts work that waits", async () => {
    const cli = await connectWithoutModel();
    pausedAccounts = [
      { accountId: "account-2", label: "Claude", pausedUntil: "2026-12-28T13:30:00.000Z" },
    ];
    await cli.answer(question, "\x1b[B\x1b[B\r");

    expect(await cli.exited).toBe(0);
    expect(lastLine(cli.screen())).toBe(
      "Large is selected. Claude has used up its limit until 28 Dec 2026, 14:30, so nothing runs on it before then.",
    );
  });

  it("ends well and says why when Chat can't run the model", async () => {
    const message = "Chat cannot run anthropic models yet. Choose a model from another provider.";
    const cli = await connectWithoutModel();
    refused = {
      path: "/api/commands/chat/configure-policy",
      status: 409,
      code: "CHAT_PROVIDER_UNSUPPORTED",
      message,
    };
    await cli.answer(question, "\x1b[B\x1b[B\r");

    expect(await cli.exited).toBe(0);
    expect(lastLine(cli.screen())).toBe(`${message} ${select}`);
  });

  const connected = (flags: readonly string[]) =>
    flags.length > 0
      ? `${JSON.stringify({ status: "completed", accountId: "account-2" })}\n`
      : "Connected Claude as model account account-2.\n";
  const script = (flags: readonly string[]) =>
    runCli([...connectTo("anthropic"), ...flags], connection, undefined, `${key}\n`);

  it.each([{ flags: [] }, { flags: ["--json"] }])(
    "asks a script for no model while none is selected, and says where to select one: $flags",
    async ({ flags }) => {
      reset();
      candidates = [];

      expect(await script(flags)).toEqual({
        exitCode: 0,
        stdout: connected(flags),
        stderr: `No model is selected yet. ${select}\n`,
      });
      expect(selections).toEqual([]);
    },
  );

  it("ends well for a token that may connect an account but not read the Chat policy, and says where to look", async () => {
    reset();
    const message = "This delegation does not authorize the command.";
    refused = {
      path: "/api/commands/chat/policy",
      status: 403,
      code: "DELEGATION_UNAVAILABLE",
      message,
    };

    expect(await script([])).toEqual({
      exitCode: 0,
      stdout: connected([]),
      stderr: `devboxes couldn't check whether a model is selected: ${message} See ${where}.\n`,
    });
  });

  it("refuses a provider the person can't connect, with the reason, before it starts a sign-in or reads a key", async () => {
    reset();
    manages = false;
    const signIn = await runCli(
      connectTo("claude-subscription"),
      connection,
      undefined,
      `${code}\n`,
    );
    const apiKey = await runCli(connectTo("anthropic"), connection, undefined, `${key}\n`);

    for (const result of [signIn, apiKey]) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toStartWith(`PROVIDER_UNAVAILABLE: ${managersOnly}`);
      expect(result.stderr).not.toContain("Open ");
    }
    expect(starts).toEqual([]);
    expect(accountWrites).toEqual([]);
  });

  it("refuses a provider that takes neither a sign-in nor an API key, before it reads a key", async () => {
    reset();
    const result = await runCli(connectTo("local"), connection, undefined, `${key}\n`);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toStartWith("PROVIDER_NOT_CONNECTABLE");
    expect(accountWrites).toEqual([]);
  });

  it("refuses a sign-in URL that is not HTTP, before it shows or opens it", async () => {
    reset();
    const cli = await inTerminal(connectTo("handler"), connection);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain("INVALID_SIGN_IN_URL");
    expect(cli.screen()).not.toContain("file:");
    expect(await cli.opened()).toBe(false);
    expect(completions).toEqual([]);
  });

  it("polls a device sign-in until the provider approves it, and fails when the provider refuses", async () => {
    reset();
    completeAnswers = [
      { status: "pending", intervalSeconds: 0 },
      { status: "pending", intervalSeconds: 0 },
    ];
    const approved = await runCli(connectTo("openai"), connection);
    const approvals = completions.length;
    completeAnswers = [{ status: "pending", intervalSeconds: 0 }, { status: "failed" }];
    const refused = await runCli(connectTo("openai"), connection);

    expect(approved.exitCode).toBe(0);
    expect(approved.stderr).toContain("https://sign-in.example/openai?state=state");
    expect(approved.stderr).toContain("ABCD-1234");
    expect(approved.stdout).toBe("Connected Claude as model account account-1.\n");
    expect(approvals).toBe(3);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("MODEL_ACCOUNT_SIGN_IN_FAILED");
    expect(completions).toHaveLength(5);
  });

  it("says the name of the account a sign-in reaches when the Organization already has that account", async () => {
    reset();
    completeAnswers = [{ status: "completed", accountId: "account-7", label: "ChatGPT" }];
    const reached = await runCli(connectTo("openai"), connection);

    expect([reached.exitCode, reached.stdout]).toEqual([
      0,
      "Connected ChatGPT as model account account-7.\n",
    ]);
  });

  it("says which app connect-start answers that the sign-in page names", async () => {
    reset();
    const openai = await runCli(connectTo("openai"), connection);
    const claude = await runCli(
      connectTo("claude-subscription"),
      connection,
      undefined,
      `${code}\n`,
    );

    expect({
      openaiNamesCodexCli: openai.stderr.includes("The page names Codex CLI"),
      claudeNamesClaudeCode: claude.stderr.includes("The page names Claude Code"),
    }).toEqual({ openaiNamesCodexCli: true, claudeNamesClaudeCode: true });
  });

  it("connects an API key from stdin through model-accounts.add, also to a provider with a sign-in, replaces one with --account, and never prints it", async () => {
    reset();
    const added = await runCli(connectTo("anthropic"), connection, undefined, `${key}\n`);
    const replaced = await runCli(
      [...connectTo("anthropic"), "--account", "account-2"],
      connection,
      undefined,
      `${key}\n`,
    );
    const instead = await runCli(
      [...connectTo("openai"), "--api-key"],
      connection,
      undefined,
      `${key}\n`,
    );
    const signInOnly = await runCli(
      [...connectTo("claude-subscription"), "--api-key"],
      connection,
      undefined,
      `${key}\n`,
    );

    expect(signInOnly.exitCode).toBe(1);
    expect(signInOnly.stderr).toStartWith("API_KEY_UNSUPPORTED");
    expect(signInOnly.stderr).toContain("devboxes connect claude-subscription");
    expect(starts).toEqual([]);
    for (const result of [added, replaced, instead]) {
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("Connected Claude as model account account-2.\n");
      expect(`${result.stdout}${result.stderr}`).not.toContain(key);
    }
    expect(accountWrites).toEqual([
      {
        operation: "/api/commands/model-accounts/add",
        body: {
          organizationId,
          providerId: "anthropic",
          label: "Claude",
          auth: { type: "api", key },
        },
      },
      {
        operation: "/api/commands/model-accounts/update",
        body: {
          organizationId,
          accountId: "account-2",
          label: "Claude",
          auth: { type: "api", key },
        },
      },
      {
        operation: "/api/commands/model-accounts/add",
        body: {
          organizationId,
          providerId: "openai",
          label: "Claude",
          auth: { type: "api", key },
        },
      },
    ]);
  });

  it("takes the provider from the account that --account names, and takes a key for an account that has one, telling a piped call without --json the host it goes to", async () => {
    reset();
    const replace = (accountId: string, ...flags: string[]) =>
      runCli([...connectTo(), "--account", accountId, ...flags], connection, undefined, `${key}\n`);
    const endpoint = await replace("account-endpoint");
    const openai = await replace("account-openai");
    const json = await replace("account-endpoint", "--json");

    expect([endpoint.exitCode, openai.exitCode, json.exitCode]).toEqual([0, 0, 0]);
    expect(endpoint.stderr).toContain("The key goes to models.example.com.");
    expect(openai.stderr).not.toContain("goes to");
    expect(json.stderr).toBe("");
    expect(starts).toEqual([]);
    expect(accountWrites).toEqual(
      ["account-endpoint", "account-openai", "account-endpoint"].map((accountId) => ({
        operation: "/api/commands/model-accounts/update",
        body: { organizationId, accountId, label: "Claude", auth: { type: "api", key } },
      })),
    );
  });

  it.each([
    {
      when: "for another provider than the account's",
      provider: ["openai"],
      mayManage: true,
      code: "PROVIDER_MISMATCH",
    },
    {
      when: "from a member, who may not replace it",
      provider: [],
      mayManage: false,
      code: "PROVIDER_UNAVAILABLE",
    },
  ])(
    "refuses to replace an endpoint account's key $when, before it asks for one",
    async ({ provider, mayManage, code }) => {
      reset();
      manages = mayManage;
      const cli = await inTerminal(
        [...connectTo(...provider), "--account", "account-endpoint"],
        connection,
      );
      const exitCode = await cli.exited;

      expect(exitCode).toBe(1);
      expect(cli.screen()).toContain(code);
      expect(cli.screen()).not.toContain("Paste");
      expect(accountWrites).toEqual([]);
    },
  );

  it("says in the question for a new key which host it goes to, when the account's key names a base URL", async () => {
    reset();
    const cli = await inTerminal([...connectTo(), "--account", "account-endpoint"], connection);

    await cli.answer("which goes to models.example.com", `${key}\r`);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(cli.screen()).toContain("Paste the Lab API key, which goes to models.example.com");
    expect(cli.screen()).not.toContain(key);
  });

  it("asks for what a provider's key needs beside it, before the key, and sends it under the name the API gave", async () => {
    reset();
    const cli = await inTerminal(connectTo("cloudflare-workers-ai"), connection);

    await cli.answer("Cloudflare account ID", "acc-7\r");
    await cli.answer("Paste the Cloudflare Workers AI API key", `${key}\r`);
    const exitCode = await cli.exited;
    cli.kill();

    expect(exitCode).toBe(0);
    expect(accountWrites).toEqual([
      {
        operation: "/api/commands/model-accounts/add",
        body: {
          organizationId,
          providerId: "cloudflare-workers-ai",
          label: "Claude",
          auth: { type: "api", key, metadata: { CLOUDFLARE_ACCOUNT_ID: "acc-7" } },
        },
      },
    ]);
  });

  it("refuses to read a key or code from a terminal that shows what is typed", async () => {
    reset();
    const cli = await inTerminal([...connectTo("anthropic"), "--json"], connection);

    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain("INPUT_REQUIRED");
    expect(accountWrites).toEqual([]);
  });

  it("asks for a provider without a terminal to choose one in", async () => {
    reset();
    const result = await runCli(connectTo(), connection);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toStartWith("PROVIDER_REQUIRED");
  });

  it("lets a person choose every provider's sign-in, by the name of what it signs in to, or API key, says why they can't connect the others, and masks the key", async () => {
    reset();
    const cli = await inTerminal(connectTo(), connection);

    await cli.answer("xAI API key", `${"\x1b[B".repeat(4)}\r`);
    await cli.answer("Paste the OpenAI API key", `${key}\r`);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    for (const option of [
      "ChatGPT (browser sign-in)",
      "OpenAI API key",
      "Claude (browser sign-in)",
      "Anthropic API key",
      "Grok (browser sign-in)",
      managersOnly,
    ])
      expect(cli.screen()).toContain(option);
    expect(cli.screen()).not.toContain("Claude subscription API key");
    expect(cli.screen()).toContain("Connected Claude as model account account-2.");
    expect(cli.screen()).not.toContain(key);
    expect(accountWrites).toEqual([
      {
        operation: "/api/commands/model-accounts/add",
        body: {
          organizationId,
          providerId: "openai",
          label: "Claude",
          auth: { type: "api", key },
        },
      },
    ]);
    expect(await cli.opened()).toBe(false);
  });

  it("lists the sign-ins before the API keys, in the order the API gives, and says which plans the selected one takes, and none beside an API key", async () => {
    reset();
    const cli = await inTerminal(connectTo(), connection);
    const selected = () =>
      Bun.stripANSI(cli.screen())
        .split(/\r?\n/)
        .filter((line) => line.includes("●"))
        .at(-1)
        ?.replace(/^.*●/, "●")
        .trimEnd();

    const rows = [];
    for (const label of [
      "ChatGPT (browser sign-in)",
      "Claude (browser sign-in)",
      "Grok (browser sign-in)",
      "Handler (browser sign-in)",
      "OpenAI API key",
    ]) {
      for (let tick = 0; tick < 200 && !selected()?.includes(label); tick++) await Bun.sleep(25);
      rows.push(selected());
      cli.type("\x1b[B");
    }
    cli.kill();

    expect(rows).toEqual([
      "● ChatGPT (browser sign-in) (Any plan. Stronger models need Plus or higher.)",
      "● Claude (browser sign-in) (Pro, Max, Team or Enterprise)",
      expect.stringMatching(/^● Grok \(browser sign-in\)/),
      "● Handler (browser sign-in) (Any plan)",
      "● OpenAI API key",
    ]);
  });

  it("finds a provider by what the person types, and keeps asking when Enter finds none", async () => {
    reset();
    const cli = await inTerminal(connectTo(), connection);

    await cli.answer("Connect", "zzz\r");
    expect(await cli.shows("Choose a provider."), cli.screen()).toBe(true);
    cli.type("\x7f\x7f\x7fanthropic\r");
    await cli.answer("Paste the Anthropic API key", `${key}\r`);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(accountWrites).toMatchObject([{ body: { providerId: "anthropic" } }]);
  });

  it("finds a provider's sign-in by the provider's name, also where the sign-in has another", async () => {
    reset();
    const cli = await inTerminal(connectTo(), connection);

    await cli.answer("Connect", "openai\r");
    const exitCode = await cli.exited;

    expect(exitCode, cli.screen()).toBe(0);
    expect(cli.screen()).toContain("https://sign-in.example/openai");
  });

  it("asks for the Organization among those where the person may connect a model account, leaves the model account's name to devboxes, and says the name devboxes gave it", async () => {
    reset();
    const config = join(fixtureDirectory, "connect-session.json");
    await writeFile(
      config,
      JSON.stringify({ apiBaseUrl: `${api.url.origin}/api`, sessionToken: "connect-session" }),
    );
    await chmod(config, 0o600);
    const cli = await inTerminal(["--config", config, "connect", "anthropic"], {});

    await cli.answer("Acme", "\r");
    await cli.answer("Paste the Anthropic API key", `${key}\r`);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(cli.screen()).not.toContain("Client workspace");
    expect(cli.screen()).toContain("Connected Anthropic 2 as model account account-2.");
    expect(accountWrites).toEqual([
      {
        operation: "/api/commands/model-accounts/add",
        body: {
          organizationId,
          providerId: "anthropic",
          auth: { type: "api", key },
        },
      },
    ]);
  });

  it("has a delegation token name the Organization with --organization, since only an account session lists them", async () => {
    reset();
    const cli = await inTerminal(["connect", "anthropic"], connection);
    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain(
      "ORGANIZATION_REQUIRED: A delegation token can't list where you're a member. Name one with --organization <id>.",
    );
  });

  it("won't connect an option the person can't connect that Enter chose", async () => {
    reset();
    manages = false;
    const cli = await inTerminal(connectTo(), connection);

    await cli.answer("Grok (browser sign-in)", "\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain(`PROVIDER_UNAVAILABLE: ${managersOnly}`);
    expect(cli.screen()).not.toContain("Open ");
    expect(starts).toEqual([]);
    expect(await cli.opened()).toBe(false);
  });
});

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
  let imagePulls = 0;
  const docker = Bun.serve({
    unix: join(fixtureDirectory, "docker.sock"),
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
      if (pathname.endsWith("/images/create")) imagePulls += 1;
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
    const front = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/internal/execution/runners/identify")
          return Response.json({ id: fixtureRunnerId, ...identity });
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
        return fetch(new URL(`${url.pathname}${url.search}`, origin), {
          method: request.method,
          headers: request.headers,
          body: request.method === "GET" ? undefined : await request.arrayBuffer(),
          redirect: "manual",
        });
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
    await until(() => streamRefusals >= 2 || runner.listener.exitCode !== null);

    expect({
      exitCode: runner.listener.exitCode,
      askedAgain: claims > 1,
      said: runner.output.stderr.match(
        /devboxes lost the API's wake stream, and reads it again: .*The wake stream is restarting\./g,
      )?.length,
    }).toEqual({ exitCode: null, askedAgain: true, said: 1 });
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

describe("devboxes mcp", () => {
  it("invokes an operation the API starts advertising after the server's first discovery", async () => {
    const operation = (operationId: string) => ({
      operationId,
      summary: "List the Organization's Sessions",
      "x-devboxes": { effect: "read", roles: everyRole, authority: "Organization member" },
    });
    const operations = [operation("sessions.list")];
    const invoked: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/openapi/json") return Response.json(catalog(...operations));
        invoked.push(pathname);
        return Response.json({ sessionId: "session-1" });
      },
    });
    await using client = await mcpClient({
      DEVBOXES_API_URL: api.url.origin,
      DEVBOXES_TOKEN: "scoped",
    });
    const listed = await client.callTool({ name: "devboxes_describe", arguments: {} });
    operations.push(operation("sessions.inspect"));
    const inspected = await client.callTool({
      name: "devboxes_invoke",
      arguments: { command: "sessions.inspect", input: {} },
    });

    expect(listed.structuredContent).toEqual({
      commands: [
        {
          operationId: "sessions.list",
          effect: "read",
          summary: "List the Organization's Sessions",
        },
      ],
    });
    expect(inspected.isError).toBeUndefined();
    expect(inspected.structuredContent).toMatchObject({
      status: 200,
      data: { sessionId: "session-1" },
    });
    expect(invoked).toEqual(["/api/commands/sessions/inspect"]);
  });

  it("describes a command with the manual the API serves, short by default and full with detail full", async () => {
    const manual = (detail: string | null) => ({
      openapi: "3.1.0",
      commands: [{ operationId: "sessions.dispatch", detail }],
      components: { "x-any": "A manual passes through as the API serves it." },
    });
    const requested: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        requested.push(`${url.pathname}${url.search}`);
        return Response.json(manual(url.searchParams.get("detail")));
      },
    });
    await using client = await mcpClient({
      DEVBOXES_API_URL: api.url.origin,
      DEVBOXES_TOKEN: "scoped",
    });
    const short = await client.callTool({
      name: "devboxes_describe",
      arguments: { command: "sessions.dispatch" },
    });
    const full = await client.callTool({
      name: "devboxes_describe",
      arguments: { command: "sessions.dispatch", detail: "full" },
    });
    const stray = await client.callTool({
      name: "devboxes_describe",
      arguments: { detail: "full" },
    });

    expect({
      short: short.structuredContent,
      full: full.structuredContent,
      stray: { isError: stray.isError, code: Object(stray.structuredContent).error?.code },
      requested,
    }).toEqual({
      short: manual(null),
      full: manual("full"),
      stray: { isError: true, code: "INVALID_INPUT" },
      requested: [
        "/api/openapi/json?command=sessions.dispatch",
        "/api/openapi/json?command=sessions.dispatch&detail=full",
      ],
    });
  });

  it("invokes a command whose failure refers to a components section it can't read", async () => {
    const invoked: string[] = [];
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/openapi/json")
          return Response.json({
            ...catalog({
              operationId: "projects.list",
              summary: "List the Organization's Projects",
              "x-devboxes": { effect: "read", roles: [], authority: "Member" },
              responses: { 400: { $ref: "#/components/responses/CommandError" } },
            }),
            components: { responses: "Stated elsewhere." },
          });
        invoked.push(pathname);
        return Response.json({ projects: [] });
      },
    });
    await using client = await mcpClient({
      DEVBOXES_API_URL: api.url.origin,
      DEVBOXES_TOKEN: "scoped",
    });
    const answered = await client.callTool({
      name: "devboxes_invoke",
      arguments: { command: "projects.list", input: {} },
    });

    expect({ error: answered.isError, invoked }).toEqual({
      error: undefined,
      invoked: ["/api/commands/projects/list"],
    });
  });

  it("lists a command whose contract it can't read as unreadable, with the install link", async () => {
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json(
          catalog(
            {
              operationId: "sessions.list",
              summary: "List the Organization's Sessions",
              "x-devboxes": { effect: "read", roles: [], authority: "Organization member" },
            },
            { operationId: "sessions.erase", "x-devboxes": {} },
          ),
        ),
    });
    await using client = await mcpClient({
      DEVBOXES_API_URL: api.url.origin,
      DEVBOXES_TOKEN: "scoped",
    });
    const listed = await client.callTool({ name: "devboxes_describe", arguments: {} });

    expect(listed.structuredContent).toEqual({
      commands: [
        {
          operationId: "sessions.list",
          effect: "read",
          summary: "List the Organization's Sessions",
        },
      ],
      unreadable: [
        {
          operationId: "sessions.erase",
          notice: expect.stringMatching(
            /^This devboxes CLI can't read this command's contract \(.+\)\. Install the current CLI from https:\/\/devboxes\.ai\/install\.$/,
          ),
        },
      ],
    });
  });

  it("lists its tools, refuses invalid arguments with every problem, and rejects an unknown tool", async () => {
    await using client = await mcpClient({
      DEVBOXES_API_URL: "http://127.0.0.1:9",
      DEVBOXES_TOKEN: "scoped",
    });
    expect((await client.listTools()).tools).toEqual([
      {
        name: "devboxes_describe",
        description: expect.any(String),
        inputSchema: {
          type: "object",
          properties: {
            command: { type: "string", minLength: 1 },
            detail: { type: "string", const: "full" },
          },
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      {
        name: "devboxes_invoke",
        description: expect.any(String),
        inputSchema: {
          type: "object",
          required: ["command", "input"],
          properties: { command: { type: "string", minLength: 1 }, input: {} },
        },
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      },
    ]);
    expect(
      await client.callTool({ name: "devboxes_invoke", arguments: { command: "" } }),
    ).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: "INVALID_INPUT",
          message:
            "The devboxes_invoke input is invalid: / must have required properties input; /command must not have fewer than 1 characters.",
        },
      },
    });
    await expect(
      client.callTool({ name: "devboxes_unknown", arguments: {} }),
    ).rejects.toMatchObject({
      code: -32602,
    });
  });
});

describe("devboxes failure report", () => {
  it("names the cause of a failed connection, and the address it couldn't reach", async () => {
    const result = await runCli(["--json", "commands"], {
      DEVBOXES_API_URL: unusedOrigin,
      DEVBOXES_TOKEN: "scoped",
    });

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: {
        code: "COMMAND_FAILED",
        message: expect.stringMatching(
          new RegExp(`^ECONNREFUSED: (?!ECONNREFUSED).+ \\(${unusedOrigin}\\)$`),
        ),
      },
    });
  });
});

describe("devboxes signup and login", () => {
  const github = { method: "github", flag: "--github" };
  const google = { method: "google", flag: "--google" };
  const emailCode = { method: "email", flag: "--email <email>" };
  const password = { method: "password", flag: "--email <email> --password-stdin" };
  it.each([
    ["signup", [github, google, password]],
    ["login", [github, google, emailCode, password]],
  ] as const)(
    "%s lists every sign-in method instead of prompting without a terminal",
    async (action, methods) => {
      const result = await runCli([
        "--json",
        "--config",
        join(fixtureDirectory, `${action}.json`),
        "--api",
        "https://api.example.com",
        action,
      ]);

      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stderr)).toMatchObject({
        error: {
          code: "SIGN_IN_METHOD_REQUIRED",
          details: { methods },
        },
      });
    },
  );

  it("starts a browser sign-in at the embedded API origin when no origin is selected", async () => {
    const requests: string[] = [];
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        requests.push(new URL(request.url).pathname);
        return Response.json(
          { error: "invalid_client", error_description: "Invalid client ID" },
          { status: 400 },
        );
      },
    });
    try {
      const result = await runCli(
        ["--json", "--config", join(fixtureDirectory, "default-origin.json"), "login", "--github"],
        { DEVBOXES_API_URL: undefined },
        api.url.origin,
      );

      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stderr)).toMatchObject({
        error: { code: "invalid_client" },
      });
      expect(requests).toEqual(["/api/auth/device/code"]);
    } finally {
      await api.stop(true);
    }
  });
  it("starts a browser sign-in at DEVBOXES_API_URL, and at --api ahead of it", async () => {
    const requests: string[] = [];
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        requests.push(new URL(request.url).pathname);
        return Response.json(
          { error: "invalid_client", error_description: "Invalid client ID" },
          { status: 400 },
        );
      },
    });
    try {
      const login = ["--json", "login", "--github"];
      const fromEnvironment = await runCli(
        ["--config", join(fixtureDirectory, "environment-origin.json"), ...login],
        { DEVBOXES_API_URL: api.url.origin, DEVBOXES_TOKEN: undefined },
      );
      const fromFlag = await runCli(
        ["--config", join(fixtureDirectory, "flag-origin.json"), "--api", api.url.origin, ...login],
        { DEVBOXES_API_URL: unusedOrigin, DEVBOXES_TOKEN: undefined },
      );

      for (const result of [fromEnvironment, fromFlag]) {
        expect(result.exitCode).toBe(1);
        expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "invalid_client" } });
      }
      expect(requests).toEqual(["/api/auth/device/code", "/api/auth/device/code"]);
    } finally {
      await api.stop(true);
    }
  });
  it("warns after a sign-in that the earlier one on the computer stays signed in when the server won't end it, and how the person ends it", async () => {
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/auth/sign-out") return new Response(null, { status: 500 });
        if (pathname === "/api/auth/device/code")
          return Response.json({
            device_code: "device-code",
            user_code: "ABCDEFGH",
            verification_uri_complete: new URL("/device?user_code=ABCDEFGH", request.url).href,
            expires_in: 60,
            interval: 0,
          });
        if (pathname === "/api/auth/device/token")
          return Response.json({ access_token: "new-session", token_type: "Bearer" });
        return Response.json({
          session: {},
          user: { id: "user", email: "device@example.com", name: "Device", emailVerified: true },
        });
      },
    });
    const config = join(fixtureDirectory, "earlier-sign-in.json");
    await Bun.write(
      config,
      JSON.stringify({ apiBaseUrl: `${api.url.origin}/api`, sessionToken: "earlier-session.sig" }),
    );
    try {
      const result = await runCli([
        "--json",
        "--config",
        config,
        "--api",
        api.url.origin,
        "login",
        "--github",
      ]);

      expect({ exitCode: result.exitCode, warning: JSON.parse(result.stdout).warning }).toEqual({
        exitCode: 0,
        warning:
          "devboxes couldn't end the earlier sign-in on this computer. The server answered with HTTP 500. Find its id with account.devices, then end it with account.sign-out-device.",
      });
    } finally {
      await api.stop(true);
    }
  });
  it("tells the person who couldn't sign out that they're still signed in, and to run logout again", async () => {
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 503 }),
    });
    const config = join(fixtureDirectory, "sign-out-refused.json");
    await Bun.write(
      config,
      JSON.stringify({ apiBaseUrl: `${api.url.origin}/api`, sessionToken: "kept-session.sig" }),
    );
    try {
      const result = await runCli([
        "--json",
        "--config",
        config,
        "--api",
        api.url.origin,
        "logout",
      ]);

      expect({ exitCode: result.exitCode, error: JSON.parse(result.stderr).error }).toMatchObject({
        exitCode: 1,
        error: {
          code: "SIGN_OUT_FAILED",
          message:
            "devboxes couldn't sign you out. You're still signed in on this computer. Run devboxes logout again.",
        },
      });
    } finally {
      await api.stop(true);
    }
  });
  it("keeps waiting for browser approval through a temporary server error", async () => {
    const tokenResponses = [
      Response.json(
        { error: "authorization_pending", error_description: "Authorization pending" },
        { status: 400 },
      ),
      new Response("Bad Gateway", { status: 502 }),
      Response.json({ access_token: "device-session", token_type: "Bearer" }),
    ];
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/auth/device/code")
          return Response.json({
            device_code: "device-code",
            user_code: "ABCDEFGH",
            verification_uri_complete: new URL("/device?user_code=ABCDEFGH", request.url).href,
            expires_in: 60,
            interval: 0,
          });
        if (pathname === "/api/auth/device/token")
          return tokenResponses.shift() ?? new Response(null, { status: 500 });
        return Response.json({
          session: {},
          user: { id: "user", email: "device@example.com", name: "Device", emailVerified: true },
        });
      },
    });
    try {
      const result = await runCli([
        "--json",
        "--config",
        join(fixtureDirectory, "device-retry.json"),
        "--api",
        api.url.origin,
        "login",
        "--github",
      ]);

      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        signedIn: true,
        user: { email: "device@example.com" },
      });
      expect(tokenResponses).toEqual([]);
    } finally {
      await api.stop(true);
    }
  });
  it("asks to check the code, in the page's two halves, and approve the sign-in", async () => {
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/auth/device/code")
          return Response.json({
            device_code: "device-code",
            user_code: "ABCDEFGH",
            verification_uri_complete: new URL("/device?user_code=ABCDEFGH", request.url).href,
            expires_in: 60,
            interval: 0,
          });
        if (pathname === "/api/auth/device/token")
          return Response.json({ access_token: "device-session", token_type: "Bearer" });
        return Response.json({
          session: {},
          user: { id: "user", email: "device@example.com", name: "Device", emailVerified: true },
        });
      },
    });
    try {
      const result = await runCli([
        "--config",
        join(fixtureDirectory, "device-text.json"),
        "--api",
        api.url.origin,
        "login",
        "--github",
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain(
        `Open ${api.url.origin}/device?user_code=ABCDEFGH&provider=github, check that it shows code ABCD-EFGH, and approve the sign-in.`,
      );
    } finally {
      await api.stop(true);
    }
  });
  it.each([
    ["login", ""],
    ["signup", "&sign_up=true"],
  ] as const)(
    "runs %s --google through the browser approval page that starts Google",
    async (action, signUp) => {
      const api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          const { pathname } = new URL(request.url);
          if (pathname === "/api/auth/device/code")
            return Response.json({
              device_code: "device-code",
              user_code: "ABCDEFGH",
              verification_uri_complete: new URL("/device?user_code=ABCDEFGH", request.url).href,
              expires_in: 60,
              interval: 0,
            });
          if (pathname === "/api/auth/device/token")
            return Response.json({ access_token: "device-session", token_type: "Bearer" });
          return Response.json({
            session: {},
            user: { id: "user", email: "google@example.com", name: "Google", emailVerified: true },
          });
        },
      });
      try {
        const result = await runCli([
          "--json",
          "--config",
          join(fixtureDirectory, `device-google-${action}.json`),
          "--api",
          api.url.origin,
          action,
          "--google",
        ]);

        expect(result.exitCode).toBe(0);
        expect(JSON.parse(result.stderr.trim().split("\n")[0] ?? "")).toEqual({
          verification: {
            url: `${api.url.origin}/device?user_code=ABCDEFGH&provider=google${signUp}`,
            userCode: "ABCDEFGH",
            expiresIn: 60,
          },
        });
        expect(JSON.parse(result.stdout)).toMatchObject({
          signedIn: true,
          user: { email: "google@example.com" },
        });
      } finally {
        await api.stop(true);
      }
    },
  );
  it("stops waiting for browser approval with the error of an unreadable token response", async () => {
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        if (new URL(request.url).pathname === "/api/auth/device/code")
          return Response.json({
            device_code: "device-code",
            user_code: "ABCDEFGH",
            verification_uri_complete: new URL("/device?user_code=ABCDEFGH", request.url).href,
            expires_in: 60,
            interval: 0,
          });
        return new Response("{ not json", { headers: { "content-type": "application/json" } });
      },
    });
    try {
      const result = await runCli([
        "--json",
        "--config",
        join(fixtureDirectory, "device-unreadable.json"),
        "--api",
        api.url.origin,
        "login",
        "--github",
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).not.toContain("expired_token");
    } finally {
      await api.stop(true);
    }
  });
  it("exits after an interactive browser sign-in while the browser opener still runs", async () => {
    const openerDirectory = join(fixtureDirectory, "opener");
    const openerStarted = join(fixtureDirectory, "opener.started");
    const openerEnded = join(fixtureDirectory, "opener.ended");
    await mkdir(openerDirectory, { recursive: true });
    for (const name of ["open", "xdg-open"]) {
      await writeFile(
        join(openerDirectory, name),
        `#!/bin/sh\ntouch ${openerStarted}\nsleep 30\ntouch ${openerEnded}\n`,
        {
          mode: 0o755,
        },
      );
    }
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/auth/device/code")
          return Response.json({
            device_code: "device-code",
            user_code: "ABCDEFGH",
            verification_uri_complete: new URL("/device?user_code=ABCDEFGH", request.url).href,
            expires_in: 60,
            interval: 0,
          });
        if (pathname === "/api/auth/device/token") {
          while (!(await Bun.file(openerStarted).exists())) await Bun.sleep(50);
          return Response.json({ access_token: "device-session", token_type: "Bearer" });
        }
        return Response.json({
          session: {},
          user: { id: "user", email: "device@example.com", name: "Device", emailVerified: true },
        });
      },
    });
    const login = Bun.spawn(
      [
        process.execPath,
        cliEntrypoint,
        "--config",
        join(fixtureDirectory, "opener.json"),
        "--api",
        api.url.origin,
        "login",
        "--github",
      ],
      {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, PATH: `${openerDirectory}:${process.env.PATH}` },
        terminal: {},
      },
    );
    try {
      expect(await login.exited).toBe(0);
      expect(await Bun.file(openerEnded).exists()).toBe(false);
    } finally {
      await api.stop(true);
    }
  });
});

describe("devboxes after a refusal for an old sign-in", () => {
  const requests: string[] = [];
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
                elevated: "credential",
                roles: ["owner", "admin"],
                authority: "Organization owner or admin",
                delegable: false,
              },
            },
            {
              operationId: "organizations.update",
              summary: "Change the Organization's settings",
              "x-devboxes": {
                effect: "write",
                elevated: "access",
                roles: ["owner", "admin"],
                authority: "Organization owner or admin",
              },
              requestBody: {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        organizationId: { type: "string" },
                        name: { type: "string" },
                      },
                      required: ["organizationId", "name"],
                    },
                  },
                },
              },
            },
          ),
        );
      const authorization = request.headers.get("authorization");
      requests.push(`${pathname} ${authorization}`);
      if (pathname === "/api/auth/email-otp/send-verification-otp")
        return Response.json({ success: true });
      if (pathname === "/api/commands/account/inspect") {
        const id = authorization === "Bearer other-session" ? "other" : "owner";
        return Response.json({ account: { id, name: id, email: `${id}@example.com` } });
      }
      if (pathname === "/api/auth/sign-in/email-otp") {
        const { email } = (await request.json()) as { email: string };
        const id = email === "other@example.com" ? "other" : "owner";
        const token = id === "other" ? "other-session" : "fresh-session";
        return Response.json(
          { token, user: { id, email, name: id, emailVerified: true } },
          { headers: { "set-auth-token": token } },
        );
      }
      if (pathname === "/api/commands/organizations/list")
        return Response.json({
          organizations: [{ id: "organization", name: "Workshop", role: "owner" }],
        });
      if (authorization === "Bearer fresh-session" && pathname === "/api/commands/runners/add")
        return Response.json(
          {
            runner: { id: "runner-1", name: "build-server" },
            token: "devboxes_runner_added",
            projects: [],
          },
          { status: 201 },
        );
      return authorization === "Bearer fresh-session"
        ? Response.json({ id: "organization" })
        : Response.json(
            {
              error: {
                code: "SESSION_NOT_FRESH",
                message:
                  "This change needs a sign-in from the last 5 minutes. Sign in again, then repeat it.",
              },
            },
            { status: 403 },
          );
    },
  });
  afterAll(() => api.stop(true));
  const rename = join(fixtureDirectory, "rename.json");
  const staleAccount = async (name: string) => {
    const config = join(fixtureDirectory, name);
    await writeFile(
      config,
      JSON.stringify({ apiBaseUrl: `${api.url.origin}/api`, sessionToken: "stale-session" }),
    );
    await chmod(config, 0o600);
    await writeFile(rename, JSON.stringify({ organizationId: "organization", name: "Renamed" }));
    return config;
  };

  it("signs the person in again in a terminal and sends the change once more", async () => {
    requests.length = 0;
    const config = await staleAccount("stale-terminal.json");
    const cli = await inTerminal(
      ["--config", config, "invoke", "organizations.update", "--input", `@${rename}`],
      {},
    );

    expect(await cli.shows("This change needs a recent sign-in.")).toBe(true);
    await cli.answer("Sign in with", "\x1b[B\x1b[B\r");
    await cli.answer("Email", "owner@example.com\r");
    await cli.answer("Code sent to owner@example.com", "123456\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(cli.screen()).toContain('"id": "organization"');
    expect(requests.filter((sent) => sent.startsWith("/api/commands/"))).toEqual([
      "/api/commands/organizations/update Bearer stale-session",
      "/api/commands/account/inspect Bearer stale-session",
      "/api/commands/account/inspect Bearer fresh-session",
      "/api/commands/organizations/update Bearer fresh-session",
    ]);
  });

  it("signs the person in again in a terminal that adds this computer as a Runner, and then adds it", async () => {
    requests.length = 0;
    const config = await staleAccount("stale-runner.json");
    const home = await mkdtemp(join(fixtureDirectory, "stale-runner-"));
    const cli = await inTerminal(
      ["--config", config, "runner", "add", "--organization", "organization"],
      { XDG_CONFIG_HOME: home },
    );

    await cli.answer("Sign in with", "\x1b[B\x1b[B\r");
    await cli.answer("Email", "owner@example.com\r");
    await cli.answer("Code sent to owner@example.com", "123456\r");
    await cli.answer("Start this Runner now?", "\x1b[C\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(0);
    expect(requests.filter((sent) => sent.includes("runners/add"))).toEqual([
      "/api/commands/runners/add Bearer stale-session",
      "/api/commands/runners/add Bearer fresh-session",
    ]);
    expect((await Bun.file(join(home, "devboxes", "runner", "token")).text()).trim()).toBe(
      "devboxes_runner_added",
    );
  });

  it("doesn't send the change again when the person signs in as another account", async () => {
    requests.length = 0;
    const config = await staleAccount("stale-switch.json");
    const cli = await inTerminal(
      ["--config", config, "invoke", "organizations.update", "--input", `@${rename}`],
      {},
    );

    await cli.answer("Sign in with", "\x1b[B\x1b[B\r");
    await cli.answer("Email", "other@example.com\r");
    await cli.answer("Code sent to other@example.com", "123456\r");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain("ACCOUNT_CHANGED");
    expect(requests.filter((sent) => sent.includes("organizations/update"))).toEqual([
      "/api/commands/organizations/update Bearer stale-session",
    ]);
  });

  it("ends a cancelled sign-in like any cancelled prompt, without sending the change again", async () => {
    requests.length = 0;
    const config = await staleAccount("stale-cancel.json");
    const cli = await inTerminal(
      ["--config", config, "invoke", "organizations.update", "--input", `@${rename}`],
      {},
    );

    await cli.answer("Sign in with", "\x03");
    const exitCode = await cli.exited;

    expect(exitCode).toBe(1);
    expect(cli.screen()).toContain("Command cancelled.");
    expect(requests.filter((sent) => sent.includes("organizations/update"))).toEqual([
      "/api/commands/organizations/update Bearer stale-session",
    ]);
  });

  it("answers the refusal as it came without a terminal", async () => {
    requests.length = 0;
    const config = await staleAccount("stale-json.json");
    const result = await runCli([
      "--json",
      "--config",
      config,
      "invoke",
      "organizations.update",
      "--input",
      `@${rename}`,
    ]);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "SESSION_NOT_FRESH" } });
    expect(requests).toEqual(["/api/commands/organizations/update Bearer stale-session"]);
  });

  it("serves an MCP call with the session a later devboxes login saved", async () => {
    requests.length = 0;
    const config = await staleAccount("stale-mcp.json");
    await using client = await mcpClient({}, ["--config", config]);
    const update = () =>
      client.callTool({
        name: "devboxes_invoke",
        arguments: {
          command: "organizations.update",
          input: { organizationId: "organization", name: "Renamed" },
        },
      });
    const refused = await update();
    await writeFile(
      config,
      JSON.stringify({ apiBaseUrl: `${api.url.origin}/api`, sessionToken: "fresh-session" }),
    );
    const renamed = await update();

    expect(refused.structuredContent).toMatchObject({ error: { code: "SESSION_NOT_FRESH" } });
    expect(renamed.isError).toBeUndefined();
    expect(requests).toEqual([
      "/api/commands/organizations/update Bearer stale-session",
      "/api/commands/organizations/update Bearer fresh-session",
    ]);
  });
});

describe("CLI API origin", () => {
  it("allows HTTPS and local HTTP without accepting credential or URL escapes", () => {
    expect(apiOrigin("https://api.example.com/api")).toBe("https://api.example.com");
    for (const host of ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"]) {
      expect(apiOrigin(`http://${host}:3000/api`)).toBe(`http://${host}:3000`);
    }
    expect(() => apiOrigin("http://host.docker.internal:3000", "account")).toThrow();
    for (const api of [
      "not a url",
      "file:///srv/devboxes/api",
      "http://devboxes.internal/api",
      "https://user:secret@api.example.com/api",
      "https://api.example.com/api?tenant=1",
      "https://api.example.com/api#fragment",
      "https://api.example.com/other",
    ]) {
      expect(() => apiOrigin(api)).toThrow();
    }
  });
});
