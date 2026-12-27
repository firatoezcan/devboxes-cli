import { afterAll, describe, expect, it } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { JsonValue } from "@devboxes/protocol/json";
import Type from "typebox";
import Value from "typebox/value";

import { commandObjectInputSchema } from "./commands";
import { catalog, everyRole, fixtureDirectory, inTerminal, runCli } from "./test/run-cli";

const malformedInput = join(fixtureDirectory, "malformed.json");
await writeFile(malformedInput, "{ not json");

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
