import Type from "typebox";

import { opencodeDaemonPlatforms } from "./daemon-artifact";
import { ClaudeCodeArtifactSchema } from "./task-runtime";

const AssignedTaskSchema = Type.Object({
  id: Type.String(),
  executorId: Type.Union([Type.String(), Type.Null()]),
  containerId: Type.Union([Type.String(), Type.Null()]),
  status: Type.String(),
});

const ExecutorSchema = Type.Object({
  sha256: Type.String(),
  version: Type.String(),
  url: Type.String(),
});

export const RunnerClaimSchema = Type.Object({
  task: Type.Union([
    Type.Object({
      ...AssignedTaskSchema.properties,
      projectId: Type.String(),
      image: Type.String(),
      platform: Type.String(),
      machineSize: Type.String(),
      daemon: ExecutorSchema,
      claudeCode: Type.Union([ClaudeCodeArtifactSchema, Type.Null()]),
      toolCache: Type.Object({
        organizationId: Type.String({ minLength: 1 }),
        paths: Type.Array(Type.String({ minLength: 1 })),
      }),
      traceparent: Type.String({ minLength: 1 }),
    }),
    Type.Null(),
  ]),
  executor: Type.Union([ExecutorSchema, Type.Null()]),
});

export const RunnerMachineSchema = Type.Object({
  cpus: Type.Number({ exclusiveMinimum: 0 }),
  memoryBytes: Type.Integer({ minimum: 1 }),
  platform: Type.Enum(opencodeDaemonPlatforms),
});

export const RunnerAssignmentsSchema = Type.Object({ tasks: Type.Array(AssignedTaskSchema) });

export const RunnerReconcileSchema = Type.Object({
  status: Type.String(),
  restart: Type.Optional(Type.Literal(true)),
});

export const RunnerReleaseSchema = Type.Union([
  Type.Object({ released: Type.Literal(true) }),
  Type.Object({
    released: Type.Literal(false),
    heldUntil: Type.String({ format: "date-time" }),
  }),
]);

export const RunnerIdentitySchema = Type.Object({
  id: Type.String(),
  name: Type.Optional(Type.String()),
  organization: Type.Optional(Type.String()),
});

export const runnerAnswers = {
  claim: Type.Object({ ...RunnerClaimSchema.properties, wakeAt: Type.Null() }),
  assignments: RunnerAssignmentsSchema,
  reconcile: RunnerReconcileSchema,
  release: RunnerReleaseSchema,
  identify: RunnerIdentitySchema,
};

export const devboxesUserAgent = (version: string, platform: string, arch: string) =>
  `devboxes/${version} (${platform}/${arch})`;

export const devboxesVersionOf = (userAgent: string | undefined) =>
  userAgent?.match(/^devboxes\/([0-9A-Za-z.+-]{1,64}) \(/)?.[1] ?? null;

export const runnerListenerHeader = "devboxes-listener";
