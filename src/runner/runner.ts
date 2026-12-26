import { hostname } from "node:os";
import { join } from "node:path";

import { confirm, password } from "@clack/prompts";
import { platformConfigHome } from "@firops/connections/local/config";
import { writeSecretFile } from "@firops/connections/local/secret-file";
import { type Command, InvalidArgumentError } from "commander";
import Type from "typebox";

import {
  apiOrigin,
  asksInTerminal,
  CommandError,
  describeCommands,
  invokeCommand,
  parseResponse,
  requestJson,
  writeOutput,
} from "../commands";
import { loadAccountContext, loadCommandConnection, type LogIn } from "../connection";
import { answered, chooseOrganization, requireOrganization } from "../prompt-input";
import { listen } from "./listen";

const runnerDirectory = () => join(platformConfigHome(), "devboxes", "runner");
const savedTokenFile = () => join(runnerDirectory(), "token");

const registeredSchema = Type.Object({
  runner: Type.Object({ id: Type.String(), name: Type.String() }),
  token: Type.String({ minLength: 1 }),
  projects: Type.Array(Type.Object({ id: Type.String(), name: Type.String() })),
});

const keyWorks = async (origin: string, token: string) => {
  try {
    await requestJson({ origin, token }, "/api/internal/execution/runners/identify", {});
    return true;
  } catch (error) {
    if (error instanceof CommandError && [401, 403].includes(error.options.status ?? 0))
      return false;
    throw error;
  }
};

const listenOrigin = async (options: { api?: string; config?: string }) =>
  options.api
    ? apiOrigin(options.api)
    : apiOrigin((await loadAccountContext(options)).config.apiBaseUrl);

const savedKeyRefused = async (origin: string, tokenFile: string) =>
  !(await Bun.file(tokenFile)
    .text()
    .then((key) => keyWorks(origin, key.trim()))
    .catch(() => true));

const saveRegisteredKey = async (origin: string, tokenFile: string, question: string | null) => {
  const pasted = question
    ? await answered(password({ message: question, output: process.stderr }))
    : process.stdin.isTTY
      ? ""
      : await new Response(Bun.stdin.stream()).text();
  const token = pasted.trim();
  if (token === "" && !question)
    throw new CommandError(
      "RUNNER_NOT_ADDED",
      "This computer isn't a Runner yet. Register one in the dashboard and pipe its key to devboxes runner listen, or run devboxes runner add.",
    );
  if (token === "" || !(await keyWorks(origin, token)))
    throw new CommandError(
      "RUNNER_KEY_REFUSED",
      "devboxes doesn't accept this Runner key. Run devboxes runner listen again and paste the whole key. If you no longer have it, register the computer again under Settings > Runners.",
    );
  await writeSecretFile({ path: tokenFile, contents: `${token}\n`, tmpPrefix: "token." });
};

const runRunner = async (
  args: string[],
  options: {
    api?: string;
    config?: string;
    tokenFile: string;
    stateDirectory: string;
    cpus?: number;
    memory?: number;
  },
) => {
  if (
    (process.platform === "darwin" || process.platform === "win32") &&
    process.env.DO_NOT_TRACK === undefined
  ) {
    const argv = [
      process.execPath,
      ...process.execArgv,
      ...(Bun.isStandaloneExecutable ? [] : process.argv.slice(1, 2)),
      ...args,
    ];
    const env = { ...process.env, DO_NOT_TRACK: "1" };
    if (process.platform === "darwin") {
      if (!process.execve) throw new Error("The Runner needs process.execve on macOS.");
      process.execve(process.execPath, argv, env);
    }
    const listener = Bun.spawn(argv, { env, stdio: ["inherit", "inherit", "inherit"] });
    process.on("SIGINT", () => {});
    process.exit(await listener.exited);
  }
  await listen({
    apiOrigin: await listenOrigin(options),
    tokenFile: options.tokenFile,
    stateDirectory: options.stateDirectory,
    cpus: options.cpus,
    memoryGiB: options.memory,
  });
  process.exit(0);
};

const positiveNumber = (value: string) => {
  const number = Number(value);
  if (!(number > 0)) throw new InvalidArgumentError("Give a number above 0.");
  return number;
};

export const addRunnerCommands = (program: Command, logIn: LogIn) => {
  const runner = program
    .command("runner")
    .description(
      "Run this computer as a Runner, a machine of your own that runs your work instead of devboxes' managed machines. Register it with devboxes runner add or in the dashboard, then start it with devboxes runner listen.",
    );
  const command = runner
    .command("listen")
    .description(
      "Start this computer working as a Runner. It runs in the foreground until you stop it. Each piece of work the Runner claims runs in its own Docker container, and listen keeps telling devboxes how each one is doing: running, finished with its result, or gone.\n\nOnce a container's work has ended, listen deletes the container and its folder. Stopping listen doesn't stop the work: the containers keep running, and listen picks them up again the next time it starts.\n\nContainers send their callbacks to the relay, a local endpoint that listen runs. The relay forwards them to devboxes signed with the Runner's key, so the key never enters a container. For the same reason, listen won't start if the key file or the state files belong to another user, or if anyone else can read or write them.\n\nRegister the computer with devboxes runner add, or in the dashboard and paste the key when listen asks for it. In a terminal, listen also asks once devboxes no longer accepts the saved key.",
    )
    .option(
      "--token-file <path>",
      "The Runner's key file. By default it's devboxes/runner/token in the config folder, where devboxes runner add saves it. Without that file, listen asks for the key of a Runner registered in the dashboard, or reads it from stdin, checks it with devboxes and saves it there. The file must belong to you and be readable by nobody else (mode 0600; on Windows, its access-control list decides).",
    )
    .option(
      "--state-directory <path>",
      "The Runner's state directory, which holds the relay's signing key. By default it's devboxes/runner in the config folder. It must belong to you and be accessible to nobody else (mode 0700; on Windows, its access-control list decides).",
      runnerDirectory(),
    )
    .option(
      "--cpus <count>",
      "The most CPUs devboxes may use on this machine. By default, it uses all the CPUs Docker reports.",
      positiveNumber,
    )
    .option(
      "--memory <GiB>",
      "The most memory, in GiB, that devboxes may use on this machine. By default, it uses all the memory Docker reports.",
      positiveNumber,
    );
  command.action(async () => {
    const options = command.optsWithGlobals<{
      api?: string;
      config?: string;
      json?: boolean;
      tokenFile?: string;
      stateDirectory: string;
      cpus?: number;
      memory?: number;
    }>();
    const tokenFile = options.tokenFile ?? savedTokenFile();
    if (options.tokenFile === undefined) {
      const origin = await listenOrigin(options);
      const asks = asksInTerminal(options.json);
      if (!(await Bun.file(tokenFile).exists()))
        await saveRegisteredKey(origin, tokenFile, asks ? "Paste the Runner key" : null);
      else if (await savedKeyRefused(origin, tokenFile)) {
        if (!asks)
          throw new CommandError(
            "RUNNER_KEY_REFUSED",
            `devboxes no longer accepts the Runner key saved in ${tokenFile}. The Runner was removed, or the account that added it lost its access. Register this computer again under Settings > Runners, run devboxes runner listen in a terminal and paste the new key. Then choose the new Runner in its Projects.`,
          );
        await saveRegisteredKey(
          origin,
          tokenFile,
          "devboxes no longer accepts the saved key. Paste the new one:",
        );
      }
    }
    await runRunner(process.argv.slice(2), { ...options, tokenFile });
  });

  const add = runner
    .command("add")
    .description(
      "Register this computer as a Runner. It saves the Runner's key as devboxes/runner/token in the config folder, where devboxes runner listen will find it. You need to be an owner or admin and to have signed in within the last 5 minutes; in a terminal, devboxes asks you to sign in again if you haven't.",
    )
    .option(
      "--organization <id>",
      "The Organization whose work the Runner will run. In a terminal, devboxes asks for it if you leave it out.",
    )
    .option("--name <name>", "A name for the Runner. Leave it out to name it after this computer.");
  add.action(async () => {
    const options = add.optsWithGlobals<{
      api?: string;
      config?: string;
      json?: boolean;
      organization?: string;
      name?: string;
    }>();
    const tokenFile = savedTokenFile();
    const interactive = asksInTerminal(options.json);
    requireOrganization(interactive, options.organization);
    const connection = await loadCommandConnection(options, logIn);
    if (await Bun.file(tokenFile).exists()) {
      if (await keyWorks(connection.origin, (await Bun.file(tokenFile).text()).trim()))
        throw new CommandError(
          "RUNNER_ALREADY_ADDED",
          `This computer is already a devboxes Runner. Its key is in ${tokenFile}. Run devboxes runner listen to start it.`,
        );
      process.stderr.write(
        `The key saved in ${tokenFile} no longer works, so devboxes is adding this Runner again.\n`,
      );
    }
    const description = await describeCommands(connection);
    const organization = await chooseOrganization(
      { connection, description },
      "runners.add",
      { question: "Whose work should this Runner run?", deed: "add a Runner" },
      options.organization,
    );
    const {
      runner: added,
      token,
      projects,
    } = parseResponse(
      registeredSchema,
      (
        await invokeCommand(
          connection,
          {
            command: "runners.add",
            input: { organizationId: organization.id, name: options.name?.trim() || hostname() },
          },
          async () => description,
        )
      ).data,
      "runners.add",
    );
    await writeSecretFile({ path: tokenFile, contents: `${token}\n`, tmpPrefix: "token." });
    if (options.json) {
      await writeOutput(`${JSON.stringify({ runner: added, tokenFile, projects })}\n`);
      return;
    }
    await writeOutput(
      `Added ${added.name} to ${organization.name}. The Runner's key is saved in ${tokenFile}, and only your user account can read it.\n`,
    );
    if (projects.length > 0) await writeOutput("Once it's running, your Projects run on it.\n");
    const start =
      interactive && (await confirm({ message: "Start this Runner now?", output: process.stderr }));
    if (start !== true) {
      await writeOutput("Start it later with: devboxes runner listen\n");
      return;
    }
    await runRunner(["--api", connection.origin, "runner", "listen"], {
      api: connection.origin,
      tokenFile,
      stateDirectory: runnerDirectory(),
    });
  });
};
