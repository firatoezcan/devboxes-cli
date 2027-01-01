import { afterAll, describe, expect, it } from "bun:test";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { JsonValue } from "@devboxes/protocol/json";

import { apiOrigin } from "./commands";
import {
  catalog,
  cliEntrypoint,
  everyRole,
  fixtureDirectory,
  mcpClient,
  runCli,
  unusedOrigin,
} from "./test/run-cli";

const sharedTokenFile = join(fixtureDirectory, "shared-token");
const emptyTokenFile = join(fixtureDirectory, "empty-token");
await writeFile(sharedTokenFile, "devboxes_runner_fixture\n");
await chmod(sharedTokenFile, 0o644);
await writeFile(emptyTokenFile, "\n");
await chmod(emptyTokenFile, 0o600);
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
const listen = ["--json", "--api", "https://api.example.com", "runner", "listen"];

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

  it("hands over a mail's attachment as a file, beside an answer that names it without its content", async () => {
    const content = Buffer.from("%PDF-1.4").toString("base64");
    using api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/api/openapi/json"
          ? Response.json(
              catalog({
                operationId: "mail.read",
                summary: "Read a person's mail",
                "x-devboxes": {
                  effect: "read",
                  roles: everyRole,
                  authority: "Organization member",
                },
              }),
            )
          : Response.json({
              attachment: { name: "bill 1.pdf", mimeType: "application/pdf", size: 8, content },
            }),
    });
    await using client = await mcpClient({
      DEVBOXES_API_URL: api.url.origin,
      DEVBOXES_TOKEN: "scoped",
    });

    const read = await client.callTool({
      name: "devboxes_invoke",
      arguments: { command: "mail.read", input: {} },
    });

    expect(read.content).toEqual([
      { type: "text", text: expect.stringContaining("bill 1.pdf") },
      {
        type: "resource",
        resource: {
          uri: "attachment:///bill%201.pdf",
          mimeType: "application/pdf",
          blob: content,
        },
      },
    ]);
    expect(JSON.stringify(read.structuredContent)).not.toContain(content);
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
