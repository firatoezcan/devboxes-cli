import Type, { type Static } from "typebox";

export const containerHome = "/home/workspace";
export const containerDaemonUid = 0;
export const containerAgentUid = 1001;
export const containerSharedGid = 1000;
export const containerExecutorUid = 1004;
export const containerClaudeCodeUid = 1002;
export const containerBrowserUid = 1005;
export const containerCaBundle = "/etc/ssl/certs/ca-certificates.crt";
export const containerJavaTrustStore = "/etc/ssl/certs/java/cacerts";
export const containerDaemonPrivateDir = "/run/devboxes/daemon";
export const claudeCodeInstallExitCode = 78;
export const runnerCliOutdated =
  "This executor needs the devboxes CLI 0.20.0 or later on the Runner. Update the devboxes CLI that runs `devboxes runner listen`.";
export const containerWorkspace = "/workspace";
export const containerClaudeCodeDir = "/run/devboxes/claude-code";
export const containerClaudeCodePath = `${containerClaudeCodeDir}/claude`;
export const containerClaudeCodeHome = "/etc/claude-code";
export const ClaudeCodeArtifactSchema = Type.Object({
  url: Type.String(),
  integrity: Type.String({ pattern: "^sha512-[A-Za-z0-9+/]{86}==$" }),
  binarySha512: Type.String({ pattern: "^[0-9a-f]{128}$" }),
});
export type ClaudeCodeArtifact = Static<typeof ClaudeCodeArtifactSchema>;
export const defaultToolCachePaths = [
  ".android",
  ".gradle/caches/modules-2",
  ".gradle/wrapper",
  ".m2/repository",
  ".npm",
  ".pub-cache",
  ".cache/pip",
  ".cache/go-build",
  "go/pkg/mod",
  ".cargo/registry",
  ".cargo/git",
  ".bun/install/cache",
  ".cache/ms-playwright",
  ".local/share/pnpm/store",
];
const xdgHomes = {
  XDG_CONFIG_HOME: ".config",
  XDG_DATA_HOME: ".local/share",
  XDG_CACHE_HOME: ".cache",
  XDG_STATE_HOME: ".local/state",
};
export const opencodeConfigDirectory = `${xdgHomes.XDG_CONFIG_HOME}/opencode`;
export const executorDrainSeconds = 120;

export const executorHeartbeatIntervalMs = 10_000;

export const executorSilentMs = 9 * executorHeartbeatIntervalMs;

export const executorEnvironment = (task: {
  id: string;
  apiBaseUrl: string;
  traceparent: string;
}) => ({
  HOME: containerHome,
  WORKSPACE: containerWorkspace,
  DEVBOX_WORKSPACE_CAPABILITY: "agent-task",
  DEVBOX_WORKSPACE_CAPABILITY_ID: task.id,
  OPENCODE_WORKSPACE_ID: task.id,
  DEVBOX_BACKEND_BASE_URL: task.apiBaseUrl,
  DEVBOX_DAEMON_PRIVATE_DIR: containerDaemonPrivateDir,
  ...Object.fromEntries(
    Object.entries(xdgHomes).map(([variable, directory]) => [
      variable,
      `${containerHome}/${directory}`,
    ]),
  ),
  TRACEPARENT: task.traceparent,
});
