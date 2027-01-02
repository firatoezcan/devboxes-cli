# devboxes

## 0.26.0

### Patch Changes

- d486388: If your Runner's disk kept filling up: `devboxes runner listen` kept every workspace it ever downloaded, and every update added several hundred MB. Now it removes a Project's old workspace once a Task has started from the new one, and says so, with the room that freed if Docker tells it. Run `docker image prune --all --filter label=dev.firops.workspace.nixpkgs-rev` once to clear the old ones from before.
- d2953ef: With `devboxes mcp`, your agent gets a PDF or picture from a mail or a conversation as a file. Before, it got it as a long block of text.
- 5129d97: `devboxes runner listen` says when it downloads the workspace of a Task, and when it's there, with the time it took. Before, it said nothing between "online" and "Started Task".
- Ctrl+C in `devboxes runner listen` stops the download of a workspace right away. Before, it waited until the download was done.

### Minor Changes

- ca12cd4: `devboxes licenses` prints the software that the CLI contains, with the license files and notices it brings.

## 0.25.0

### Minor Changes

- 9ab0c63: On macOS, Linux and WSL 2, `devboxes` from npm no longer needs Bun, and a `bunfig.toml` or `tsconfig.json` in the current folder can no longer change what it runs. Update it as usual.
- If you installed `devboxes` from npm on Windows itself, run `npm uninstall --global devboxes` and then `npm install --global @devboxes/cli-win32-x64`. From this version on, npm refuses `devboxes` there.
- `yarn devboxes` and `yarn dlx devboxes` no longer work in Yarn 2 and later. Run `npm install --global devboxes` and then `devboxes`.

## 0.24.1

### Patch Changes

- da2011e: While `devboxes runner listen` can't reach devboxes or Docker, it no longer tries more and more often the longer that lasts. Once both are back, it looks for work again within a minute.

## 0.24.0

### Minor Changes

- fc0abbc: On your own Runner, an install as root can now also give files to another user and unpack another user's archive.
- 9c906bc: `--file invoice.jpg` on `devboxes invoke` sends a file from your computer: with a message to devboxes, with new work, or to work that is running. Repeat it for each file.

### Patch Changes

- 6680b0b: `devboxes runner listen` no longer waits forever when Docker breaks off while it prepares Claude Code. That start fails, and devboxes tries it again.
- The install script no longer ends with "Next: devboxes login", which was wrong for most people who ran it.

## 0.23.0

### Minor Changes

- b4edc17: After it connects a model account, `devboxes connect` asks which model work and Chat should run on, if your Organization has none selected.

### Patch Changes

- 034105a: `devboxes runner add` tells you when your Projects will run on the computer, and with `--json` it lists them in `projects`.
- 341c5f4: `devboxes runner listen` says which Runner is online and for which Organization, and asks for a new key in the terminal when devboxes no longer accepts the saved one.
- ae1c909: When Docker refuses to start a Run's container again, the Run ends with Docker's reason instead of telling you to update the CLI.
- 94d2975: When your Organization's usage is used up, the CLI says in your time when it renews or when your plan ends.

## 0.22.4

### Patch Changes

- ab91c83: On Windows, `devboxes runner listen` now tells you to run it inside WSL 2 when it can't use the machine's Docker. Before, it only named the Docker engines that work.

## 0.22.3

### Patch Changes

- e6da426: A Run on your own Runner failed when GitHub or devboxes couldn't be reached for a moment while it fetched the repository. Now it tries again.
- b639a59: When Docker refuses to start a Task's container, `devboxes runner listen` tries again after 1, 4 and 15 minutes, and then the Run fails with Docker's reason. Before, it tried for as long as it ran, and nobody waiting for the work heard anything.
- `devboxes connect` asks for what a provider needs beside its key, such as the resource name for Azure or the account for Snowflake. Before, it saved the key, and nothing worked.

## 0.22.2

### Patch Changes

- 32c7859: `devboxes runner listen` said that asking the API failed when a Task couldn't start, for example because a download was blocked. Now it says which Task it was and why.
- When the CLI can't connect, the error now has the address it tried.
- 17e0b92: `devboxes runner listen` printed nothing after it started. Now it says "This Runner is online."
- Stopping `devboxes runner listen` said that Tasks still run, even when they had just finished. Now it cleans them up and stops.
- `devboxes runner listen` said twice that a Task ended. Now it says it once.
- When a Task still runs at the stop, the time until which the Runner stays held is in your time now. It was in UTC.
- A typo in a command or a wrong option printed the whole help. Now you only get the error.
- 64ef583: `devboxes runner add` asks you to sign in again if your last sign-in is older than 5 minutes. So does connecting an AI account with settings of its own, such as a base URL.

## 0.22.1

### Patch Changes

- 1e4ab4c: `devboxes connect` lists the browser sign-ins first: Claude, ChatGPT, GitHub Copilot and Grok. The API keys follow.
- The sign-in you're on in `devboxes connect` shows which plans it takes. For ChatGPT, it also says that stronger models need Plus or higher.

## 0.22.0

### Minor Changes

- d92e708: `devboxes connect --account <id>` takes the provider from the account, so you no longer name it, and it also replaces the key of an OpenAI-compatible endpoint.
- `devboxes connect --account <id>` refuses a provider that isn't the account's, so a key can't go to another provider's address.
- `devboxes connect --account <id>` tells you which host the new key goes to when that isn't the provider's own address.

### Patch Changes

- a2f9f73: `devboxes invoke` takes the input as JSON in the command, as in `--input '{"organizationId":"…"}'`, except for commands that take a secret, which still read it from a file or stdin.
- `devboxes invoke sessions.dispatch` in a terminal says at once when there's no Project, and which command creates one.
- One Enter ends your answer when `devboxes invoke` asks for an address, a name or a title.
- bf11a9a: You can type to narrow the list of providers in `devboxes connect`, and the lists of Projects, Sessions and other entries in `devboxes invoke`.
- 22c3c75: The Windows install script takes seconds in Windows PowerShell 5.1, where it took minutes.
- 1b38faa: The Windows install script puts the CLI's folder on your user Path, or names the folder for you to add when it can't.
- fb8692a: The CLI's questions, help and errors no longer call your Personal Space an Organization.
- d892877: `devboxes runner add` no longer asks you to sign in again when your sign-in is older than 5 minutes.

## 0.21.1

### Patch Changes

- 5c17bea: The install script puts the folder it installs to on your PATH, in the startup file of zsh, bash or fish. If it can't, it prints the line to add yourself.

## 0.21.0

### Minor Changes

- 8b8d756: `devboxes connect` and `devboxes runner add` no longer ask for a name or refuse without `--label` or `--name`: devboxes names a sign-in by what it signs in to, such as ChatGPT, and a key after its provider, numbered from 2 when another account of the provider has that name, and says the name it got, and it names a Runner after the computer.
- 180783d: `devboxes invoke` in a terminal asks only for the required fields that `--input` leaves out, and no longer offers every optional field in an "Also set" list. When the command refuses because the call left something out, devboxes asks for it and sends the command again with what you typed before, so you never type a secret's value twice. It asks which one when the refusal lists choices, such as several Projects or Blueprints. When the command needs one of several fields, such as a secret's hosts, the choice to leave it unprotected or a database engine, or when an update changes nothing, it first asks which fields to set, showing each field's whole description.

### Patch Changes

- 6db280d: A command that needs an Organization, run by someone who belongs to none yet, says "You don't belong to an Organization yet. Create one with devboxes invoke organizations.create, or list the invitations sent to you with devboxes invoke invitations.received." It said that devboxes couldn't find an Organization where they could do it, and named the roles that may.
- 8416c4c: `devboxes logout` says "Signed out." when it signs you out. When it can't, it says "devboxes couldn't sign you out. You're still signed in on this computer. Run devboxes logout again.", and adds that the server didn't answer when that is why. A sign-in that can't end the earlier one on the computer warns "devboxes couldn't end the earlier sign-in on this computer." with the server's answer, then "Find its id with account.devices, then end it with account.sign-out-device."

## 0.20.1

### Patch Changes

- 2ff7a5a: The devboxes CLI and `devboxes runner listen` run on Bun 1.4.5, a security release that fixes Bun's DNS, HTTP and TLS handling, and the npm package needs Bun 1.4.5 or later. Bun 1.4.5 checks custom root certificates more strictly: if `NODE_EXTRA_CA_CERTS` names your organization's root certificate, and that root is a CA only through `nsCertType` or carries policy constraints, a critical CRL distribution point or an SGC key purpose, connections that rely on it are refused.
- 6b7b815: `devboxes runner listen` no longer fails a Task when the executor download receives no data for 30 seconds. The download has no timeout of devboxes' own: it ends when it finishes, when its connection fails or at Bun's default idle timeout. A download that stalls until that timeout fails the Task with Bun's error, "The operation timed out.", which names neither the download nor its host.
- 2f5ca35: When a Task's executor exits with an error, `devboxes runner listen` reports everything the executor wrote to its standard error, where it sent only the last line, cut at 4,000 characters. When Docker won't give that output, the Runner prints Docker's error to its log.

## 0.20.0

### Minor Changes

- Update the devboxes CLI on every machine that runs `devboxes runner listen`, then restart the listener. devboxes now runs each Task's executor at a uid of its own, apart from the agent's, and a Task container from a devboxes CLI before 0.20.0 can't hold that executor: a Run on such a Runner fails at once with "This executor needs the devboxes CLI 0.20.0 or later on the Runner. Update the devboxes CLI that runs `devboxes runner listen`."
- `devboxes runner listen` starts a Task's executor again in its own container when the executor stops, for example after the container was killed or the machine restarted, and the Run continues where it was. When the container is gone, the listener starts the Run in a new container from the last point the Run saved. Each Task container is named `devboxes-task-<task id>-<uuid>` and labelled with its Task and its Runner, so two Runners on one Docker engine keep their containers apart. A listener removes the container of a Task that devboxes moved to another Runner.

### Patch Changes

- 12c5491: `devboxes runner listen` deletes a failed Task's container and folder when the Task ends, as it already did for every other end, instead of keeping them for you to delete. The Run's error keeps the executor's last error line.

## 0.19.0

### Minor Changes

- fc172b3: `devboxes runner listen` no longer asks devboxes for work every 5 seconds. It keeps an events stream from devboxes open and watches Docker's events for its Task containers, and asks when either says something changed, or at the moment devboxes names for a start retry or a new allowance window. A queued Task starts within about a second. A listener on an earlier version keeps asking every 5 seconds, as before.

## 0.18.1

### Patch Changes

- When a Task's executor exits with an error before it reports its result, `devboxes runner listen` sends the last line the executor wrote to its standard error, and the Run fails with `The executor stopped. It last wrote: "<line>"`. Before, the Run said only "The executor ended without a terminal acknowledgement."
- b0e27a2: `devboxes runner listen` hands each executor only its Run token on stdin. On Docker reached through a socket proxy such as OrbStack's, about one start in four sent bytes ahead of the token, and that Run failed with RUN_TOKEN_INVALID.

## 0.18.0

### Minor Changes

- `devboxes runner listen` gives each Task its Run token on the Task container's standard input, which closes after the token, and no longer in the container's environment. Update the CLI on every machine that runs `devboxes runner listen`, then restart the listener. A Runner on 0.17.0 or earlier starts each Task without its token, and the Run fails with "This executor reads its Run token from the devboxes Runner, which sent none. Update the devboxes CLI that runs `devboxes runner listen`."

### Patch Changes

- A cancelled sign-in prompt ends with `CANCELLED: Command cancelled.`, like every other cancelled prompt. It said `Authentication cancelled.` before.
- `devboxes connect` without `--organization` offers only the Organizations where you may connect a model account. With a delegation token, it fails with `ORGANIZATION_REQUIRED` and asks you to name the Organization with `--organization <id>`, where it failed with `AUTHENTICATION_REQUIRED` before.
- 4e5b45e: When work is refused because its model account is paused until its limit resets (`MODEL_ACCOUNT_PAUSED`), the error now lists the paused account and the other accounts that run the same model, each with its ID, under the message. The API's message no longer names them; `--json` output gives them in `details.account` and `details.accounts`.
- `devboxes runner listen` stops when devboxes refuses its report that a Task failed to start with HTTP 401 or 403, or because another listener holds the Runner (`RUNNER_LISTENING_ELSEWHERE`), as it already did for its other reports. Before, it logged the refusal and kept polling.
- `devboxes runner listen` runs Tasks on a machine whose umask is 077. Before, every Task on such a Runner failed with `exec: "/usr/local/bin/devboxes-executor": permission denied`. A Runner that downloaded the executor under that umask fixes its permissions at its next Task, without downloading it again.

## 0.17.0

### Minor Changes

- 0fbbdc4: `devboxes describe` and `devboxes_describe` show the manual that the API serves for a command, short by default: each way the command can fail is one line that names the codes that carry details. `devboxes describe --detail full` and `devboxes_describe` with `detail: "full"` also give each failure's details schema. The CLI no longer refuses to describe a command whose contract it can't read, and a command the API doesn't serve fails with `UNKNOWN_COMMAND` from the API.

  `devboxes commands --json` prints the list `devboxes_describe` gives without a command: each command's `operationId`, `effect` and `summary`, and `unreadable` for the commands this CLI can't read. It no longer prints each operation whole, nor `openapi` and `components`; `devboxes describe` gives a command's manual.

## 0.16.2

### Patch Changes

- 20ea0eb: `devboxes login` and `devboxes signup` sign out the earlier sign-in they replace on this computer, which before stayed active with no device left to sign it out.

## 0.16.1

### Patch Changes

- 8155ca2: `devboxes connect` says which app a provider's sign-in page names when devboxes signs in as another app: "The page names Codex CLI, which devboxes signs in as." for ChatGPT, and OpenCode for GitHub Copilot.
- ff0f3b6: `devboxes connect` says "Your code is ABCD-1234." after the sign-in page's URL, instead of asking to confirm that the page shows the code. On GitHub's and OpenAI's pages the person types the code.

## 0.16.0

### Minor Changes

- 810a99d: `devboxes invoke` outside a terminal, or with `--json`, runs a command whose input requires no field, such as `organizations.list`, without `--input`. A command whose input requires a field still fails with `INPUT_REQUIRED` unless you pass `--input`.
- 8f5281d: `devboxes runner listen` starts a Runner registered in the dashboard. When no key is saved, it asks for the Runner key at a hidden prompt, or reads it from stdin, checks it with devboxes, and saves it where `devboxes runner add` saves one, readable only by your user account. A key devboxes doesn't accept fails with `RUNNER_KEY_REFUSED` and is not saved.

### Patch Changes

- 6998fb4: `devboxes runner listen`'s notice about a running Task whose Run status it doesn't know ends with the same install line as every other notice: "Install the current CLI from https://devboxes.ai/install."

## 0.15.0

### Minor Changes

- 9dbf47e: The CLI keeps working when the API changes something it doesn't use. It reads each command's operation ID, summary and effect, and shows the rest of the contract as the API serves it, so a new effect, elevation class or field breaks no command. `devboxes commands` and `devboxes_describe` list a command whose contract the CLI can't read as unreadable, with the install link, and only invoking or describing it fails with `INVALID_RESPONSE`. `devboxes runner add --organization` no longer reads who may add a Runner. `devboxes runner listen` no longer stops at an answer it can't read: it says so once and keeps trying with backoff. It reports a claimed Task whose Run status, machine size or platform it doesn't know as a start failure with the install link, so the Run retries and then fails with that reason, and it leaves a running Task whose Run status it doesn't know, and its executor, as they are.

## 0.14.0

### Minor Changes

- 6928a46: The CLI reads each write's `elevated` as the API's contract states it: `false`, or the class of an elevated write. An API answer the CLI can't read, the command list included, fails with `INVALID_RESPONSE`, names what doesn't parse, and says to install the current CLI from https://devboxes.ai/install. `devboxes runner listen` stops at such an answer instead of retrying. `INVALID_DISCOVERY` is gone. `devboxes connect` refuses a sign-in URL that isn't HTTP with `INVALID_SIGN_IN_URL`.

## 0.13.0

### Minor Changes

- 297054b: `devboxes runner listen` holds its Runner: another listener with the same key stops at once and says to stop the first one or when its hold lapses. Stopping `devboxes runner listen` lets go of the Runner unless a Task's container still runs on the machine, so moving a Runner is stop, then start on the other machine. The API refuses a `devboxes runner listen` from 0.12.0 or older with `RUNNER_OUTDATED`.

## 0.12.0

### Minor Changes

- 5424d95: `devboxes runner listen` tells devboxes the platform its Docker engine runs, linux/amd64 or linux/arm64, with every claim, so a Runner on a Mac with Apple silicon gets linux/arm64 work however it was registered. It refuses to start on an engine of any other architecture. `devboxes runner add` no longer sends a platform. devboxes refuses a claim from an older CLI and asks you to update.

## 0.11.0

### Minor Changes

- `devboxes auth` is gone. Manage your account with the `account.*` commands through `devboxes invoke`: `account.devices`, `account.sign-out-device`, `account.sign-out-other-devices`, `account.enable-two-factor`, `account.confirm-two-factor`, `account.disable-two-factor`, `account.regenerate-backup-codes`, `account.change-password`, `account.change-email` and `account.update`. A password sign-in that asks for a second factor outside a terminal finishes with `devboxes login --second-factor-stdin`, or with `--email-second-factor` for a code by email.
- `devboxes runner listen` downloads each new devboxes executor release while it waits for work, so the first Task after a release starts without waiting for the download.
- `devboxes runner listen` runs Tasks side by side while their Projects' machine sizes fit the machine, limits each Task's container to its size's CPUs and memory, and takes `--cpus` and `--memory` to cap how much of the machine devboxes may use.
- `devboxes runner listen` keeps the tool cache in Docker volumes on the machine, one for each Organization, platform and cached directory, shared by the Runs of that Organization's Projects there, instead of downloading and uploading archives at every Run.

### Patch Changes

- `devboxes runner listen` reports each Task's container on its own. When the API refuses one report, the listener logs it with its Task and goes on with the others. Before, one refused report failed the whole poll, so every other Task's start and end waited until the refusal cleared.
- The CLI's published source holds only the files the CLI runs. Eleven files that nothing in it imports are gone, among them the `provider-connect` flows and three protocol modules, along with the Chat agent's log tools, which `devboxes mcp` never served. `devboxes mcp` serves `describe` and `invoke`, as before.

## 0.10.0

### Minor Changes

- `devboxes runner listen` downloads `devboxes-executor` once for each executor release instead of once for every Task, and keeps that copy in the `executors` folder of its state directory. Before each Task it checks the copy against the release's SHA-256 digest and downloads it again only when the copy is missing or doesn't match. Each launch deletes every other copy in `executors`, so the folder holds one executor. Each Task folder holds a hard link to the copy, so a Task keeps its executor until its folder is removed.
- `devboxes runner listen` uses the Docker engine that the `docker` command uses, so `DOCKER_HOST`, `DOCKER_CONTEXT` and the current Docker context apply. `docker` must be on `PATH`, and the `--docker-socket` option is gone.
- When `devboxes runner listen` cannot start a Task, for example because the image pull or the executor download fails, it reports the reason, and the Run retries after 1, 4 and then 15 minutes before it fails with that reason. An executor download that receives no data for 30 seconds counts as such a failure.

### Patch Changes

- The `devboxes` command installed from npm no longer loads a `.env` file from the directory it runs in. The binaries from the install script already ignored it.

## 0.9.0

### Minor Changes

- Update every CLI and Runner to this release. It resets Runner registrations and ends the Runs in progress. A Runner of an earlier release stops at its next poll with `RUNNER_TOKEN_REQUIRED` and claims no more work. To run work on a Runner computer again, update the CLI, remove the Task containers that the old Runner leaves behind, run `devboxes runner add`, and start `devboxes runner listen`. `devboxes runner add` replaces the key it saved before.

  The leftover containers keep running and can still hold the model account's key and the Organization's secrets. `docker ps --all --filter label=devboxes.task` lists them. Remove each one with `docker rm --force --volumes <container>`, and delete the folder of the same Task ID, the container's name without `devboxes-task-`, in the Runner's state directory, which `devboxes runner listen --help` shows.

- The API renamed the resources of 17 operations. `devboxes invoke`, `devboxes mcp` and scripts that call an old name fail, and so do `devboxes connect` and `devboxes machine add` of 0.8.0:
  - `capacity.register` is now `runners.add`. `capacity.list`, `capacity.configure` and `capacity.remove` are now `runners.list`, `runners.configure` and `runners.remove`.
  - `providers.list` is now `model-accounts.providers`. `providers.models`, `providers.select`, `providers.connect-start` and `providers.connect-complete` are now `model-accounts.models`, `model-accounts.select`, `model-accounts.connect-start` and `model-accounts.connect-complete`.
  - `connections.add`, `connections.list`, `connections.inspect`, `connections.usage`, `connections.update` and `connections.delete` are now `model-accounts.add`, `model-accounts.list`, `model-accounts.inspect`, `model-accounts.usage`, `model-accounts.update` and `model-accounts.delete`.
  - `images.configure` and `images.inspect` are now `workspace-images.configure` and `workspace-images.inspect`.
- `delegations.create` takes `resources`, a `read` or `write` level for each resource, in place of `operations`. A resource is the part of an operation ID before its dot. `read` grants the resource's reads, and `write` grants every operation of it, including operations that devboxes adds later. A resource whose level grants no operation fails with `RESOURCE_UNAVAILABLE`. `delegations.list` answers `resources` too. `chat.policy` and `chat.configure-policy` state a Chat policy's grant as `resources` in the same way, and `chat.configure-policy` refuses with `RESOURCE_UNAVAILABLE` where it refused with `CHAT_OPERATION_UNAVAILABLE`.
- `devboxes runner add` replaces `devboxes machine add`, and both Runner commands now sit under `devboxes runner`. The CLI calls the renamed operations `runners.add` and `model-accounts.*`, and its errors say `RUNNER_NOT_ADDED`, `RUNNER_ALREADY_ADDED` and, for a failed model account sign-in, `MODEL_ACCOUNT_SIGN_IN_FAILED` instead of `CONNECTION_FAILED`. `--json` prints the added Runner under `runner`.
- In a terminal without `--input`, `devboxes invoke` asks in one pass for every Blueprint input that the API reports as missing or of the wrong type, and for the issue the work is linked to when the API asks for one, then sends the request again. With `--input`, it prints the API's `BLUEPRINT_INPUT_MISSING` or `BLUEPRINT_INPUT_TYPE` refusal. Without `--input`, with `--json` or outside a terminal, it still fails with `INPUT_REQUIRED` before it calls the API.

### Patch Changes

- `devboxes login`, `devboxes signup` and `devboxes auth` hide only HttpOnly cookie values in the answers they print. A cookie that a web page may read, such as the one that records the last sign-in method, no longer turns matching text such as `email` into `[redacted]`.

## 0.8.0

### Minor Changes

- The CLI is built with Bun 1.4.4, the first Bun release that fixes CVE-2026-111497 (Node2Shell), an out-of-bounds write in its Brotli decoder that lets crafted Brotli data run code. Every earlier CLI release embeds an older Bun. Update every installed CLI and Runner to this release.
- An elevated write, such as adding a Credential or changing an Organization's members, needs a sign-in from the last 10 minutes. In a terminal, the CLI then runs `devboxes login` and sends the refused request once more after you sign in to the same account. Signing in to another account fails with `ACCOUNT_CHANGED`. With `--json`, outside a terminal or with `DEVBOXES_TOKEN`, the CLI prints the API's `SESSION_NOT_FRESH` refusal. `devboxes mcp` uses a new sign-in without a restart.
- When your account has two-factor authentication, `devboxes login` asks for an authenticator or backup code, or emails you a code. Outside a terminal, its message names the `devboxes auth` operations that send and verify the emailed code.
- `devboxes login --github` and `--google` print one line: the page to open, the code it shows, and that you approve the sign-in there.
- The CLI needs an API that states each command's roles. An older API's command list fails with `INVALID_DISCOVERY`: "This devboxes CLI needs a newer devboxes API."
- `devboxes connect` says model account where it said Provider Account, and refuses a provider that takes neither a sign-in nor an API key with `PROVIDER_NOT_CONNECTABLE` before it asks for anything.
- `devboxes connect` opens only an `http:` or `https:` sign-in URL in a browser. An answer with another URL fails with `INVALID_RESPONSE` before the CLI shows it.
- `devboxes runner listen` requires the state directory and its `relay.json` to be yours, with no access for group or others, and fails with `INVALID_RUNNER_STATE_DIRECTORY` otherwise. The token file must be yours too. On Windows, the file's access-control list decides and the CLI skips these checks.
- The Runner removes Task containers with their anonymous volumes. For a failed Task container it keeps, it prints the command that removes the container and its folder.
- A Task whose image pull fails ends at its start with the pull's error and the image's name.
- The CLI ignores the old `DEVBOX_*` connection variables instead of failing with `LEGACY_CONNECTION`.
- `devboxes auth /admin/revoke-user-session` no longer looks up the session's token, because the API no longer serves that operation.

### Patch Changes

- 47f2fd4: `devboxes machine add` offers the Organizations where your role may add a machine, as the roles the API's `capacity.register` contract names: today owners and admins. When you hold no such role anywhere, it fails with `ORGANIZATION_NOT_FOUND`.

## 0.7.1

### Patch Changes

- 0e3ec91: 0.7.0 was tagged but never published, so this release ships the 0.7.0 changes. The public source of the CLI now typechecks with `@clack/prompts` 1.8, the version a fresh install of that source resolves.

## 0.7.0

### Minor Changes

- 0c37839: Sign up with GitHub or with an email and a password, and sign in with GitHub, a code that devboxes emails you, or your password. `devboxes signup --email <email>` asks for a password, or reads it with `--password-stdin`, then asks for the six-digit code that devboxes emails you and signs you in. Outside a terminal it creates the account and stops, and `devboxes signup --email <email> --code-stdin` on the same computer finishes it. `devboxes signup --github` creates an account for a GitHub account that isn't linked to one yet. `devboxes login --email` asks for the six-digit code that devboxes emails you; outside a terminal it sends the code and stops, and `--code-stdin` finishes the sign-in. `devboxes login` creates no account. Scripts pipe the password into `devboxes login --email <email> --password-stdin`, which asks for your second factor when two-factor authentication is on. `devboxes signup` no longer takes `--name`.
- 4b69edc: Run `devboxes invoke <operation>` in a terminal and it asks for the input field by field, from the schema the API advertises. A field such as `organizationId` or `projectId` offers a choice from the matching list operation; enums, booleans, unions and nullable fields get a choice or a yes/no question, secrets such as keys and tokens are asked with the typed characters hidden, and the optional fields are offered last. The API marks those secret inputs `writeOnly`. `--input @file` and `--input -` work as before; outside a terminal or with `--json`, `devboxes invoke` requires `--input` and otherwise fails with `INPUT_REQUIRED`. In a terminal, `devboxes connect` asks for the Organization unless you pass `--organization`, and for the Provider Account's name unless you pass `--label`; outside a terminal or with `--json`, it requires both flags and otherwise fails with `ORGANIZATION_REQUIRED` or `LABEL_REQUIRED`.
- 4f6cf18: `devboxes machine add` adds this computer as a Runner of an Organization. It asks for the Organization and the machine's name, which starts as the computer's name, registers the machine for its processor through `capacity.register`, and saves the Runner key in a file only the current user can read. In a terminal it then offers to start the Runner. Outside a terminal or with `--json`, `--organization` and `--name` are required. A computer whose saved key still works fails with `MACHINE_ALREADY_ADDED`; when the API refuses the saved key, for example after the machine was removed, the command adds the machine again and replaces the key. `devboxes runner listen` reads the saved key unless `--token-file` names another file, and says to run `devboxes machine add` first when there is no saved key.
- 7aa7d8e: `devboxes runner listen` runs on rootless Docker. Before it starts the first Task, it checks that a container of the Task's image reaches the Runner. When a Task container can't reach the Runner, the Runner stops with `DOCKER_ENGINE_UNSUPPORTED` and names the two Docker settings to turn on.

### Patch Changes

- f534e71: `devboxes machine add` offers only the Organizations you own, because only an owner can add a machine. The list needs at least one Organization your account owns, or the command fails with `ORGANIZATION_NOT_FOUND`. The help text of `devboxes connect` and `devboxes invoke` says when the CLI asks questions in a terminal.

## 0.6.0

### Minor Changes

- `devboxes runner listen` relays each Task's callbacks to the API with the Runner credential, so no token inside a Task container authenticates at the API. The relay listens where the executor reaches `host.docker.internal`, and its key and port persist in the state directory. `--daemon-api` is removed. Runners need Docker Desktop, OrbStack or a native Linux Docker Engine; any other engine, such as Colima or rootless Docker, is refused with `DOCKER_ENGINE_UNSUPPORTED`. The current API requires this version for Runner claims.

### Patch Changes

- `devboxes runner listen` sets `DO_NOT_TRACK=1` on macOS and Windows unless `DO_NOT_TRACK` is already set, so Bun sends no crash reports from a Runner by default.

## 0.5.0

### Minor Changes

- Connect a Provider Account with `devboxes connect`: without a provider ID it offers each provider's browser sign-in and API key, `devboxes connect <providerId>` signs in without prompts, and `--api-key` with `--account` replaces an account's key. A Claude subscription connects by signing in on Anthropic's page and pasting the code at a masked prompt.
- 02b6989: Remove `--vercel` from `devboxes signup` and `devboxes login`. Sign in with GitHub or with email and password.

### Patch Changes

- `devboxes runner listen` runs Claude subscription Runs with the Claude Code build the API assigns, and removes the task directory and executor of a Run that paused at its usage limit.
- Write command output once to a slow pipe. A reader that fell behind received the first 64 KiB twice and could not parse the JSON.

## 0.4.2

### Patch Changes

- fa2cb94: Connect with only `DEVBOXES_TOKEN` set: the CLI sends the delegation token to the `--api` origin, else `DEVBOXES_API_URL`, else `https://api.devboxes.ai`. An empty or malformed `DEVBOXES_TOKEN` fails with `INVALID_DEVBOXES_TOKEN`.

## 0.4.1

### Patch Changes

- Ship the native binary as an executable again. The 0.4.0 native packages stored `bin/devboxes.exe` without execute permission, so the CLI could not start.

## 0.4.0

### Minor Changes

- Discover and invoke the API's application commands with `devboxes commands`, `devboxes describe`, and `devboxes invoke`, and expose the same commands to agents through `devboxes mcp`. Create an account with `devboxes signup`, manage account security with `devboxes auth`, and run registered execution capacity with `devboxes runner listen`. This release removes `dispatch`, `continue`, `status`, `result`, `connect`, `doctor`, `listen`, `credentials`, and `telemetry`.
- a0405c6: Sign up or sign in with GitHub, Vercel, or email and password, complete two-factor sign-in at the prompt, and connect released binaries to https://api.devboxes.ai by default.

### Patch Changes

- 9b409d6: Print the warning that a command result carries, such as the warning for a delegation token without an expiry, on stderr; with `--json`, the warning stays in the result.

## 0.3.6

### Patch Changes

- Allow repository authentication helpers to execute in Docker task containers while keeping credential storage non-executable.

## 0.3.5

### Patch Changes

- Retry transient Windows sharing violations during installer replacement.

## 0.3.4

### Patch Changes

- Validate the Windows launcher with a native executable before publication.

## 0.3.3

### Patch Changes

- Use configured Provider Accounts for shared OpenCode connections. Replace an
  existing Windows installation with the verified download.

## 0.3.2

### Patch Changes

- Install and verify the pinned Docker Compose release before validating the public CLI release.

## 0.3.1

### Patch Changes

- Build the CLI release from a clean environment with the native tools required
  for every supported npm package and binary.

## 0.3.0

### Minor Changes

- 30295c4: Add opt-in CLI error telemetry with `devboxes telemetry enable` and `devboxes telemetry disable`.
- 3134a97: Replace the removed `dispatch --blueprint` option with `dispatch --blueprint-version` so each dispatch selects an exact Blueprint Version.
- a665094: Continue an existing Session with a fresh Run from the CLI or MCP, and load explicitly selected read-only config files without modifying them.
- 1b98bc0: Return the stored structured Run outcome from `status` and `result` instead of reconstructing final output and pull-request details from Session events.

## 0.2.4

### Patch Changes

- Install from npm without lifecycle scripts and keep workspace-only source out of the registry package.

## 0.2.3

### Patch Changes

- Keep the npm binary installer out of workspace source installs and scope native release builders to Devboxes dependencies.

## 0.2.2

### Patch Changes

- Make release validation reliable on cold machines.

## 0.2.1

### Patch Changes

- Install the native Devboxes command through npm and publish checksum-verified direct installers.

## 0.2.0

### Minor Changes

- 60517f5: Separate OpenCode Zen and OpenCode Go credentials and require the v2 runner protocol for dispatch.
- 3e8ca70: Unify terminal sign-in, task dispatch, and runner management in the `devboxes` CLI.

## 0.1.0

### Minor Changes

- 3ed71eb: Initial public release of the Devboxes CLI: `connect` signs a terminal in via
  browser approval (device authorization), `dispatch` starts a run from task
  text or a GitHub issue, `status`/`result` follow it to the final output and
  pull request, and `devboxes mcp` serves the same actions as MCP tools over
  stdio.
