import { createHash, randomUUID } from "node:crypto";
import { chmod, link, mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Duplex, type Readable, Writable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";

import {
  type ClaudeCodeArtifact,
  containerAgentUid,
  containerClaudeCodeDir,
  containerClaudeCodeHome,
  containerClaudeCodeUid,
  containerDaemonUid,
  containerHome,
  containerSharedGid,
  containerWorkspace,
  executorEnvironment,
} from "../protocol/task-runtime";
import Docker from "dockerode";
import { extract, pack } from "tar-stream";
import Type from "typebox";
import Value from "typebox/value";

import { claudeCodeArchive, stageExecutorArtifact } from "./executor-artifact";

type NativeTaskLaunch = {
  id: string;
  projectId: string;
  apiBaseUrl: string;
  image: string;
  platform: "linux/amd64" | "linux/arm64";
  resources: { cpus: number; memoryBytes: number };
  daemon: { sha256: string; version: string; url: string };
  claudeCode: ClaudeCodeArtifact | null;
  toolCache: { organizationId: string; paths: string[] };
  traceparent: string;
};

const withoutImageContent = {
  NoCopy: true,
  Labels: {},
  DriverConfig: { Name: "local", Options: {} },
};

export const followDockerProgress = (
  docker: Docker,
  stream: NodeJS.ReadableStream,
  operation: string,
  onProgress?: (progress: { status?: string }) => void,
) =>
  new Promise<void>((resolve, reject) =>
    docker.modem.followProgress(
      stream,
      (error, output: { error?: string }[]) => {
        const reported = output.find((event) => event.error)?.error;
        if (error || reported)
          reject(new Error(`${operation} failed: ${error?.message ?? reported}`, { cause: error }));
        else resolve();
      },
      onProgress,
    ),
  );

const workspaceRepository = "devboxes-workspace";
const DockerDiskUsage = Type.Object({
  ImageUsage: Type.Optional(Type.Object({ TotalSize: Type.Optional(Type.Number()) })),
  LayersSize: Type.Optional(Type.Number()),
});
const workspaceName = (
  runnerId: string,
  { projectId, image }: { projectId: string; image: string },
) =>
  `${workspaceRepository}:${runnerId}-${projectId}-${createHash("sha256").update(image).digest("hex").slice(0, 16)}`;

const taskLabels = (taskId: string, runnerId: string) => ({
  "devboxes.task": taskId,
  "devboxes.runner": runnerId,
});

const labelFilter = (labels: Record<string, string>) =>
  Object.entries(labels).map(([name, value]) => `${name}=${value}`);

export const containerExecutorId = (container: Docker.ContainerInspectInfo) => {
  const variable = container.Config.Env.find((entry) => entry.startsWith("DEVBOX_EXECUTOR_ID="));
  if (!variable) throw new Error(`Container ${container.Name} has no executor ID.`);
  return variable.slice("DEVBOX_EXECUTOR_ID=".length);
};

export const demuxedText = async (docker: Docker, stream: NodeJS.ReadableStream) => {
  const chunks: Buffer[] = [];
  const output = new Writable({
    write(chunk: Buffer, _encoding, written) {
      chunks.push(chunk);
      written();
    },
  });
  docker.modem.demuxStream(stream, output, output);
  await finished(stream);
  return Buffer.concat(chunks).toString();
};

export class DockerOpencodeTaskRuntime {
  readonly docker: Docker;
  readonly #claudeCodeFills = new Map<string, Promise<string>>();
  #executorStaging: Promise<unknown> = Promise.resolve();
  #download: Readable | null = null;
  #stopped = false;

  constructor(readonly options: { socketPath: string; stateDirectory: string }) {
    this.docker = new Docker({ socketPath: options.socketPath });
  }

  async standardError(containerId: string) {
    const output = await this.docker
      .getContainer(containerId)
      .logs({ follow: true, stdout: false, stderr: true });
    return (await demuxedText(this.docker, output)).trim();
  }

  async inspect(executorId: string) {
    return new Promise<Docker.ContainerInspectInfo | null>((resolve, reject) => {
      this.docker.getContainer(executorId).inspect((error, container) => {
        if (error) {
          if (error.statusCode === 404) resolve(null);
          else reject(error);
        } else if (container) {
          resolve(container);
        } else {
          reject(new Error("Docker returned no container inspection."));
        }
      });
    });
  }

  async #withClaudeCodeFiller<Result>(
    name: string,
    image: string,
    platform: NativeTaskLaunch["platform"],
    use: (filler: Docker.Container) => Promise<Result>,
  ) {
    const filler = await this.docker.createContainer({
      Image: image,
      platform,
      Entrypoint: ["/claude-code/claude"],
      Cmd: [],
      HostConfig: {
        Mounts: [
          {
            Type: "volume",
            Source: name,
            Target: "/claude-code",
            VolumeOptions: withoutImageContent,
          },
        ],
      },
    });
    try {
      return await use(filler);
    } finally {
      await filler.remove({ force: true, v: true });
    }
  }

  async #holdsClaudeCode(
    name: string,
    artifact: ClaudeCodeArtifact,
    image: string,
    platform: NativeTaskLaunch["platform"],
  ) {
    const exists = await this.docker
      .getVolume(name)
      .inspect()
      .then(
        () => true,
        (error: { statusCode?: number }) => {
          if (error.statusCode === 404) return false;
          throw error;
        },
      );
    if (!exists) return false;
    return this.#withClaudeCodeFiller(name, image, platform, async (filler) => {
      const archive = await filler
        .getArchive({ path: "/claude-code/claude" })
        .catch((error: { statusCode?: number }) => {
          if (error.statusCode === 404) return null;
          throw error;
        });
      if (!archive) return false;
      const entries = extract();
      let holds = false;
      await Promise.all([
        pipeline(archive, entries),
        (async () => {
          for await (const entry of entries) {
            const hash = createHash("sha512");
            for await (const chunk of entry) hash.update(chunk);
            const { name: path, type, mode = 0, uid, gid } = entry.header;
            holds =
              path === "claude" &&
              type === "file" &&
              (mode & 0o7777) === 0o500 &&
              uid === containerClaudeCodeUid &&
              gid === containerClaudeCodeUid &&
              hash.digest("hex") === artifact.binarySha512;
          }
        })(),
      ]);
      return holds;
    });
  }

  claudeCodeVolume(
    artifact: ClaudeCodeArtifact,
    image: string,
    platform: NativeTaskLaunch["platform"],
  ) {
    const name = `devboxes-claude-code-${artifact.binarySha512.slice(0, 32)}`;
    const filling = this.#claudeCodeFills.get(name);
    if (filling) return filling;
    const filled = (async () => {
      if (await this.#holdsClaudeCode(name, artifact, image, platform)) return name;
      const archive = await claudeCodeArchive(artifact);
      await this.docker.createVolume({ Name: name });
      await this.#withClaudeCodeFiller(name, image, platform, (filler) =>
        filler.putArchive(archive, { path: "/claude-code" }),
      );
      return name;
    })().finally(() => this.#claudeCodeFills.delete(name));
    this.#claudeCodeFills.set(name, filled);
    return filled;
  }

  stageExecutor(daemon: { sha256: string; url: string }, destination?: string) {
    const staged = this.#executorStaging.then(async () => {
      const cache = resolve(this.options.stateDirectory, "executors");
      const path = join(cache, daemon.sha256);
      const cached = Bun.file(path);
      const present = await cached.exists();
      const hash = createHash("sha256");
      if (present) for await (const chunk of cached.stream()) hash.update(chunk);
      if (present && hash.digest("hex") === daemon.sha256) await chmod(path, 0o555);
      else {
        await mkdir(cache, { recursive: true, mode: 0o700 });
        await stageExecutorArtifact(daemon, path);
      }
      for (const entry of await readdir(cache))
        if (entry !== daemon.sha256)
          await rm(join(cache, entry), { recursive: true, force: true }).catch((error: Error) =>
            console.error(`Removing the old executor ${join(cache, entry)} failed`, error),
          );
      if (destination) {
        await rm(destination, { force: true });
        await link(path, destination);
      }
    });
    this.#executorStaging = staged.catch(() => undefined);
    return staged;
  }

  async reaches(taskId: string, image: string, url: string) {
    const probe = await this.docker.createContainer({
      Image: image,
      User: `${containerAgentUid}:${containerSharedGid}`,
      Entrypoint: ["/usr/local/bin/devboxes-executor"],
      Cmd: [
        "--no-install",
        "--eval",
        "await fetch(process.env.PROBE_URL, { signal: AbortSignal.timeout(10_000) })",
      ],
      Env: ["BUN_BE_BUN=1", `PROBE_URL=${url}`],
      HostConfig: {
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        Mounts: [
          {
            Type: "bind",
            Source: join(resolve(this.options.stateDirectory, taskId), "devboxes-executor"),
            Target: "/usr/local/bin/devboxes-executor",
            ReadOnly: true,
          },
        ],
        ExtraHosts: ["host.docker.internal:host-gateway"],
      },
    });
    try {
      await probe.start();
      const { StatusCode } = await probe.wait();
      return StatusCode === 0;
    } finally {
      await probe.remove({ force: true, v: true });
    }
  }

  async start(container: Docker.Container, token: string) {
    const stdin = await new Promise<Duplex>((attached, refused) =>
      this.docker.modem.dial(
        {
          path: `/containers/${container.id}/attach?`,
          method: "POST",
          options: { _query: { stream: true, stdin: true } },
          file: Buffer.alloc(0),
          hijack: true,
          isStream: true,
          statusCodes: { 101: true, 200: true, 404: "no such container", 500: "server error" },
        },
        (error, stream) => {
          if (error) refused(error);
          else if (stream instanceof Duplex) attached(stream);
          else refused(new Error(`Docker attached no stream to container ${container.id}.`));
        },
      ),
    );
    await container.start();
    await new Promise<void>((resolve, reject) => {
      stdin.once("error", reject);
      stdin.end(token, resolve);
    });
  }

  async taskContainer(taskId: string, runnerId: string) {
    const [found] = await this.docker.listContainers({
      all: true,
      filters: { label: labelFilter(taskLabels(taskId, runnerId)) },
    });
    return found ? this.inspect(found.Id) : null;
  }

  async runnerContainers(runnerId: string) {
    return (
      await this.docker.listContainers({
        all: true,
        filters: { label: labelFilter({ "devboxes.runner": runnerId }) },
      })
    ).flatMap(({ Id, Labels }) => {
      const taskId = Labels["devboxes.task"];
      return taskId ? [{ id: Id, taskId }] : [];
    });
  }

  stopDownloading() {
    this.#stopped = true;
    this.#download?.destroy(new Error("The Runner was stopped."));
  }

  async #workspaceIsHere(name: string) {
    return this.docker
      .getImage(name)
      .inspect()
      .then(
        () => true,
        (error) => {
          if (error.statusCode === 404) return false;
          throw error;
        },
      );
  }

  async #workspace(
    task: Pick<NativeTaskLaunch, "id" | "projectId" | "image" | "platform">,
    runnerId: string,
  ): Promise<string> {
    const { id, image, platform } = task;
    const name = workspaceName(runnerId, task);
    if (await this.#workspaceIsHere(name)) return name;
    const wasHere = await this.#workspaceIsHere(image);
    let begunAt: number | undefined;
    try {
      const download = (await this.docker.pull(image, { platform })) as Readable;
      this.#download = download;
      if (this.#stopped) this.stopDownloading();
      await followDockerProgress(this.docker, download, `Pulling ${image}`, ({ status }) => {
        if (status !== "Pulling fs layer" || begunAt !== undefined) return;
        begunAt = Date.now();
        console.info(`Downloading the workspace of Task ${id}.`);
      });
      await this.docker
        .getImage(image)
        .tag({ repo: workspaceRepository, tag: name.slice(workspaceRepository.length + 1) });
    } catch (error) {
      if ((error as Error).message.includes("No such image"))
        return this.#workspace(task, runnerId);
      throw error;
    }
    if (begunAt !== undefined)
      console.info(
        `Downloaded the workspace of Task ${id} in ${Math.ceil((Date.now() - begunAt) / 1_000)} s.`,
      );
    if (!wasHere) await this.#removeImageName(image);
    return name;
  }

  async #removeImageName(name: string): Promise<{ imageGone: boolean }> {
    return this.docker
      .getImage(name)
      .remove()
      .then(
        (removed: Partial<Docker.ImageRemoveInfo>[]) => ({
          imageGone: removed.some(({ Deleted }) => Deleted !== undefined),
        }),
        (error) => {
          if (error.statusCode === 404 || error.statusCode === 409) return { imageGone: false };
          throw error;
        },
      );
  }

  async #imagesSize() {
    const answer = await new Promise((resolve, reject) =>
      this.docker.modem.dial(
        {
          path: "/system/df?",
          method: "GET",
          options: { type: "image" },
          statusCodes: { 200: true, 500: "Docker couldn't read its disk usage" },
        },
        (error, usage) => (error ? reject(error) : resolve(usage)),
      ),
    );
    const usage = Value.Parse(DockerDiskUsage, answer);
    return usage.ImageUsage?.TotalSize ?? usage.LayersSize ?? 0;
  }

  async removeWorkspaces(runnerId: string, used?: { projectId: string; image: string }) {
    const own = `${workspaceRepository}:${runnerId}-${used ? `${used.projectId}-` : ""}`;
    const images = await this.docker.listImages({
      filters: { reference: [workspaceRepository] },
    });
    const old = images
      .flatMap(({ RepoTags }) => RepoTags ?? [])
      .filter((name) => name.startsWith(own) && !(used && name === workspaceName(runnerId, used)));
    if (old.length === 0) return;
    const before = await this.#imagesSize().catch(() => NaN);
    let imageGone = false;
    for (const name of old) imageGone = (await this.#removeImageName(name)).imageGone || imageGone;
    if (!imageGone) return;
    const freed = before - (await this.#imagesSize().catch(() => NaN));
    const room = freed < 1e9 ? `${Math.ceil(freed / 1e6)} MB` : `${(freed / 1e9).toFixed(1)} GB`;
    console.info(`Removed old workspaces${freed > 0 ? ` and freed ${room}` : ""}.`);
  }

  async create(task: NativeTaskLaunch, runnerId: string): Promise<Docker.Container> {
    const existing = await this.taskContainer(task.id, runnerId);
    if (existing) return this.docker.getContainer(existing.Id);
    const name = `devboxes-task-${task.id}-${randomUUID()}`;
    const directory = resolve(this.options.stateDirectory, task.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const binary = join(directory, "devboxes-executor");
    await this.stageExecutor(task.daemon, binary);
    const workspace = await this.#workspace(task, runnerId);
    const claudeCode =
      task.claudeCode && (await this.claudeCodeVolume(task.claudeCode, workspace, task.platform));
    const environment = {
      ...executorEnvironment({
        id: task.id,
        apiBaseUrl: task.apiBaseUrl,
        traceparent: task.traceparent,
      }),
      DEVBOX_EXECUTOR_ID: name,
    };
    const toolCache = task.toolCache.paths.map((path) => ({
      path,
      volume: `devboxes-tool-cache-${task.toolCache.organizationId}-${task.platform.replace("/", "-")}-${createHash("sha256").update(path).digest("hex").slice(0, 16)}`,
    }));
    const container = await this.docker.createContainer({
      name,
      Image: workspace,
      platform: task.platform,
      User: `${containerDaemonUid}:${containerSharedGid}`,
      WorkingDir: containerWorkspace,
      Entrypoint: ["/usr/local/bin/devboxes-executor"],
      Cmd: [],
      OpenStdin: true,
      StdinOnce: true,
      AttachStdin: true,
      Env: Object.entries(environment).map(([key, value]) => `${key}=${value}`),
      Labels: taskLabels(task.id, runnerId),
      StopTimeout: -1,
      HostConfig: {
        AutoRemove: false,
        Init: true,
        CapDrop: ["ALL"],
        CapAdd: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETGID", "SETUID"],
        SecurityOpt: ["no-new-privileges"],
        NanoCpus: Math.round(task.resources.cpus * 1e9),
        Memory: task.resources.memoryBytes,
        MemorySwap: task.resources.memoryBytes,
        Mounts: [
          {
            Type: "bind",
            Source: binary,
            Target: "/usr/local/bin/devboxes-executor",
            ReadOnly: true,
          },
          ...(claudeCode
            ? [
                {
                  Type: "volume" as const,
                  Source: claudeCode,
                  Target: containerClaudeCodeDir,
                  ReadOnly: true,
                  VolumeOptions: withoutImageContent,
                },
              ]
            : []),
          ...toolCache.map(({ path, volume }) => ({
            Type: "volume" as const,
            Source: volume,
            Target: `${containerHome}/${path}`,
            VolumeOptions: { ...withoutImageContent, Labels: { "devboxes.tool-cache": path } },
          })),
        ],
        Tmpfs: {
          [containerClaudeCodeHome]: "ro,noexec,nosuid,size=4k,mode=0555",
        },
        ExtraHosts: ["host.docker.internal:host-gateway"],
      },
    });
    if (toolCache.length > 0) {
      const owned = pack();
      const folders = new Set(
        toolCache.flatMap(({ path }) =>
          path.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/")),
        ),
      );
      for (const folder of folders)
        owned.entry({
          name: `${containerHome.slice(1)}/${folder}`,
          type: "directory",
          mode: 0o755,
          uid: containerAgentUid,
          gid: containerSharedGid,
        });
      owned.finalize();
      await container.putArchive(owned, { path: "/" });
    }
    return container;
  }
}
