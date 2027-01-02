import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { bundledLicenses } from "./bundled";

const licenses = "/third-party.LICENSE";

export const buildProgram = async (
  build: Bun.BuildConfig & { compile: { outfile: string; target: Bun.Build.CompileTarget } },
) => {
  const output = dirname(build.compile.outfile);
  await mkdir(output, { recursive: true });
  process.chdir(output);
  const { entrypoints, conditions, external } = build;
  const { metafile } = await Bun.build({
    entrypoints,
    conditions,
    external,
    target: "bun",
    metafile: true,
  });
  const tag = `bun-v${Bun.version}`;
  const kept = join(homedir(), ".cache/devboxes", `bun-${Bun.version}-LICENSE.md`);
  if (!existsSync(kept)) {
    const page = `https://raw.githubusercontent.com/oven-sh/bun/${tag}/LICENSE.md`;
    const response = await fetch(page);
    if (!response.ok) throw new Error(`${page} answered ${response.status}.`);
    const arriving = `${kept}.${process.pid}`;
    await Bun.write(arriving, await response.text());
    await rename(arriving, kept);
  }
  const text = `${bundledLicenses(Object.keys(metafile!.inputs))}\n## Bun - ${Bun.version}\n\nThis is Bun's own page on its licenses, unchanged: https://github.com/oven-sh/bun/blob/${tag}/LICENSE.md. It names the works inside Bun and their licenses. It doesn't hold their texts.\n\n${await Bun.file(kept).text()}`;
  await Bun.build({
    ...build,
    entrypoints: [...entrypoints, licenses],
    files: { [licenses]: text },
    naming: "[name].[ext]",
  });
};
