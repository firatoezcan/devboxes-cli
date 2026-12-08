# Runner and executor contract

The [zero-user reset](../../docs/decisions/DEC-zero-user-reset.md) governs the
current API, CLI, and executor together. This file describes current
boundaries, not compatibility guarantees for retired protocols.

## Contract owners

- `packages/protocol/src/launch-spec.ts` defines the required Task
  environment: the Task identity and the Run's `TRACEPARENT`, which the Runner
  claim returns and the executor sends on every callback and Git request.
- `packages/protocol/src/runner-payload.ts` defines the native Task
  payload, execution snapshot, inputs, and Review results.
- `packages/protocol/src/execution-callbacks.ts` defines what each Task
  callback answers. Each schema is its route's `response`, which the API
  validates. The executor parses only the fields it reads of it
  (`answerReads` in `apps/elysia-opencode/src/executor/callback-answers.ts`), so an
  answer that drops another field breaks no running executor. Only Git's smart HTTP transport and
  `/capability` answer raw, and `law:callbacks-declare-their-answer` holds
  every other callback to a declared answer.
- `packages/protocol/src/task-runtime.ts` defines the Task container
  layout: the uids and gid, the home and workspace paths, the executor
  environment and the executor drain time. The public CLI source carries it.
  `packages/protocol/src/managed-task-runtime.ts` defines the managed Task's
  actor beside it: the egress proxy's uid and folders, the database proxy's
  port for each engine, and where the API image's volume and its executor sit.
  `packages/protocol/src/runner-heartbeat.ts` defines the Runner heartbeat
  expiry that the API and the executor share.
- `packages/protocol/src/task-environment.ts` defines the environment
  keys the executor passes through to the agent, and the reserved Task keys.
- `packages/protocol/src/daemon-artifact.ts` defines the daemon
  release's bootstrap protocol and platforms, and the platform of each machine
  architecture a Docker engine reports. The API takes the executor digest that
  a Runner claim returns from that release.
- `packages/protocol/src/runner-callbacks.ts` defines what the Runner's
  claim, assignments and reconcile routes answer, and the claim's body: the
  CPUs and memory devboxes may use on the Runner's machine, the lower of what
  its Docker engine reports and the `--cpus` and `--memory` cap of
  `devboxes runner listen`, and the platform that engine runs. `listen`
  refuses to start on an engine whose architecture has no platform, and the
  API keeps the platform of each Runner's latest claim. Every request of the CLI
  names its version in its User-Agent, `devboxesUserAgent`, and the API keeps
  the version of each Runner's latest claim, which runners.list and a Run's
  Runner in sessions.inspect show. A claim whose User-Agent names no version
  records it as unknown, and the claim answers as any other. Each schema is its
  route's `response`, which the API validates, and what `devboxes runner`
  parses. A Run's `status` and a claimed
  Task's `machineSize` and `platform` are text there: `listen` reports a
  claimed Task with a value it doesn't know as a start failure with the install
  link, and leaves a Task it already runs, and its executor, as they are. An answer that
  lacks or changes a field the CLI needs, here or from any other route, fails
  with `INVALID_RESPONSE`, which says to install the current CLI from
  https://devboxes.ai/install, because Production always runs the newest API.
  `devboxes runner listen` logs it once and asks again with backoff, so it
  carries on by itself once the answer reads again
  (DEC-clients-fail-only-on-what-they-use). Every claim answer
  names the current executor for the Runner's platform, as the API last read
  the release channel, at most once every five minutes for all Runners, or
  null when that read failed. `devboxes runner listen` downloads a new one
  into its cache without waiting for it, so the first Task after a release
  finds it there.
- `apps/firops-api/src/execution/runners.ts` owns
  `/api/internal/execution/runners` claims, assignments, stop reports, the
  Runner's events stream, and Runner heartbeat expiry. `listen` asks
  `/assignments`, `/reconcile` and `/claim` only when the events stream or
  Docker says something changed, or at the claim answer's `wakeAt`
  (DEC-runners-wake-and-claim). A claim hands out another Task while the machine
  sizes of the Runner's live Tasks and that Task fit what the claim says it may
  use, and one Task to a Runner that runs none. It reads the live Tasks in the
  transaction that claims, so claims that arrive together can't overfill the
  Runner. One listener holds a Runner (DEC-one-listener-holds-each-runner):
  `listen` names itself in `runnerListenerHeader` on `/claim`, `/assignments`,
  `/reconcile`, `/events` and `/release`, another listener gets 409
  `RUNNER_LISTENING_ELSEWHERE` until the holder's heartbeat lapses, and
  `/release`, which `listen` calls when a signal stops it, lets go of the
  Runner while no Task's container runs on its machine. `/identify` answers
  which Runner a credential belongs to, for `devboxes runner add` and for
  `devboxes runner listen` checking a key pasted from the dashboard, and holds
  nothing. A start that fails before the Task's container exists, the Runner reports
  to `/reconcile` as `start-failed` with its reason. The API then holds the
  Task from `/claim` for 1, 4 and then 15 minutes, as `recordRetry` records a
  managed retry, and hands out other Tasks that fit meanwhile. After the third
  retry it ends the Run with that reason. An executor it finds exited with a nonzero code, the
  Runner reports as `stopped` with the last line the executor wrote to its
  standard error, and a Run that hadn't acknowledged its end fails with that
  line (DEC-executor-stop-gives-its-reason). An executor that ended its attempt
  as devboxes' failure (`endCause` on `/finish`) stays stopped while its retry
  waits, and the API answers its `stopped` report with a restart once the wait
  has passed.
- `apps/firops-api/src/execution/callbacks.ts` owns Task callbacks. The hidden
  `runtime-*` routes in `apps/firops-api/src/routes/commands/model-accounts.ts` are
  Task callbacks for the Run's model account.
  `execution/authority.ts` validates a managed Task's signed Run token, or a
  Runner Task's relayed Runner credential, against the Task, Run, Organization,
  and current actor authority, and a managed Task's token against the client IP
  in `DEVBOX_MANAGED_TASK_SOURCE_CIDRS`.
- `apps/devboxes-cli/src/runner/listen.ts` owns the Runner's relay. It signs
  each executor's token, accepts only Task callbacks with it, and forwards them
  to the API with the Runner credential and the token's Task in
  `devboxes-task`. The API accepts no token from a Runner's container. At
  start it says once when Docker reports that it can't limit a container's
  memory or CPUs, as on rootless Docker without delegated cgroup controllers.
- `apps/firops-api/src/execution/capabilities.ts` owns the capability
  callbacks: `/capabilities` lists the Run's capabilities with their one-line
  summaries and narrowed argument schemas, and `/capability` runs one. It is
  the authority for a capability's `nodes`: in a Run that carries a workspace,
  it refuses a call with `CAPABILITY_NOT_IN_STEP` unless one of those agent
  nodes runs. A Review's check runs no step, so `nodes` does not apply there.
  The executor names those steps to the agent and refuses the call outside them
  before it reaches the API.
- `apps/firops-api/src/execution/tool-cache.ts` owns the tool cache callbacks:
  `/tool-cache`, `/tool-cache-upload` and `/tool-cache-ack`.
  `apps/elysia-opencode/src/executor/execution.ts` restores and saves the
  tool cache.
- `packages/devbox/src/runner/docker-task-runtime.ts` owns Docker launch.
  The container name is its executor id, `devboxes-task-<taskId>-<uuid>`, and
  its labels `devboxes.task` and `devboxes.runner` name its Task and the Runner
  that created it. Launch reuses the Runner's existing container of the Task
  when present.
  It keeps the executor of the digest it staged last in
  `<state directory>/executors/<sha256>`, one staging at a time. Each staging
  hashes it against the digest, downloads it only when it is missing or doesn't
  match, deletes everything else in `executors` that it can, and for a launch
  hard-links it into the Task's directory. An entry it can't delete yet stays
  for a later staging and never fails this one. It limits a Task's container to
  the CPUs and memory of its machine size, at most what the Runner may use, and
  gives it no swap. It also owns the Claude Code volume of a Claude
  subscription Run.
- `packages/devbox/src/runner/executor-artifact.ts` downloads the executor over
  HTTPS and verifies its SHA-256 digest before the Runner mounts it, and
  verifies Claude Code's npm tarball and the binary in it against the SHA-512
  values that `apps/firops-api/src/execution/claude-code-artifact.ts` pins. A
  managed Task runs the compiled executor from the API image,
  which its actor mounts as a volume, instead of downloading it over HTTPS.
- `apps/elysia-opencode/src/executor/launcher.ts` owns the launchers that run
  the agent's processes and file operations, and a Claude subscription Run's
  Claude Code, each at its own uid, away from the executor's.
- `apps/firops-api/src/execution/managed.ts` owns managed launch of each
  attempt of the Task as an Agent Substrate actor
  `task-<task id>-<first 8 hex of the attempt id>` in the atespace `devboxes`,
  from an actor template of the same name. The claim that starts the attempt
  stores that name on the Task. The template selects the attempt's own
  WorkerPool by the label `devboxes.ai/actor`, which
  `apps/firops-api/src/execution/managed-worker.ts` copies from the Task's size
  template and places by region and architecture. Its executor runs as root
  with group 1000 and its `egress` container as uid 1003, through the
  `run_as_user` and `run_as_group` that Firops' carried Substrate patch adds.
  Before every resume of the actor, it creates the actor's egress policy that
  `apps/firops-api/src/egress/policy.ts` builds; an actor without one reaches
  nothing. The API stores the actor's uid from its create answer; an actor
  under the attempt's name with another uid, a lost create answer included, is
  deleted with its template and pool, and the Run retries with a new attempt
  and an alert.
- `packages/protocol/src/egress.ts` defines the egress container's
  environment, the configuration that `apps/firops-api/src/execution/egress.ts`
  answers at `/api/internal/execution/tasks/egress`, and the files the egress
  proxy writes to `/run/devboxes/egress` for the executor. Only the Task's
  `egress`-audience token authenticates there, at
  `/api/internal/execution/tasks/egress/model`, which answers the model
  credential's current value, never its Run token. A System Session's
  egress proxy, whose environment sets `DEVBOX_SYSTEM_MODEL`, reads the system
  model's credential only at
  `/api/internal/execution/tasks/egress/system-model`.
  `apps/firops-api/src/execution/egress-proxy.ts` is the egress proxy,
  `apps/elysia-opencode/src/executor/executor-proxy.ts` routes the executor
  through it, and `apps/elysia-opencode/src/executor/execution.ts` reads its
  files. `apps/firops-api/src/execution/task-api.ts` is the egress proxy's client
  of the API and its URL check.
- The payload gives each of a Run's databases (PostgreSQL, ClickHouse, MySQL,
  MongoDB and Redis) a URL of the database proxy (`packages/database-proxy`) at
  `DEVBOX_DATABASE_PROXY_HOST`, whose password is a `database-client`-audience
  token naming that database's key. The proxy trades it at
  `/api/internal/execution/database-proxy/login`, which
  `apps/firops-api/src/execution/database-proxy.ts` serves only to the proxy's
  `DEVBOX_DATABASE_PROXY_CREDENTIAL`, for the address and login of that one
  database. `packages/database-proxy/tests/fixtures/login.json` holds the
  route's answers, which the proxy's tests serve and the route's own test
  checks.

## Native execution isolation

The Runner stages the SHA-256-verified executor and mounts it read-only at
`/usr/local/bin/devboxes-executor`. The container starts as `0:1000` with
`DAC_OVERRIDE`, `KILL`, `SETGID`, and `SETUID`; it drops all other capabilities
and uses `no-new-privileges`.

The Runner writes the executor's token to the container's stdin when it starts
the container, and closes it. Bootstrap reads it as root before the privilege
drop and keeps it in memory, so it is in no environment block, argument list or
file of the container. An executor whose stdin carries no token stops at start
and says to update the devboxes CLI. So does an executor in a container of a
devboxes CLI before 0.20.0, whose private directory the agent's uid owns, since
the executor's uid couldn't use it. The token authenticates only at the
Runner's relay, which `DEVBOX_BACKEND_BASE_URL` names at `host.docker.internal`. The
relay listens on the host's loopback address under Docker Desktop, OrbStack and
rootless Docker, and on the bridge gateway address under a rootful Linux Docker
Engine, whose host must accept container traffic to that address and the
relay's port. Under rootless Docker, before the Runner starts its first Task
executor, a container of the Task's image runs the staged executor as Bun
(`BUN_BE_BUN=1`) and fetches the relay. When that fails, the Runner leaves the
executor unstarted and stops with `DOCKER_ENGINE_UNSUPPORTED`.

The private executor captures its configuration, sanitizes the process
environment, drops to its own uid 1004 (`containerExecutorUid`), and marks
itself non-dumpable (`PR_SET_DUMPABLE`) before importing the native execution
module, so the agent's processes, which its launcher runs at uid 1001, cannot
read its environment, memory or file descriptors.

Admission records a Run's secret bindings, each host-bound secret's key, hosts
and `swapIn` without its value, in the Run's snapshot. The actor, the payload and
the egress route read that record, and the payload and the egress route refuse
the Task with `SECRET_BINDING_CHANGED` when the Project's live secrets no longer
bind exactly what it records. Every managed Task runs agent-vault in its
actor's `egress` container, as uid 1003 without capabilities. The egress proxy
and agent-vault mark themselves non-dumpable before the executor starts, so no
process of the Task container can read their memory or environment. Only the
egress container holds the egress token, the Run token and the values of
host-bound secrets, and only it reads the Run's model credential. agent-vault
serves its management API on a Unix socket in `/var/lib/devboxes-egress`, a
32 MiB memory volume that only the egress container mounts, mode 0700 for uid
1003, and its
proxy on the actor's loopback. The egress proxy writes the proxy's CA
certificate, the executor's proxy URL and the agent's proxy URL, each with its
own proxy session, into the actor's directory `/run/devboxes/egress`, which
the executor mounts. The executor's URL is mode 0600
for uid 1003, so bootstrap reads it as root before the privilege drop and keeps
it only in memory. The executor sends through it only its model requests and its
requests to the devboxes API, which carry a header whose value only the
executor's memory holds, so a request whose headers the agent configures, such
as a remote MCP server's, goes around it. Only the managed launcher sets
`DEVBOX_EGRESS_DIR` (`executorEnvironment` in
`packages/protocol/src/task-runtime.ts`). Bootstrap takes it as the sign of a
managed Task, holds the stand-in Run token, and refuses to start without that
URL. When the
payload names bound secrets, the executor refuses to start without the agent's
proxy URL; with it, the executor gives the agent `HTTPS_PROXY` and a CA bundle
of the image's trusted CAs plus the proxy's, and redacts the session.

Only the API refreshes a model account's sign-in. The payload,
`model-accounts/runtime-read` and `egress/model` refresh a ChatGPT or xAI
sign-in that expires within ten minutes before they answer it, and every Task,
on managed capacity or on a Runner, holds `__devboxes-model-refresh__` in place
of its refresh token. OpenCode refreshes within five minutes of expiry, so it
sends no refresh while the API's refresh succeeds. When the provider's token
endpoint fails into those last five minutes, OpenCode sends the stand-in, the
provider refuses it, and the model request fails, as it did when the Task
refreshed itself. A System Session's Task holds stand-ins with no expiry
(`expires` 0), which the executor hands OpenCode as the largest safe integer,
so OpenCode never refreshes them; only `egress/system-model` reads and
refreshes the system model's credential. A GitHub Copilot sign-in keeps its
token, which OpenCode sends as its bearer token and which doesn't expire.

On managed capacity, the executor holds only the fixed stand-ins of
`credentialStandIns` in `packages/protocol/src/egress.ts`: its Run token is
`__devboxes-run-token__`, and the payload and
`model-accounts/runtime-read` give each part of the model credential as
`__devboxes-model-key__`, `__devboxes-model-access__` and
`__devboxes-model-refresh__`, which no secret's stand-in can equal. The
executor's proxy session sets the Run token as the Authorization header of
requests to the devboxes API, in place of the executor's own, and leaves every
other header as sent. It swaps the access token or key in headers of requests to
the model's hosts. agent-vault doesn't store the model credential: it resolves
it at each request from the egress proxy's hook, a Unix socket only uid 1003 may
connect to, and the hook reads the model account's current credential from
`egress/model`, so the API's refresh of the account applies to the next request
and a restarted egress proxy keeps nothing stale. agent-vault logs a JSON
`egress` line with the target and outcome of each CONNECT it tunnels, and the
egress proxy reports each distinct target and outcome once to `egress/hosts`, which records
the host for the Run's Project. When the API refuses the egress proxy's
configuration for the rest of the Task, it stores the reason on the Task, and
the Task ends with that reason before it starts, without a retry. When the
devboxes API URL isn't HTTPS on port 443, the egress proxy exits, and the Task
ends as a failure on devboxes' side.

A host-bound secret's variable holds the stand-in `__devboxes_<KEY>__`. In an
HTTPS request to one of the secret's hosts, on 443 or on the port the host
names, the proxy swaps the stand-in for the value in the parts of the request
the secret names, and swaps the value back in the response. The header of
`deploy/images/agent-vault.patch` states what the swap and the swap-back cover.
The proxy splices every other HTTPS connection to port 443 or 80 through
without decrypting it. Beyond those two ports it reaches only the `host:port`
pairs in the egress proxy's `DEVBOX_SECRET_TARGETS`, and it refuses private upstream
addresses, so the agent reaches only public addresses on ports 443 and 80, and
a secret's host on its own port, through it. An
unprotected secret reaches the Task as its value. On a self-hosted Runner, a
Task receives every secret's real value: a host-bound secret's value, and a
database's stored URL, with the read-only login when the Run may only read.

A Claude subscription Run's Claude Code runs as uid 1002, which the agent can't
read, signal or trace:

- The Task container has the official Claude Code binary at
  `/run/devboxes/claude-code/claude`, owned by 1002:1002 with mode 0500, on a
  read-only mount. A Docker Runner mounts the named volume
  `devboxes-claude-code-<binary digest>`. On every Claude subscription Task it
  hashes the volume's binary against the pin and fills the volume again from
  the verified npm tarball when they differ, without the Task image's content
  at the mount point. A managed Task's executor, as root before the
  privilege drop, copies the binary from the API image its actor mounts, the
  only source it reads, over anything at that path, and gives it to 1002:1002
  with mode 0500.
- Before the privilege drop, and only when `/run/devboxes/claude-code` is a
  read-only mount, which a Task image can't add, or a managed Task's executor
  has just copied the binary there itself, bootstrap opens the binary and
  starts the executor again as the launcher with that file descriptor. The
  launcher drops itself to uid 1002 and runs Claude Code through the
  descriptor, so a later change at the binary's path changes nothing. The
  daemon starts each Claude Code process through the launcher's standard input
  and output, which only the daemon holds. When that channel fails, every
  running and later Claude Code request fails with the error, and the daemon
  closes the launcher's input, which ends it.
- Before a Claude subscription Run uses Claude Code, the executor checks that
  the binary is a regular file of uid 1002 that the agent can neither read nor
  run.
- Every Task container mounts an empty read-only directory at
  `/etc/claude-code`. It is Claude Code's home and where Claude Code reads
  policy settings that no flag turns off, so the Task image can't configure
  Claude Code.

The executor's Git children do not receive the token. For each Git transfer, the
executor opens a loopback listener that adds the token and forwards only that
transfer's Git service to the Task repository: fetch, or the publish node's
push. While a transfer runs, any local process can use that service through the
listener. The API accepts a push only while the publish node runs, and only as
the creation of one ref `refs/devboxes/push/<Run>/<UUID>`. It sends that commit
to the Session's branch instead, from the branch head it read, so GitHub refuses
the update if the branch moved meanwhile. GitHub accepts the update of a branch
devboxes created whether or not it is a fast-forward. A branch devboxes didn't
create, a pull request's branch that a Session works on in place, only moves
forward (DEC-teammate-branch-moves-forward): the API first sends the commit to
the push ref on GitHub, compares it with the branch head, refuses any other
update with `PUBLICATION_NOT_FAST_FORWARD`, and deletes that ref again. The
repository answer's `base` names the branch the Session's pull request merges
into. The executor fetches it by name through the Task transport when it sets
up the checkout and again before each step, as `refs/remotes/origin/<base>`,
and drops that ref once the branch no longer exists. The agent is told of the
base only while that ref exists. A refresh retries a refusal or a broken
connection that time can cure, as the executor's callbacks do, for up to the
Runner heartbeat expiry; a refresh that still fails fails the Run with Git's
message. The publish node succeeds only when the status report
that the listener received from the API accepts that ref. A push that the
workspace's Git configuration sends elsewhere fails the node, although Git
reports success. The report does not identify the commit the API recorded. The
listener therefore forwards only a push whose one command creates that ref at
the commit the publish node pushes. When GitHub refuses the update of a
teammate's pull request branch and branch protection or a ruleset that the App
cannot bypass forbids its direct updates, the API moves the Session to its own
branch and publishes the pushed commit there in the same push. When GitHub
refuses to store the push ref, the API answers 503 `PUSH_REF_REFUSED`. The
executor pushes again, with backoff, only after a failure that
`transientFailure` names, either the API's answer or the error of the push's
request to the API, and any other failure fails the node. When the
branch already holds the pushed commit, the API records it without updating the
branch. When a Run or work turn pauses at its model account's usage limit before
its publish node runs, the executor runs that node before it saves the
checkpoint. The node commits the uncommitted changes as `Pause at the <provider>
usage limit: checkpoint of <Session title>` and pushes to
`refs/devboxes/checkpoint/<Run>/<UUID>` instead of the push ref. With nothing to
push, the node is skipped. The API publishes that ref to the Session's branch in
the same way but opens no pull request. A Run that starts from such a checkpoint
owes the pull request until a Run after the paused one pushes, or records a pull
request or GitHub's refusal of one: when its publish node succeeds without a
push and the Session's branch is still at the checkpoint, the API records the
branch's open pull request or opens one with the Session's title. A failed
request to GitHub there records nothing and does not fail the node, so the next
such Run tries again.

Every `/nodes` answer carries `pullRequest`: the number of the pull request
that the Run's publication recorded, or null. Once the publish node succeeds,
the executor names that pull request in the context of every later agent turn,
so a node after it updates the pull request by its number and never looks it
up.

A Run of a taskbox Project has no repository. Its payload's `taskbox` names the
workspace archive that the Session's checkpoint saved, or null for none, and is
null in every other Run. The executor of a taskbox Run uses no Git: it unpacks
that gzip tar into a plain workspace directory, saves the directory the same way
for its checkpoint, through the tool cache's safe pack and unpack. `/started`
takes no repository commit: the API refuses it for a Run with a repository whose
`/repository` was never prepared. An executor that asks `/repository` for a taskbox Run
runs another release than the API, so it gets `EXECUTOR_RELEASE_MISMATCH`, which
alerts the devboxes team and fails the Run on devboxes' side. The Git transport
refuses a taskbox Run with `REPOSITORY_UNAVAILABLE`. Admission refuses such a
Run a publish node and any `repositories` operation.

When the agent calls a `sessions.dispatch` capability, the executor first packs
the workspace as its checkpoint does, a taskbox's archive or a repository's
changes bundle, and uploads it as a `handoff` artifact. An empty bundle uploads
nothing. `/capability` then carries the artifact as `workspaceArtifactId`. The
API passes it to `sessions.dispatch` as `workspace`, which accepts only a
handoff of the calling Run. The new Session records it as its start workspace,
and until the Session saves a checkpoint of its own, its payload's `taskbox` or
its `/repository` answer names that workspace, with no conversation. Every pack
and the upload that reads it run one at a time, because packs share their
scratch files and refs. Run-end pruning deletes a handoff once its Run has ended,
its upload has expired, and no Session without a checkpoint of its own starts
from it.

The executor embeds OpenCode with the repository's project configuration, so a
repository can define agents and other OpenCode settings. OpenCode in the
executor runs only its built-in plugins and the plugins of the executor and
the devboxes runtime. It ignores `plugins` entries in configuration documents
and files in `plugin` and `plugins` configuration directories, including those
the agent writes during the Run. It turns off the built-in `opencode.warming`
plugin, so a repository's configuration cannot start background model requests
that publish no usage.

The executor also turns off configured providers. A configuration cannot name a
provider package or send the provider credential to another endpoint. The
payload's model catalog defines the provider. A dependency patch removes
OpenCode's `{file:...}` expansion, so a configuration cannot copy a file's
contents into a value. `{env:...}` reads the executor's sanitized environment.
At the start of a Run, the executor names in the Session each configured
plugin it didn't load and each provider whose settings it ignored.

Configured local MCP servers and formatters run as separate uid 1001 processes.
The executor itself connects to configured remote MCP servers and downloads
skills from configured URLs. On a Runner, it also sends the agent's web searches
to Exa at `mcp.exa.ai`. Those requests carry only values from the configuration
and the agent.

The existing Workspace Image qualification owner verifies the native runtime
against the builder's reference image, the image that installs nothing at the
current revision of devboxes-images, for each daemon release, and against any
image on request. Prove a contract change with Runner, callback, and
native qualification tests that exercise actual CLI-to-API and executor-to-API
behavior. Do not add tests that pin protocol values.

## Tool cache

A Run or work turn restores its Project's tool cache after the repository
checkout and before any node. After its last node it takes its final checkpoint
first and then saves the paths that changed. A SIGTERM interrupts the save, and
the API refuses the save of a cancelled Run. `/tool-cache` returns each cached
home path with a signed read URL for its current archive on the executor's
platform. `/tool-cache-upload` signs an archive's upload, and `/tool-cache-ack`
makes it the path's current archive only while the archive the Run restored, or
the absence of one, is still current. A Review's checks get no paths.
A Runner Task's paths come back `mounted`, without archives or a limit: the
claim answer gives the Runner the Organization and the Project's paths, and the
Runner keeps each path in a Docker volume on its machine named by the
Organization, the platform and the path, which the Tasks of that Organization's
Projects there share. Before a Task starts, the Runner gives each such volume
and the folders above its mount to the agent's uid. At the Run's end the
executor scans a mounted path that changed for sensitive secret values, as it
scans an archive, and empties it when it holds one. Binding a Project to a
Runner supersedes its archives.
`/tool-cache` also returns `entryLimit`: without a paid plan, the largest
archive of one path that `/tool-cache-upload` registers (`bytes`) and the reason
the executor reports for a larger one (`refusal`). It is null on a paid plan and
on a deployment that sells no plans, where nothing limits an archive. The
executor reads it once, with the restore at the Run's start, stops packing a
path once its archive passes `bytes`, and reports `refusal` as that path's save
outcome without registering it. `/tool-cache-upload` checks the plan again when
the archive is registered and refuses a larger declared archive with
`TOOL_CACHE_ENTRY_TOO_LARGE`.
Every tool cache failure, including an API without these routes, becomes part
of a notice and never fails the Run. The restore notice is a section of the
Run's first prompt, after its instruction, so it never takes a model turn of its
own; the save notice follows the save. `verify:workspace-image`
proves the restore, the save after the checkpoint, and a SIGTERM during a save.
