import { afterAll } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const cliEntrypoint = join(import.meta.dir, "../cli.ts");

export const runCli = async (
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
    cwd: join(import.meta.dir, "../.."),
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

export const fixtureDirectory = await mkdtemp(join(tmpdir(), "devboxes-cli-"));
afterAll(() => rm(fixtureDirectory, { recursive: true, force: true }));
export const unusedOrigin = "http://127.0.0.1:9";
export const everyRole = ["owner", "admin", "member"];

export const catalog = <Operation extends { operationId: string }>(...operations: Operation[]) => ({
  openapi: "3.0.3",
  paths: Object.fromEntries(
    operations.map((operation) => [
      `/api/commands/${operation.operationId.replace(".", "/")}`,
      { post: { summary: "Run the command", responses: {}, ...operation } },
    ]),
  ),
});

export const mcpClient = async (env: Record<string, string>, args: string[] = []) => {
  const client = new Client({ name: "devboxes-cli-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cliEntrypoint, ...args, "mcp"],
      cwd: join(import.meta.dir, "../.."),
      env: { PATH: process.env.PATH ?? "", ...env },
    }),
  );
  return Object.assign(client, { [Symbol.asyncDispose]: () => client.close() });
};

export const inTerminal = async (args: string[], env: Record<string, string>) => {
  const bin = await mkdtemp(join(fixtureDirectory, "bin-"));
  const opened = join(bin, "opened");
  for (const launcher of ["open", "xdg-open"]) {
    await writeFile(join(bin, launcher), `#!/bin/sh\necho "$@" >> ${opened}\n`);
    await chmod(join(bin, launcher), 0o755);
  }
  let screen = "";
  let answered: number | null = null;
  const child = Bun.spawn([process.execPath, cliEntrypoint, ...args], {
    cwd: join(import.meta.dir, "../.."),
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
