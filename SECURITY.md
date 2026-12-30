# Security Policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to **security@devboxes.ai**. Do not
open a public issue. Include the affected version from `devboxes --version`,
the observed impact, and reproduction steps. We will acknowledge the report
and coordinate a fix or mitigation before public disclosure.

## Scope and supported versions

This policy covers the latest published `devboxes` version: its account CLI,
MCP server, local Docker runner, runner protocol, and provider-connection
implementation. Reports about the hosted devboxes platform are welcome at the
same address.

## Runner trust boundary

`devboxes runner listen` controls Docker on the Runner. Docker access can
amount to control of the host, so run it only on a trusted machine.

Tasks run organization-dispatched code in containers. An organization member
who can dispatch a task to a runner can cause that container to receive the
provider credential selected for the task. Treat runner membership, provider
credentials, mounted Opencode configuration, and the Docker host as one
security boundary. A dedicated runner host limits unrelated exposure.

The listener reconciles observed executors with the API. It removes a stopped
container and its per-task state once the API confirms the Run ended, failed
Runs included. A disconnected listener or expired lease does not establish that a
container stopped.

## Credential handling

- The account configuration is written atomically with owner-only mode `0600`.
- `devboxes runner add` saves the Runner key from `runners.add` in a
  regular, owner-only file (`0600`). Protect that file and the Runner state
  directory from other local users.
- Each task's executor gets a token on its container's stdin, which the
  listener writes when it starts the container and then closes. The token is in
  no environment variable, argument or file of the container, so `docker
  inspect` doesn't show it. The token works only at the listener's relay, an HTTP listener on the host's
  loopback address under Docker Desktop and OrbStack, and on the Docker bridge
  gateway address under a Linux Docker Engine. The relay accepts only task
  callbacks with a token that it signed, and forwards them to the API with the
  Runner token. The API accepts no token from a task container.
- The relay's signing key and port are in `relay.json` in the Runner state
  directory, with mode `0600`. Protect that directory like the Runner token
  file.
- `devboxes runner listen` refuses a Runner token file or `relay.json` that is
  not a regular file of the user's, or whose group or others have any
  permission, and a state directory that is not the user's or whose group or
  others have any permission. It checks and reads each file through the same
  handle. The token file may be a symbolic link, for example into a secrets
  mount, and its target is checked; `relay.json`, which only devboxes writes,
  may not. On Windows, where a file's mode and owner say nothing about its
  access, it leaves these checks to the files' access-control lists.
- Native configuration and private daemon state lie in the Task's container, on
  the Runner's disk, and go with it. Docker access permits inspection of
  container files and credentials. This does not protect against the host operator.

The four-file npm package contains a shell script that starts the compiled
command, the manifest, README, and license; the native packages contain the
compiled commands. The public source
mirror exposes the CLI and runner implementation under MIT so it can be
audited. Public source does not make locally stored credentials, organization
data, or hosted secrets public.
