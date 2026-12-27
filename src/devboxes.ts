import { autocomplete, isCancel, password, text } from "@clack/prompts";
import { minimumContextTokens } from "@devboxes/protocol/chat/policy";
import type { JsonValue } from "@devboxes/protocol/json";
import { Option, type Command } from "commander";
import Type from "typebox";
import Value from "typebox/value";

import {
  advertisedCommand,
  asksInTerminal,
  type CommandConnection,
  commandInputSchema,
  CommandError,
  commandList,
  describeCommands,
  invokeCommand,
  httpUrl,
  openInBrowser,
  parseResponse,
  readCommandInput,
  readLocalFiles,
  refuseSecretInCommand,
  readCommandManual,
  unreadableAnswer,
  withUploads,
  writeOutput,
} from "./commands";
import { loadCommandConnection, type LogIn } from "./connection";
import { runDevboxesMcpServer } from "./mcp";
import {
  answered,
  chooseOrganization,
  promptCommandInput,
  promptRefusedFields,
  promptField,
  requireOrganization,
} from "./prompt-input";

const connectStartSchema = Type.Object({
  attemptId: Type.String(),
  userCode: Type.Union([Type.String(), Type.Null()]),
  verificationUrl: Type.String(),
  signsInAs: Type.String(),
  intervalSeconds: Type.Number(),
});
const providersSchema = Type.Array(
  Type.Object({
    id: Type.String(),
    name: Type.String(),
    deviceFlow: Type.Boolean(),
    apiKey: Type.Boolean(),
    plans: Type.Union([Type.String(), Type.Null()]),
    signInName: Type.Union([Type.String(), Type.Null()]),
    unavailable: Type.Union([Type.String(), Type.Null()]),
    asks: Type.Optional(Type.Array(Type.Object({ name: Type.String(), label: Type.String() }))),
  }),
);
const accountSchema = Type.Object({ id: Type.String(), label: Type.String() });
const replacedAccountSchema = Type.Object({
  providerId: Type.String(),
  label: Type.String(),
  authType: Type.String(),
  host: Type.Union([Type.String(), Type.Null()]),
});
const chatPolicySchema = Type.Object({ candidates: Type.Array(Type.Unknown()) });
const savedPolicySchema = Type.Object({
  pausedAccounts: Type.Array(Type.Object({ label: Type.String(), pausedUntil: Type.String() })),
});
const modelsSchema = Type.Array(
  Type.Object({
    accountId: Type.String(),
    modelId: Type.String(),
    name: Type.String(),
    contextTokens: Type.Number(),
    newWork: Type.Optional(Type.Object({ state: Type.String() })),
  }),
);
const connectCompleteSchema = Type.Union([
  Type.Object({ status: Type.Literal("pending"), intervalSeconds: Type.Number() }),
  Type.Object({ status: Type.Literal("failed") }),
  Type.Object({
    status: Type.Literal("completed"),
    accountId: Type.String(),
    label: Type.String(),
  }),
]);

const settleModel = async (account: {
  connection: CommandConnection;
  organizationId: string;
  accountId: string;
  interactive: boolean;
}) => {
  const { connection, organizationId, accountId, interactive } = account;
  const settings = new URL("/settings/chat", connection.origin);
  settings.searchParams.set("organization", organizationId);
  const select = `Select one at ${settings.href} or with devboxes invoke chat.configure-policy.`;
  const call = async (command: string, fields: Record<string, JsonValue> = {}) =>
    (await invokeCommand(connection, { command, input: { organizationId, ...fields } })).data;
  const accountModels = async () =>
    parseResponse(
      modelsSchema,
      await call("model-accounts.models"),
      "model-accounts.models",
    ).filter((model) => model.accountId === accountId);

  const policy = await call("chat.policy")
    .then((data) => parseResponse(chatPolicySchema, data, "chat.policy"))
    .catch((error) => CommandError.from(error));
  if (policy instanceof CommandError)
    return `devboxes couldn't check whether a model is selected: ${policy.message} See ${settings.href}.`;
  if (policy.candidates.length > 0) return undefined;
  const noModel = `No model is selected yet. ${select}`;
  const models = interactive ? await accountModels().catch(() => []) : [];
  if (models.length === 0) return noModel;
  const model = await autocomplete<(typeof models)[number] | null>({
    message: "Which model should work and Chat run on?",
    options: [
      { value: null, label: "Choose later" },
      ...models.map((offered) => ({
        value: offered,
        label: offered.name,
        hint: offered.contextTokens < minimumContextTokens.coding ? "Chat only" : undefined,
      })),
    ],
    validate: (choice) => (choice === undefined ? "Choose a model." : undefined),
    output: process.stderr,
  });
  if (isCancel(model) || model === null) return noModel;
  const { modelId, name } = model;
  const saved = await call("chat.configure-policy", { candidates: [{ accountId, modelId }] })
    .then((data) => parseResponse(savedPolicySchema, data, "chat.configure-policy"))
    .catch((error) => CommandError.from(error));
  if (saved instanceof CommandError) return `${saved.message} ${select}`;
  const [paused] = saved.pausedAccounts;
  if (paused) {
    const reset = new Date(paused.pausedUntil).toLocaleString("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return `${name} is selected. ${paused.label} has used up its limit until ${reset}, so nothing runs on it before then.`;
  }
  const selected = (await accountModels().catch(() => [])).find((one) => one.modelId === modelId);
  switch (selected?.newWork?.state) {
    case "runs":
      return `Work and Chat run on ${name}.`;
    case "chat-only":
      return `Chat runs on ${name}. No model is selected for work yet. ${select}`;
    default:
      return `${name} is selected.`;
  }
};

export const addAccountCommands = (program: Command, logIn: LogIn) => {
  const commands = program
    .command("commands")
    .description(
      "List every application command the API offers your account, with its operation ID, its effect and a one-line summary. Being listed doesn't guarantee a command will accept your call; to read one in detail, use devboxes describe.",
    );
  commands.action(async () => {
    const options = commands.optsWithGlobals<{ api?: string; config?: string; json?: boolean }>();
    const connection = await loadCommandConnection(options, logIn);
    const description = await describeCommands(connection);
    if (options.json) {
      await writeOutput(`${JSON.stringify(commandList(description))}\n`);
    } else {
      for (const operation of description.commands) {
        await writeOutput(
          `${[operation.operationId, operation["x-devboxes"].effect, operation.summary].join(
            "\t",
          )}\n`,
        );
      }
      for (const { operationId, problem } of description.unreadable)
        await writeOutput(
          `${operationId}\tunreadable\t${unreadableAnswer("this command's contract", problem).message}\n`,
        );
    }
  });

  const describe = program
    .command("describe")
    .description(
      "Show one application command's manual: its input schema, its response schema, a line for each way it can fail, and its authority contract, which says who may call it and, for an elevated write, its elevation level.",
    )
    .argument(
      "<operationId>",
      "The command's ID as devboxes commands lists it, for example sessions.list.",
    )
    .addOption(
      new Option("--detail <level>", "full also shows each failure's details schema.").choices([
        "full",
      ]),
    );
  describe.action(async (operationId: string) => {
    const options = describe.optsWithGlobals<{
      api?: string;
      config?: string;
      json?: boolean;
      detail?: "full";
    }>();
    const connection = await loadCommandConnection(options, logIn);
    await writeOutput(
      `${JSON.stringify(
        await readCommandManual(connection, operationId, options.detail === "full"),
        null,
        options.json ? undefined : 2,
      )}\n`,
    );
  });

  const invoke = program
    .command("invoke")
    .description(
      "Run an application command, passing its input as JSON with --input. In a terminal, devboxes asks you one at a time for each required field that --input leaves out, and --input carries any optional field you want to set. devboxes describe <operationId> lists every field of the command, marks which are required, and says what devboxes fills for a field you leave out. When the command refuses because it needs a field devboxes can't fill, such as which Project or which hosts a secret may reach, devboxes asks you for it in a terminal, or first which of several fields to set, and sends the command again with what you typed before. Outside a terminal, or with --json, a command whose input requires no field runs with {}. When the input names a Blueprint, as it does for commands that start or continue work such as sessions.dispatch, devboxes then also asks for that Blueprint's inputs, and for the issue if the Blueprint works on one.\n\nAn elevated write needs a recent sign-in: within the last 5 minutes for a change to access or credentials, and within the last hour for any other. If yours is older, the command refuses with SESSION_NOT_FRESH; sign in again with devboxes login.",
    )
    .argument("<operationId>", "The command's ID as devboxes commands lists it.")
    .option(
      "--input <source>",
      "The input as JSON, @path to read it from a file, or - to read it from stdin. A command that takes a secret, such as a key or a token, reads its input only from a file or stdin.",
    )
    .option(
      "--file <path>",
      "Send a file from this computer with your message, for a command that takes `files`, such as chat.web-post. Repeat it for each file. devboxes uploads them first and adds them to --input's `files`.",
      (path: string, paths: string[]) => [...paths, path],
      [],
    );
  invoke.action(async (operationId: string) => {
    const options = invoke.optsWithGlobals<{
      api?: string;
      config?: string;
      json?: boolean;
      input?: string;
      file: string[];
    }>();
    const connection = await loadCommandConnection(options, logIn);
    const description = await describeCommands(connection);
    const operation = advertisedCommand(description, operationId);
    if (options.input !== undefined) refuseSecretInCommand(operation, options.input);
    const given = options.input === undefined ? {} : await readCommandInput(options.input);
    const localFiles = await readLocalFiles(operation, options.file);
    let result: Awaited<ReturnType<typeof invokeCommand>>;
    if (asksInTerminal(options.json)) {
      const context = { connection, description };
      const input = await promptCommandInput(context, operationId, given);
      result = await invokeCommand(
        {
          ...connection,
          askInputs: async (unresolved) => {
            const values: Record<string, JsonValue> = {};
            for (const { name, source, type, description: about } of unresolved)
              values[name] = await promptField(
                context,
                source === "issue" ? "issue" : `inputs.${name}`,
                { type, description: about },
                {},
              );
            return values;
          },
          askRefusedFields: (refused, body) =>
            promptRefusedFields(context, operationId, refused, body),
        },
        {
          command: operationId,
          input: await withUploads(connection, description, input, localFiles),
        },
        async () => description,
      );
    } else {
      const schema = commandInputSchema(operation);
      if (options.input === undefined && schema && !Value.Check(schema, {}))
        throw new CommandError(
          "INPUT_REQUIRED",
          "Pass the input with --input '<json>', --input @file or --input -, or run the command in a terminal to be asked for it.",
        );
      result = await invokeCommand(
        connection,
        {
          command: operationId,
          input: await withUploads(connection, description, given, localFiles),
        },
        async () => description,
      );
    }
    await writeOutput(`${JSON.stringify(result, null, options.json ? undefined : 2)}\n`);
    if (!options.json && Value.Check(Type.Object({ warning: Type.String() }), result.data))
      process.stderr.write(`Warning: ${result.data.warning}\n`);
  });

  const connect = program
    .command("connect")
    .description(
      "Connect a model account, either by signing in with the model provider or, with --api-key, by entering an API key. Without --account, this creates a new model account. With --account, the new sign-in or key replaces that existing account's credential, and devboxes takes the provider from the account.",
    )
    .argument(
      "[providerId]",
      "The provider's ID, as model-accounts.providers lists it. Without --account, devboxes asks for it in a terminal if you leave it out.",
    )
    .option(
      "--organization <id>",
      "The Organization that gets the model account. In a terminal, devboxes asks for it if you leave it out.",
    )
    .option(
      "--label <label>",
      "A name for the new model account. Leave it out and devboxes names it after its provider, numbered from 2 when another account of the provider has that name. A label another model account already uses is refused.",
    )
    .option(
      "--account <id>",
      "The existing model account whose credential the new sign-in or key should replace. Leave it out to add a new model account instead.",
    )
    .option("--api-key", "Connect with an API key instead of signing in with the provider.");
  connect.action(async (providerId?: string) => {
    const options = connect.optsWithGlobals<{
      api?: string;
      config?: string;
      json?: boolean;
      organization?: string;
      label?: string;
      account?: string;
      apiKey?: boolean;
    }>();
    const connection = await loadCommandConnection(options, logIn);
    const interactive = asksInTerminal(options.json);
    requireOrganization(interactive, options.organization);
    const organizationId =
      options.organization ??
      (
        await chooseOrganization(
          { connection, description: await describeCommands(connection) },
          "model-accounts.add",
          {
            question: "Where does the model account go?",
            deed: "connect a model account",
          },
        )
      ).id;
    const providers = parseResponse(
      providersSchema,
      (
        await invokeCommand(connection, {
          command: "model-accounts.providers",
          input: { organizationId },
        })
      ).data,
      "model-accounts.providers",
    );
    const replaced = options.account
      ? parseResponse(
          replacedAccountSchema,
          (
            await invokeCommand(connection, {
              command: "model-accounts.inspect",
              input: { organizationId, accountId: options.account },
            })
          ).data,
          "model-accounts.inspect",
        )
      : undefined;
    if (replaced && providerId !== undefined && providerId !== replaced.providerId)
      throw new CommandError(
        "PROVIDER_MISMATCH",
        `Model account ${options.account} is an account of ${replaced.providerId}, not of ${providerId}. Leave the provider out: --account names it.`,
      );
    const named = replaced?.providerId ?? providerId;
    const choose = async () => {
      if (named !== undefined) {
        const provider =
          providers.find((entry) => entry.id === named) ??
          (replaced && replaced.host !== null
            ? {
                id: named,
                name: replaced.label,
                deviceFlow: false,
                apiKey: true,
                plans: null,
                signInName: null,
                unavailable: providers[0]?.unavailable ?? null,
              }
            : undefined);
        if (!provider)
          throw new CommandError(
            "PROVIDER_NOT_FOUND",
            `model-accounts.providers has no provider ${named}.`,
          );
        if (!provider.deviceFlow && !provider.apiKey)
          throw new CommandError(
            "PROVIDER_NOT_CONNECTABLE",
            `${provider.name} takes neither a sign-in nor an API key.`,
          );
        if (options.apiKey && !provider.apiKey)
          throw new CommandError(
            "API_KEY_UNSUPPORTED",
            `${provider.name} takes no API key: run devboxes connect ${provider.id} to sign in.`,
          );
        const keepsKey =
          replaced?.authType === "api" && providerId === undefined && provider.apiKey;
        return { provider, signIn: provider.deviceFlow && !options.apiKey && !keepsKey };
      }
      if (!interactive)
        throw new CommandError(
          "PROVIDER_REQUIRED",
          "Name the provider to connect: devboxes connect <providerId>.",
        );
      return answered(
        autocomplete({
          message: "Connect",
          options: [
            ...providers
              .filter((provider) => provider.deviceFlow)
              .map((provider) => ({
                provider,
                signIn: true,
                label: `${provider.signInName ?? provider.name} (browser sign-in)`,
                hint: provider.plans ?? undefined,
              })),
            ...providers
              .filter((provider) => provider.apiKey)
              .map((provider) => ({
                provider,
                signIn: false,
                label: `${provider.name} API key`,
                hint: undefined,
              })),
          ].map(({ provider, signIn, label, hint }) => ({
            value: { provider, signIn },
            label: provider.unavailable === null ? label : `${label}: ${provider.unavailable}`,
            hint,
          })),
          filter: (search, { label, value: { provider } }) =>
            [label, provider.name, provider.id].some((words) =>
              words.toLowerCase().includes(search.toLowerCase()),
            ),
          validate: (choice) => (choice ? undefined : "Choose a provider."),
          output: process.stderr,
        }),
      );
    };
    const { provider, signIn } = await choose();
    if (provider.unavailable !== null)
      throw new CommandError("PROVIDER_UNAVAILABLE", provider.unavailable);
    const label = options.label?.trim();
    const pasted = async (message: string, host?: string | null) => {
      if (!interactive && process.stdin.isTTY)
        throw new CommandError(
          "INPUT_REQUIRED",
          "Pipe the key or code to stdin, or run the command in a terminal with no --json to get a masked prompt.",
        );
      if (host && !interactive && !options.json) process.stderr.write(`The key goes to ${host}.\n`);
      const value = interactive
        ? await answered(
            password({
              message: host ? `${message}, which goes to ${host}` : message,
              output: process.stderr,
            }),
          )
        : (await Bun.stdin.text()).trim();
      return value;
    };
    let accountId: string;
    let connectedLabel: string;
    if (signIn) {
      const started = parseResponse(
        connectStartSchema,
        (
          await invokeCommand(connection, {
            command: "model-accounts.connect-start",
            input: {
              organizationId,
              providerId: provider.id,
              ...(label && { label }),
              ...(options.account && { accountId: options.account }),
            },
          })
        ).data,
        "model-accounts.connect-start",
      );
      const verificationUrl = httpUrl(started.verificationUrl);
      if (!verificationUrl)
        throw new CommandError(
          "INVALID_SIGN_IN_URL",
          "The model-accounts.connect-start response's verificationUrl isn't an HTTP URL, so devboxes doesn't show or open it.",
        );
      process.stderr.write(
        `Open ${verificationUrl.href} to sign in. The page names ${started.signsInAs}, which devboxes signs in as.${started.userCode === null ? "" : ` Your code is ${started.userCode}.`}\n`,
      );
      if (interactive) openInBrowser(verificationUrl);
      const complete = async (code?: string) =>
        parseResponse(
          connectCompleteSchema,
          (
            await invokeCommand(connection, {
              command: "model-accounts.connect-complete",
              input: { organizationId, attemptId: started.attemptId, ...(code && { code }) },
            })
          ).data,
          "model-accounts.connect-complete",
        );
      let result: Awaited<ReturnType<typeof complete>>;
      if (started.userCode === null) {
        result = await complete(await pasted("Paste the code the sign-in page shows"));
      } else {
        let intervalSeconds = started.intervalSeconds;
        do {
          await Bun.sleep(intervalSeconds * 1000);
          result = await complete();
          if (result.status === "pending") intervalSeconds = result.intervalSeconds;
        } while (result.status === "pending");
      }
      if (result.status !== "completed")
        throw new CommandError(
          "MODEL_ACCOUNT_SIGN_IN_FAILED",
          "The provider refused the sign-in. Connect again.",
        );
      accountId = result.accountId;
      connectedLabel = result.label;
    } else {
      const metadata: Record<string, string> = {};
      if (interactive && !replaced)
        for (const { name, label: message } of provider.asks ?? [])
          metadata[name] = await answered(
            text({
              message,
              validate: (value) => (value?.trim() ? undefined : `Enter the ${message}.`),
              output: process.stderr,
            }),
          );
      const auth = {
        type: "api",
        key: await pasted(`Paste the ${provider.name} API key`, replaced?.host),
        ...(Object.keys(metadata).length > 0 && { metadata }),
      };
      const account = parseResponse(
        accountSchema,
        (
          await invokeCommand(
            connection,
            options.account
              ? {
                  command: "model-accounts.update",
                  input: {
                    organizationId,
                    accountId: options.account,
                    ...(label && { label }),
                    auth,
                  },
                }
              : {
                  command: "model-accounts.add",
                  input: { organizationId, providerId: provider.id, ...(label && { label }), auth },
                },
          )
        ).data,
        options.account ? "model-accounts.update" : "model-accounts.add",
      );
      accountId = account.id;
      connectedLabel = account.label;
    }
    await writeOutput(
      options.json
        ? `${JSON.stringify({ status: "completed", accountId })}\n`
        : `Connected ${connectedLabel} as model account ${accountId}.\n`,
    );
    const model = await settleModel({ connection, organizationId, accountId, interactive });
    if (model) process.stderr.write(`${model}\n`);
  });

  const mcp = program
    .command("mcp")
    .description(
      "Offer devboxes to a coding agent on this computer, over stdio, as two MCP tools: devboxes_describe and devboxes_invoke, with the same descriptions Chat's versions have. The agent acts with the full authority of the account signed in to the config file, so it can do anything you can.",
    );
  mcp.action(async () => {
    const options = mcp.optsWithGlobals<{ api?: string; config?: string }>();
    await runDevboxesMcpServer(() => loadCommandConnection({ ...options, json: true }));
  });
};
