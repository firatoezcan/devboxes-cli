import Type, { type Static } from "typebox";

export const opencodeDaemonBootstrapProtocol = "devboxes-daemon-bootstrap-v1";

export const opencodeDaemonPlatforms = ["linux/amd64", "linux/arm64"] as const;
export type OpencodeDaemonPlatform = (typeof opencodeDaemonPlatforms)[number];

export const defaultOpencodeDaemonPlatform: OpencodeDaemonPlatform = "linux/amd64";

const sha256Pattern = "^[a-f0-9]{64}$";
const releaseIdPattern = "^[a-f0-9]{40}$";
const binarySchema = Type.Object({
  sha256: Type.String({ pattern: sha256Pattern }),
  size: Type.Integer({ minimum: 1 }),
});

export const daemonReleaseSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  bootstrapProtocol: Type.Literal(opencodeDaemonBootstrapProtocol),
  compiler: Type.Object({
    bunVersion: Type.String({ minLength: 1 }),
    bunRevision: Type.String({ minLength: 1 }),
  }),
  releaseId: Type.String({ pattern: releaseIdPattern }),
  artifacts: Type.Object({
    "linux/amd64": Type.Object({
      target: Type.Literal("bun-linux-x64-baseline"),
      executor: binarySchema,
    }),
    "linux/arm64": Type.Object({
      target: Type.Literal("bun-linux-arm64"),
      executor: binarySchema,
    }),
  }),
});
export type DaemonRelease = Static<typeof daemonReleaseSchema>;

export const currentDaemonReleaseSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  releaseId: Type.String({ pattern: releaseIdPattern }),
});

export const dockerArchitecturePlatforms: ReadonlyMap<string, OpencodeDaemonPlatform> = new Map([
  ["x86_64", "linux/amd64"],
  ["aarch64", "linux/arm64"],
]);

export type OpencodeDaemonArtifact = {
  version: string;
  platform?: OpencodeDaemonPlatform;
  sha256: string;
  bootstrapProtocol: typeof opencodeDaemonBootstrapProtocol;
};
