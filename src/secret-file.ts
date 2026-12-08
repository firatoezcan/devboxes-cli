import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import Type from "typebox";
import Value from "typebox/value";

const staleTmpMs = 60 * 60 * 1000;

const missingFile = Type.Object({ code: Type.Literal("ENOENT") });

const removeLeftover = (path: string) =>
  rm(path, { force: true }).catch((error: Error) =>
    console.error(`Removing the leftover secret file ${path} failed`, error),
  );

export const writeSecretFile = async (input: {
  path: string;
  contents: string;
  tmpPrefix: string;
}) => {
  const dir = dirname(input.path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(dir)) {
    if (!entry.startsWith(input.tmpPrefix) || !entry.endsWith(".tmp")) continue;
    const leftoverPath = join(dir, entry);
    const leftover = await stat(leftoverPath).catch((error: Error) => {
      if (Value.Check(missingFile, error)) return null;
      throw error;
    });
    if (leftover && Date.now() - leftover.mtimeMs > staleTmpMs) await removeLeftover(leftoverPath);
  }
  const tmpPath = join(dir, `${input.tmpPrefix}${process.pid}.${randomUUID()}.tmp`);
  try {
    const handle = await open(tmpPath, "w", 0o600);
    try {
      await handle.writeFile(input.contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmpPath, input.path);
    await chmod(input.path, 0o600);
  } finally {
    await removeLeftover(tmpPath);
  }
};
