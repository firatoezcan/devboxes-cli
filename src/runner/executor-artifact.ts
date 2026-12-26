import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

import { type ClaudeCodeArtifact, containerClaudeCodeUid } from "../protocol/task-runtime";
import { pack } from "tar-stream";

export const artifactUrl = (location: string) => {
  const url = new URL(location);
  if (
    (url.protocol !== "https:" &&
      !(
        process.env.NODE_ENV !== "production" &&
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      )) ||
    url.username ||
    url.password
  )
    throw new Error(
      "Runner artifacts require HTTPS, or loopback HTTP outside production, without embedded credentials.",
    );
  return url;
};

export class ExecutorArtifactHttpError extends Error {
  readonly status: number;

  constructor(host: string, status: number) {
    super(`${host} answered ${status} to the download of devboxes-executor.`);
    this.status = status;
  }
}

export const stageExecutorArtifact = async (
  artifact: { url: string; sha256: string; size?: number },
  destination: string,
): Promise<void> => {
  const url = artifactUrl(artifact.url);
  const directory = await mkdtemp(join(dirname(destination), ".executor-"));
  try {
    const staged = join(directory, "executor");
    const response = await fetch(url, { redirect: "error" });
    const body = response.body;
    if (!response.ok) throw new ExecutorArtifactHttpError(url.host, response.status);
    if (!body) throw new Error("The private executor artifact returned no body.");
    const hash = createHash("sha256");
    let byteLength = 0;
    await pipeline(
      async function* () {
        for await (const chunk of body) {
          hash.update(chunk);
          byteLength += chunk.byteLength;
          yield chunk;
        }
      },
      createWriteStream(staged, { flags: "wx", mode: 0o555 }),
    );
    if (artifact.size !== undefined && byteLength !== artifact.size)
      throw new Error(
        `The private executor artifact has ${byteLength} bytes, expected ${artifact.size}.`,
      );
    if (hash.digest("hex") !== artifact.sha256)
      throw new Error("The private executor artifact does not match its immutable digest.");
    await chmod(staged, 0o555);
    await rename(staged, destination);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

export const claudeCodeArchive = async (artifact: ClaudeCodeArtifact) => {
  const url = artifactUrl(artifact.url);
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok)
    throw new Error(`${url.host} answered ${response.status} to the download of Claude Code.`);
  const tarball = await response.bytes();
  if (`sha512-${createHash("sha512").update(tarball).digest("base64")}` !== artifact.integrity)
    throw new Error("The Claude Code artifact does not match its pinned integrity.");
  const file = (await new Bun.Archive(tarball).files("package/claude")).get("package/claude");
  const binary = file && Buffer.from(await file.arrayBuffer());
  if (!binary || createHash("sha512").update(binary).digest("hex") !== artifact.binarySha512)
    throw new Error("The Claude Code artifact holds no package/claude that matches its pin.");
  const archive = pack();
  archive.entry(
    { name: "claude", mode: 0o500, uid: containerClaudeCodeUid, gid: containerClaudeCodeUid },
    binary,
  );
  archive.finalize();
  return archive;
};
