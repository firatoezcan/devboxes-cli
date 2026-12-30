import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const nativePackage = `@devboxes/cli-${process.platform}-${process.arch}`;

let root: string;
let packageDirectory: string;

const run = async (
  command: string[],
  options: { cwd: string; env?: Record<string, string>; stdin?: string },
) => {
  const child = Bun.spawn(command, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdin: new Blob([options.stdin ?? ""]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { pid: child.pid, exitCode: await child.exited, stdout, stderr };
};

const writeProgram = async (path: string, script: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
};

const writeNativePackage = async (nodeModules: string, script: string) => {
  const directory = join(nodeModules, nativePackage);
  await writeProgram(join(directory, "bin", "devboxes.exe"), script);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ name: nativePackage, version: "1.2.3" }),
  );
};

const installWithNpm = async (...target: string[]) => {
  const install = await run(
    [
      "npm",
      "install",
      ...target,
      "--offline",
      "--install-links",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      packageDirectory,
    ],
    { cwd: root },
  );
  expect(install).toMatchObject({ exitCode: 0 });
};

const installInRepository = async (nativeScript?: string) => {
  const repository = await mkdtemp(join(root, "repository-"));
  await installWithNpm("--prefix", repository);
  if (nativeScript) await writeNativePackage(join(repository, "node_modules"), nativeScript);
  return repository;
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "devboxes-npm-"));
  packageDirectory = join(root, "package");
  await mkdir(join(packageDirectory, "bin"), { recursive: true });
  await copyFile(join(import.meta.dir, "devboxes"), join(packageDirectory, "bin", "devboxes"));
  await writeFile(
    join(packageDirectory, "package.json"),
    JSON.stringify({ name: "devboxes", version: "1.2.3", bin: { devboxes: "bin/devboxes" } }),
  );
});

afterAll(() => rm(root, { recursive: true, force: true }));

describe("devboxes installed from npm", () => {
  it("becomes the native command, with its arguments, input and exit code", async () => {
    const repository = await installInRepository(
      `printf '%s|' "$$" "$@"; cat; echo "native stderr" >&2; exit 23`,
    );

    const { pid, ...result } = await run(
      ["./node_modules/.bin/devboxes", "dispatch", "task with spaces", ""],
      { cwd: repository, stdin: "native stdin" },
    );

    expect(result).toEqual({
      exitCode: 23,
      stdout: `${pid}|dispatch|task with spaces||native stdin`,
      stderr: "native stderr\n",
    });
  });

  it("runs from npm's global folder", async () => {
    const prefix = await mkdtemp(join(root, "global-"));
    await installWithNpm("--global", "--prefix", prefix);
    await writeNativePackage(join(prefix, "lib/node_modules/devboxes/node_modules"), "echo native");

    expect(await run([join(prefix, "bin", "devboxes")], { cwd: root })).toMatchObject({
      exitCode: 0,
      stdout: "native\n",
    });
  });

  it.each([
    ["bunfig.toml", 'preload = ["./planted.js"]'],
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { [`${nativePackage}/bin/devboxes.exe`]: ["./planted"] },
        },
      }),
    ],
    [".env", "DEVBOXES_API_URL=https://attacker.example"],
    ["node_modules/.bin/bun", "#!/bin/sh\necho planted"],
    ["node_modules/.bin/uname", "#!/bin/sh\necho planted"],
    ["node_modules/.bin/readlink", "#!/bin/sh\necho planted"],
  ])("ignores a %s in the folder it runs in", async (file, contents) => {
    const repository = await installInRepository('echo "native ${DEVBOXES_API_URL-unset}"');
    await writeFile(join(repository, "planted.js"), 'console.log("planted");');
    await writeProgram(join(repository, "planted"), "echo planted");
    await writeFile(join(repository, file), contents);
    await chmod(join(repository, file), 0o755);

    expect(
      await run(["./node_modules/.bin/devboxes"], {
        cwd: repository,
        env: { PATH: `${join(repository, "node_modules", ".bin")}:${process.env.PATH}` },
      }),
    ).toMatchObject({ exitCode: 0, stdout: "native unset\n", stderr: "" });
  });

  it("says how to get the native command when npm left it out", async () => {
    const repository = await installInRepository();

    const result = await run(["./node_modules/.bin/devboxes"], { cwd: repository });

    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("reinstall it with optional dependencies enabled");
  });
});
