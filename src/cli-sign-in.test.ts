import { afterAll, describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  catalog,
  cliEntrypoint,
  fixtureDirectory,
  inTerminal,
  mcpClient,
  runCli,
  unusedOrigin,
} from "./test/run-cli";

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
