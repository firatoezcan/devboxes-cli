import { afterAll, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const installer = join(import.meta.dir, "../install");
const version = "9.8.7";
const root = await mkdtemp(join(tmpdir(), "devboxes-install-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const release = join(root, "release");
const tools = join(root, "tools");
await mkdir(release);
await mkdir(tools);
const binary = `#!/bin/sh\necho ${version}\n`;
const checksum = createHash("sha256").update(binary).digest("hex");
await writeFile(join(release, "binary"), binary);
await writeFile(
  join(release, "SHA256SUMS"),
  ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]
    .map((target) => `${checksum}  devboxes-${version}-${target}\n`)
    .join(""),
);
await writeFile(
  join(tools, "curl"),
  `#!/bin/sh
for argument; do
  case "$argument" in
    */SHA256SUMS) source="${release}/SHA256SUMS" ;;
    https://*) source="${release}/binary" ;;
  esac
  destination="$argument"
done
cp "$source" "$destination"
`,
);
await chmod(join(tools, "curl"), 0o755);

const systemPath = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const newHome = () => mkdtemp(join(root, "home-"));

const install = async (home: string, env: Record<string, string | undefined>) => {
  const run = Bun.spawn(["sh", installer, version], {
    env: { HOME: home, PATH: `${tools}:${systemPath}`, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, errors, exitCode] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  return { output, errors, exitCode };
};

const bashStartupFile = process.platform === "darwin" ? ".bash_profile" : ".bashrc";
const exportLine = 'export PATH="$HOME/.local/bin:$PATH"';

it.each([
  ["zsh", ".zshrc", exportLine],
  ["bash", bashStartupFile, exportLine],
  ["fish", ".config/fish/config.fish", 'set --export PATH "$HOME/.local/bin" $PATH'],
])(
  "puts the CLI's folder on PATH once in %s's startup file, however often it runs, and keeps what the file held",
  async (shell, startupFile, line) => {
    const home = await newHome();
    const file = join(home, startupFile);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "alias ll='ls -l'");

    const runs = [
      await install(home, { SHELL: `/bin/${shell}` }),
      await install(home, { SHELL: `/bin/${shell}` }),
    ];

    expect(runs.map(({ exitCode, errors }) => ({ exitCode, errors }))).toEqual([
      { exitCode: 0, errors: "" },
      { exitCode: 0, errors: "" },
    ]);
    expect(await readFile(file, "utf8")).toBe(`alias ll='ls -l'\n# devboxes\n${line}\n`);
  },
);

it("creates the startup file of a home that has none, and bash finds devboxes through it", async () => {
  const home = await newHome();
  await install(home, { SHELL: "/bin/bash" });

  const bash = Bun.spawn(
    [
      "bash",
      "--noprofile",
      "--rcfile",
      join(home, bashStartupFile),
      "-ic",
      'devboxes --version > "$HOME/version"',
    ],
    { env: { HOME: home, PATH: systemPath }, stdout: "ignore", stderr: "ignore" },
  );
  expect(await bash.exited).toBe(0);
  expect(await readFile(join(home, "version"), "utf8")).toBe(`${version}\n`);
});

it.each([
  ["a startup file it can't write", "/bin/zsh"],
  ["a shell it doesn't know", "/bin/tcsh"],
  ["no shell named", ""],
])("with %s, installs and prints the line to add", async (_, shell) => {
  const home = await newHome();
  if (shell === "/bin/zsh") await mkdir(join(home, ".zshrc"));

  const { output, errors, exitCode } = await install(home, { SHELL: shell });

  expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: "" });
  expect(output).toContain(`Add ${home}/.local/bin to PATH in `);
  expect(output.split("\n")).toContain(`  ${exportLine}`);
});

it("leaves the startup file alone when the folder is already on PATH", async () => {
  const home = await newHome();
  const { exitCode } = await install(home, {
    SHELL: "/bin/zsh",
    PATH: `${tools}:${home}/.local/bin:${systemPath}`,
  });

  expect(exitCode).toBe(0);
  expect(await Bun.file(join(home, ".zshrc")).exists()).toBe(false);
});

it("installs into a named folder without a home, and prints the line to add", async () => {
  const folder = join(await newHome(), "tools");
  const { output, errors, exitCode } = await install("", {
    HOME: undefined,
    SHELL: "/bin/bash",
    DEVBOXES_INSTALL_DIR: folder,
  });

  expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: "" });
  expect(output.split("\n")).toContain(`  export PATH="${folder}:$PATH"`);
});

it("writes $HOME in place of a home whose name holds what a shell would read", async () => {
  const home = join(await newHome(), 'a $b `c` "d"');
  await mkdir(home);
  await install(home, { SHELL: "/bin/bash" });

  const written = await readFile(join(home, bashStartupFile), "utf8");
  expect(written).toBe(`\n# devboxes\n${exportLine}\n`);
});

it.each([
  [[], ".bash_profile"],
  [[".profile"], ".profile"],
  [[".profile", ".bash_login"], ".bash_login"],
  [[".profile", ".bash_login", ".bash_profile"], ".bash_profile"],
])(
  "on a Mac that has %j, writes the line to the file its bash reads",
  async (held, startupFile) => {
    const mac = await newHome();
    await writeFile(join(mac, "uname"), '#!/bin/sh\n[ "$1" = -s ] && echo Darwin || echo arm64\n');
    await chmod(join(mac, "uname"), 0o755);
    const home = await newHome();
    await Promise.all(held.map((name) => writeFile(join(home, name), "")));

    await install(home, { SHELL: "/bin/bash", PATH: `${mac}:${tools}:${systemPath}` });

    const files = [".profile", ".bash_login", ".bash_profile"];
    const written = await Promise.all(
      files.map(async (name) => {
        const file = Bun.file(join(home, name));
        return (await file.exists()) && (await file.text()).includes(exportLine) ? [name] : [];
      }),
    );
    expect(written.flat()).toEqual([startupFile]);
  },
);
