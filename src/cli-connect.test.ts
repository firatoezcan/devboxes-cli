import { afterAll, describe, expect, it } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { catalog, fixtureDirectory, inTerminal, runCli } from "./test/run-cli";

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
