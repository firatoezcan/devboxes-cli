import { basename } from "node:path";

import { betterFetch } from "@better-fetch/fetch";
import {
  approvedHeldWrite,
  type CatalogCommand,
  catalogCommands,
  commandDocumentSchema,
} from "@devboxes/protocol/command-catalog";
import { JsonValueSchema, type JsonValue } from "@devboxes/protocol/json";
import { dayAndNamedTime } from "@devboxes/protocol/named-time";
import { redactedSecret, secretRedactingReviver } from "@devboxes/protocol/secret-redaction";
import { describeErrors } from "@devboxes/protocol/validation-errors";
import { defaultTextMapGetter, ROOT_CONTEXT, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { EventSourceParserStream } from "eventsource-parser/stream";
import Type, { type Static, type TObject, type TSchema } from "typebox";
import Value from "typebox/value";

import { cliUserAgent } from "./api";

export type CommandConnection = {
  origin: string;
  token: string;
  delegation?: true;
  organizationId?: string;
  headers?: Record<string, string>;
  saveToken?: (token: string) => Promise<void>;
  signInAgain?: () => Promise<string>;
  askInputs?: (
    unresolved: Static<typeof askableInputsSchema>["inputs"],
  ) => Promise<Record<string, JsonValue>>;
  askRefusedFields?: (
    refused: RefusedFields,
    body: Record<string, JsonValue>,
  ) => Promise<Record<string, JsonValue> | undefined>;
};

const scalar = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);

const fieldSchema = Type.Cyclic(
  {
    Field: Type.Object({
      type: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
      description: Type.Optional(Type.String()),
      maxLength: Type.Optional(Type.Number()),
      writeOnly: Type.Optional(Type.Boolean()),
      properties: Type.Optional(Type.Record(Type.String(), Type.Ref("Field"))),
      required: Type.Optional(Type.Array(Type.String())),
      patternProperties: Type.Optional(Type.Record(Type.String(), Type.Ref("Field"))),
      items: Type.Optional(Type.Ref("Field")),
      anyOf: Type.Optional(Type.Array(Type.Ref("Field"))),
      enum: Type.Optional(Type.Array(scalar)),
      const: Type.Optional(scalar),
    }),
  },
  "Field",
);
export type Field = Static<typeof fieldSchema>;
const requestSchema = Type.Object({
  content: Type.Object({ "application/json": Type.Object({ schema: fieldSchema }) }),
});

export const commandInputSchema = (operation: CatalogCommand): Field | undefined => {
  if (operation.requestBody === undefined) return undefined;
  if (!Value.Check(requestSchema, operation.requestBody))
    throw unreadableAnswer(
      `the input schema of ${operation.operationId}`,
      describeErrors(requestSchema, operation.requestBody),
    );
  return operation.requestBody.content["application/json"].schema;
};

export const commandObjectInputSchema = Type.Record(Type.String(), JsonValueSchema);

export const failureSchema = Type.Object({
  code: Type.String(),
  message: Type.String(),
  details: Type.Optional(JsonValueSchema),
});
const errorSchema = Type.Object({ error: failureSchema });
const refusedFieldSchema = Type.Object({
  field: Type.String(),
  choices: Type.Array(
    Type.Object({
      value: Type.String(),
      name: Type.String(),
      description: Type.Optional(Type.String()),
    }),
    { minItems: 1 },
  ),
});
const refusedFieldSetSchema = Type.Object({
  fields: Type.Array(Type.String(), { minItems: 1 }),
  pick: Type.Union([Type.Literal("one"), Type.Literal("some")]),
});
const refusedFieldsSchema = Type.Union([refusedFieldSchema, refusedFieldSetSchema]);
export type RefusedFields = Static<typeof refusedFieldsSchema>;
const askableInputsSchema = Type.Object({
  inputs: Type.Array(
    Type.Object({
      name: Type.String(),
      source: Type.Union([Type.Literal("dispatch"), Type.Literal("issue")]),
      type: Type.Union([Type.Literal("string"), Type.Literal("number"), Type.Literal("boolean")]),
      description: Type.Optional(Type.String()),
    }),
  ),
});
const inputsBodySchema = Type.Object({
  inputs: Type.Optional(Type.Record(Type.String(), JsonValueSchema)),
});
const systemErrorSchema = Type.Object({ code: Type.String() });
const failedFetchSchema = Type.Object({ path: Type.String({ pattern: "^https?://" }) });
const dockerAnswerSchema = Type.Object({ statusCode: Type.Number() });

export const reasonOf = (cause: Error) => {
  const said = cause.message.trim() || cause.name;
  if (cause instanceof CommandError) return said;
  if (Value.Check(dockerAnswerSchema, cause)) return `Docker answered ${said}`;
  const reason =
    Value.Check(systemErrorSchema, cause) && !said.includes(cause.code)
      ? `${cause.code}: ${said}`
      : said;
  return Value.Check(failedFetchSchema, cause)
    ? `${reason} (${new URL(cause.path).origin})`
    : reason;
};
export type CommandDescription = {
  commands: CatalogCommand[];
  unreadable: { operationId: string; problem: string }[];
};
type RequestCorrelation = { traceId: string | null; requestId: string | null };
type CommandResponse = {
  status: number;
  data: JsonValue;
} & RequestCorrelation;

const namedAccount = Type.Object({ accountId: Type.String(), label: Type.String() });
const pausedAccounts = Type.Object({
  account: Type.Optional(namedAccount),
  accounts: Type.Optional(Type.Array(namedAccount)),
});

const heldRunner = Type.Object({ heldUntil: Type.String({ format: "date-time" }) });
const planWindow = Type.Union([
  Type.Object({ renewsAt: Type.String({ format: "date-time" }) }),
  Type.Object({ endsAt: Type.String({ format: "date-time" }) }),
]);

export const localTime = (at: string) =>
  new Date(at).toLocaleTimeString("en-GB", { timeStyle: "short" });

const onThisComputersClock = (message: string, details: JsonValue | undefined) => {
  if (Value.Check(heldRunner, details))
    return message.replace(details.heldUntil, localTime(details.heldUntil));
  if (!Value.Check(planWindow, details)) return message;
  const at = new Date("renewsAt" in details ? details.renewsAt : details.endsAt);
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return message.replace(dayAndNamedTime(at, null), dayAndNamedTime(at, timeZone));
};

export class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly options: {
      status?: number;
      details?: JsonValue;
      correlation?: RequestCorrelation;
    } = {},
  ) {
    super(message);
    this.name = "CommandError";
  }

  static from(cause: unknown) {
    if (cause instanceof CommandError) return cause;
    if (!(cause instanceof Error)) return new CommandError("COMMAND_FAILED", String(cause));
    const reason = reasonOf(cause);
    return new CommandError(
      "COMMAND_FAILED",
      Value.Check(systemErrorSchema, cause) || reason.includes(cause.name)
        ? reason
        : `${cause.name}: ${reason}`,
    );
  }

  get retryable() {
    return this.code === "CONCURRENT_MODIFICATION";
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        details: this.options.details,
        retryable: this.retryable,
      },
      status: this.options.status,
      ...this.options.correlation,
    };
  }

  toString() {
    const qualifiers = [
      ...(this.options.status === undefined ? [] : [`HTTP ${this.options.status}`]),
      ...(this.retryable ? ["retryable"] : []),
    ];
    const { details } = this.options;
    const message = onThisComputersClock(this.message, details);
    const lines = [
      `${this.code}${qualifiers.length ? ` (${qualifiers.join(", ")})` : ""}: ${message}`,
    ];
    if (this.code === "MODEL_ACCOUNT_PAUSED" && Value.Check(pausedAccounts, details)) {
      const named = ({ accountId, label }: Static<typeof namedAccount>) =>
        `${label} (${accountId})`;
      if (details.account) lines.push(`Paused account: ${named(details.account)}`);
      if (details.accounts?.length)
        lines.push(`Other accounts for this model: ${details.accounts.map(named).join(", ")}`);
    }
    return lines.join("\n");
  }
}

const w3cTraceContext = new W3CTraceContextPropagator();

const callerTrace = w3cTraceContext.extract(
  ROOT_CONTEXT,
  { traceparent: process.env.TRACEPARENT },
  defaultTextMapGetter,
);

export const injectCallerTrace = (headers: Headers) =>
  w3cTraceContext.inject(callerTrace, headers, {
    set: (carrier, key, value) => carrier.set(key, value),
  });

export const apiOrigin = (value: string, identity: "account" | "scoped" = "scoped"): string => {
  const url = URL.parse(value);
  const local =
    url !== null &&
    (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      (identity === "scoped" && url.hostname === "host.docker.internal"));
  if (
    url === null ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", "/api", "/api/"].includes(url.pathname)
  ) {
    throw new CommandError(
      "INVALID_API_URL",
      "Use an HTTPS API origin, optionally ending in /api, without credentials, query, or fragment. Local HTTP is allowed for development.",
    );
  }
  return url.origin;
};

export const credentialSafeJson = (
  text: string,
  secrets: readonly (string | undefined)[],
  redactAuthTokens = false,
): JsonValue => {
  if (!text) return null;
  const redact = secretRedactingReviver(secrets.filter((secret) => secret !== undefined));
  return JSON.parse(text, (key: string, value: JsonValue) =>
    redactAuthTokens && key === "token" && Value.Check(Type.String({ minLength: 1 }), value)
      ? redactedSecret
      : redact(key, value),
  );
};

export const installCurrentCli = "Install the current CLI from https://devboxes.ai/install.";

export const unreadableAnswer = (
  answer: string,
  problems: string,
  correlation?: RequestCorrelation,
) =>
  new CommandError(
    "INVALID_RESPONSE",
    `This devboxes CLI can't read ${answer} (${problems}). ${installCurrentCli}`,
    { correlation },
  );

export const parseResponse = <Schema extends TSchema>(
  schema: Schema,
  data: JsonValue,
  endpoint: string,
): Static<Schema> => {
  if (Value.Check(schema, data)) return data;
  throw unreadableAnswer(`the ${endpoint} response`, describeErrors(schema, data));
};

export const requestJson = async (
  connection: CommandConnection,
  path: string,
  body?: JsonValue,
): Promise<CommandResponse> => {
  const headers = new Headers({
    ...connection.headers,
    Accept: "application/json",
    "User-Agent": cliUserAgent,
  });
  injectCallerTrace(headers);
  let traceId: string | null = null;
  let requestId: string | null = null;
  let result: CommandResponse | undefined;
  const { error } = await betterFetch<JsonValue>(path, {
    baseURL: connection.origin,
    method: body === undefined ? "GET" : "POST",
    body,
    auth: { type: "Bearer", token: connection.token },
    headers,
    redirect: "error",
    jsonParser: (text) => credentialSafeJson(text, [connection.token]),
    onResponse: async ({ response }) => {
      const replaced = response.headers.get("set-auth-token");
      if (replaced && connection.saveToken) await connection.saveToken(replaced);
      traceId =
        trace.getSpanContext(
          w3cTraceContext.extract(
            ROOT_CONTEXT,
            { traceparent: response.headers.get("traceresponse") ?? undefined },
            defaultTextMapGetter,
          ),
        )?.traceId ?? null;
      requestId = response.headers.get("x-request-id");
    },
    onSuccess: ({ data, response }) => {
      result = { status: response.status, data, traceId, requestId };
    },
  });
  if (result) return result;
  const correlation = { traceId, requestId };
  if (!error)
    throw unreadableAnswer(`the ${path} response`, "it holds no command result", correlation);
  if (Value.Check(errorSchema, error)) {
    if (error.error.code === "SESSION_NOT_FRESH" && connection.signInAgain)
      return requestJson(
        { ...connection, token: await connection.signInAgain(), signInAgain: undefined },
        path,
        body,
      );
    if (
      connection.askRefusedFields &&
      Value.Check(refusedFieldsSchema, error.error.details) &&
      Value.Check(commandObjectInputSchema, body) &&
      ("field" in error.error.details
        ? [error.error.details.field]
        : error.error.details.fields
      ).every((field) => !(field in body))
    ) {
      const answers = await connection.askRefusedFields(error.error.details, body);
      if (answers !== undefined) return requestJson(connection, path, { ...body, ...answers });
    }
    if (
      (error.error.code === "BLUEPRINT_INPUT_MISSING" ||
        error.error.code === "BLUEPRINT_INPUT_TYPE") &&
      connection.askInputs &&
      Value.Check(askableInputsSchema, error.error.details) &&
      Value.Check(inputsBodySchema, body)
    ) {
      const unresolved = error.error.details.inputs;
      const answers = await connection.askInputs(unresolved);
      const inputs = { ...body.inputs };
      let issue: JsonValue | undefined;
      for (const { name, source } of unresolved) {
        if (source === "issue") issue = answers[name] ?? null;
        else inputs[name] = answers[name] ?? null;
      }
      return requestJson({ ...connection, askInputs: undefined }, path, {
        ...body,
        inputs,
        ...(issue !== undefined && { issue }),
      });
    }
  }
  throw refusalOf(error, correlation);
};

const refusalOf = (
  error: { status: number },
  correlation: { traceId: string | null; requestId: string | null },
) =>
  Value.Check(errorSchema, error)
    ? new CommandError(error.error.code, error.error.message, {
        status: error.status,
        details: error.error.details,
        correlation,
      })
    : new CommandError(
        "HTTP_ERROR",
        `The API returned HTTP ${error.status} without a command error.`,
        { status: error.status, correlation },
      );

export const readServerEvents = async (
  connection: CommandConnection,
  path: string,
  onEvent: (event: string | undefined) => void,
) => {
  const { error } = await betterFetch<JsonValue>(path, {
    baseURL: connection.origin,
    method: "GET",
    auth: { type: "Bearer", token: connection.token },
    headers: new Headers({
      ...connection.headers,
      Accept: "text/event-stream",
      "User-Agent": cliUserAgent,
    }),
    redirect: "error",
    jsonParser: (text) => credentialSafeJson(text, [connection.token]),
    onResponse: async ({ response }) => {
      if (!response.ok || !response.body) return;
      for await (const { event } of response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream()))
        onEvent(event);
      return new Response(null, { status: 204 });
    },
  });
  if (error) throw refusalOf(error, { traceId: null, requestId: null });
};

export const asksInTerminal = (json: boolean | undefined) =>
  !json && process.stdin.isTTY && process.stderr.isTTY;

export const httpUrl = (value: string) => {
  const url = URL.parse(value);
  return url && ["http:", "https:"].includes(url.protocol) ? url : null;
};

export const openInBrowser = (url: URL) => {
  try {
    Bun.spawn(
      process.platform === "darwin"
        ? ["open", url.href]
        : process.platform === "win32"
          ? ["rundll32", "url.dll,FileProtocolHandler", url.href]
          : ["xdg-open", url.href],
      { stdio: ["ignore", "ignore", "ignore"] },
    ).unref();
  } catch (error) {
    process.stderr.write(
      `devboxes could not open a browser: ${String(error)}\nOpen the URL above in a browser.\n`,
    );
  }
};

export const writeOutput = (text: string) =>
  new Promise<void>((resolve, reject) =>
    process.stdout.write(Buffer.from(text), (error) => (error ? reject(error) : resolve())),
  );

const takesSecret = (field: Field): boolean =>
  field.writeOnly === true ||
  [
    ...Object.values(field.properties ?? {}),
    ...Object.values(field.patternProperties ?? {}),
    ...(field.anyOf ?? []),
    ...(field.items ? [field.items] : []),
  ].some(takesSecret);

export const refuseSecretInCommand = (operation: CatalogCommand, source: string) => {
  const schema = commandInputSchema(operation);
  if (source === "-" || source.startsWith("@") || !schema || !takesSecret(schema)) return;
  throw new CommandError(
    "INVALID_INPUT_SOURCE",
    `${operation.operationId} takes a secret, so use --input @file or --input -. Keep credentials out of command arguments.`,
  );
};

export const readCommandInput = async (source: string): Promise<JsonValue> => {
  let text: string;
  if (source === "-") {
    if (process.stdin.isTTY)
      throw new CommandError("INPUT_REQUIRED", "Pipe JSON to stdin or use --input @file.");
    text = await Bun.stdin.text();
  } else if (source.startsWith("@") && source.length > 1) {
    const file = Bun.file(source.slice(1));
    if (!(await file.exists()))
      throw new CommandError("INPUT_FILE_NOT_FOUND", "The --input file does not exist.");
    text = await file.text();
  } else text = source;
  let unparsed = "";
  try {
    return JSON.parse(text);
  } catch (error) {
    unparsed = String(error);
  }
  throw new CommandError(
    "INVALID_INPUT_JSON",
    `The command input is not valid JSON. ${unparsed} --input takes the JSON itself, @file for a file or - for stdin.`,
  );
};

export const describeCommands = async (
  connection: CommandConnection,
): Promise<CommandDescription> => {
  const response = await requestJson(connection, "/api/openapi/json");
  const document = response.data;
  if (!Value.Check(commandDocumentSchema, document))
    throw unreadableAnswer("the command list", describeErrors(commandDocumentSchema, document));
  return catalogCommands(document);
};

const manualSchema = Type.Record(Type.String(), JsonValueSchema);

export const readCommandManual = async (
  connection: CommandConnection,
  command: string,
  full: boolean,
) => {
  const query = new URLSearchParams({ command, ...(full && { detail: "full" }) });
  const manual = (await requestJson(connection, `/api/openapi/json?${query}`)).data;
  if (!Value.Check(manualSchema, manual))
    throw unreadableAnswer(`the ${command} manual`, describeErrors(manualSchema, manual));
  return manual;
};

export const commandList = ({ commands, unreadable }: CommandDescription) => ({
  commands: commands.map((operation) => ({
    operationId: operation.operationId,
    effect: operation["x-devboxes"].effect,
    summary: operation.summary,
  })),
  ...(unreadable.length > 0 && {
    unreadable: unreadable.map(({ operationId, problem }) => ({
      operationId,
      notice: unreadableAnswer("this command's contract", problem).message,
    })),
  }),
});

export const advertisedCommand = (
  { commands, unreadable }: CommandDescription,
  command: string,
) => {
  const unread = unreadable.find((candidate) => candidate.operationId === command);
  if (unread) throw unreadableAnswer(`the ${command} contract`, unread.problem);
  const operation = commands.find((candidate) => candidate.operationId === command);
  if (!operation) {
    throw new CommandError(
      "UNKNOWN_COMMAND",
      "This operation is not advertised by the configured API. Use devboxes commands to discover available operations.",
    );
  }
  return operation;
};

export const invokeCommand = async (
  connection: CommandConnection,
  invocation: { command: string; input: JsonValue },
  readCommands = describeCommands,
): Promise<CommandResponse> => {
  const operation = advertisedCommand(await readCommands(connection), invocation.command);
  let input = invocation.input;
  if (
    connection.organizationId &&
    commandInputSchema(operation)?.properties?.organizationId &&
    Value.Check(commandObjectInputSchema, input)
  ) {
    input = { ...input, organizationId: connection.organizationId };
  }
  return requestJson(connection, operation.path, input);
};

const attachedFileSchema = Type.Object({
  data: Type.Object({
    attachment: Type.Object({
      name: Type.Union([Type.String(), Type.Null()]),
      mimeType: Type.String(),
      size: Type.Integer(),
      content: Type.String(),
    }),
  }),
});

export const attachedFile = <Response>(response: Response) => {
  if (!Value.Check(attachedFileSchema, response)) return null;
  const { content, ...file } = response.data.attachment;
  return { response: { ...response, data: { ...response.data, attachment: file } }, file, content };
};

export const readLocalFiles = async (operation: CatalogCommand, paths: string[]) => {
  if (paths.length > 0 && !commandInputSchema(operation)?.properties?.files)
    throw new CommandError("INVALID_USAGE", `${operation.operationId} takes no --file.`);
  return Promise.all(
    paths.map(async (path) => {
      const file = Bun.file(path);
      if (!(await file.exists()))
        throw new CommandError("FILE_NOT_FOUND", `There is no file at ${path}.`);
      return {
        name: basename(path),
        content: Buffer.from(await file.arrayBuffer()).toString("base64"),
      };
    }),
  );
};

const uploadedSchema = Type.Object({ id: Type.String() });

const messageFilesSchema = Type.Object({
  organizationId: Type.Optional(Type.String()),
  files: Type.Optional(Type.Array(Type.String())),
});

export const withUploads = async (
  connection: CommandConnection,
  description: CommandDescription,
  input: JsonValue,
  files: Awaited<ReturnType<typeof readLocalFiles>>,
): Promise<JsonValue> => {
  if (files.length === 0 || !Value.Check(commandObjectInputSchema, input)) return input;
  if (!Value.Check(messageFilesSchema, input))
    throw new CommandError(
      "INVALID_INPUT",
      `The input is invalid: ${describeErrors(messageFilesSchema, input)}.`,
    );
  const ids: string[] = [];
  for (const file of files) {
    const { data } = await invokeCommand(
      connection,
      {
        command: "chat.web-upload",
        input: { ...(input.organizationId && { organizationId: input.organizationId }), ...file },
      },
      async () => description,
    );
    if (!Value.Check(uploadedSchema, data))
      throw unreadableAnswer(`the upload of ${file.name}`, describeErrors(uploadedSchema, data));
    ids.push(data.id);
  }
  return { ...input, files: [...(input.files ?? []), ...ids] };
};

export const commandTool = <Input extends TObject, Result>(
  name: string,
  description: string,
  input: Input,
  run: (input: Static<Input>) => Promise<Result>,
) => ({
  name,
  description,
  input,
  run: async <Submitted>(submitted: Submitted) => {
    try {
      if (!Value.Check(input, submitted))
        throw new CommandError(
          "INVALID_INPUT",
          `The ${name} input is invalid: ${describeErrors(input, submitted)}.`,
        );
      return { isError: false, result: await run(submitted) };
    } catch (error) {
      return { isError: true, result: CommandError.from(error).toJSON() };
    }
  },
});

export const devboxesCommandTools = (
  connection: CommandConnection,
  readCommands = describeCommands,
) => ({
  describe: commandTool(
    "devboxes_describe",
    "Look up devboxes application commands before you use one. Without `command`, it lists devboxes' commands, each with its `operationId`, its `effect` (read or write) and a one-line `summary`. With an exact command ID, it returns that command's manual: its input and response schemas, a line for each way it can fail, who may call it and, for an elevated write, its elevation level and `approverRoles`, the roles whose Members can approve it. With `detail: \"full\"`, the manual also gives each failure's details schema. Describe a command before you first call it with devboxes_invoke, because its description carries the rules for using it. Being listed doesn't promise a call will succeed: a command can still refuse you because of your role, the Chat policy or a stale sign-in.",
    Type.Object({
      command: Type.Optional(Type.String({ minLength: 1 })),
      detail: Type.Optional(Type.Literal("full")),
    }),
    async ({ command, detail }) => {
      if (command !== undefined) return readCommandManual(connection, command, detail === "full");
      if (detail !== undefined)
        throw new CommandError("INVALID_INPUT", "detail goes only beside command.");
      return commandList(await readCommands(connection));
    },
  ),
  invoke: commandTool(
    "devboxes_invoke",
    "Run a devboxes application command. Pass `command`, its operation ID, and `input`, a JSON object written into the call itself, never a path to a local file; devboxes checks it against the command's schema. You get back the command's own response. When a command refuses, the answer looks like `{ error: { code, message, details, retryable }, status }`, for example with the code ROLE_REQUIRED, and the code and details tell you what went wrong.\n\nCommands that start work (sessions.dispatch, sessions.continue, sessions.input, review.request and schedules.run) answer as soon as the work is admitted, with what started, such as its `sessionUrl`. The result comes later, as finishedWork in a later turn or through sessions.inspect, so never report admitted work as done.\n\nFrom Chat, an elevated write doesn't run straight away. The call refuses with ELEVATION_REQUIRED, and `details.elevation` holds `{ requestId, approvalUrl }`. Tell the person the change is waiting for approval, say who can approve it (the roles in the command's approverRoles, which devboxes_describe shows) and link approvalUrl. Only a Member with one of those roles approves it (for a direct conversation, only that conversation's person). " +
      approvedHeldWrite +
      "\n\nDescribe a command with devboxes_describe before you first invoke it.",
    Type.Object({
      command: Type.String({ minLength: 1 }),
      input: Type.Unsafe<JsonValue>({}),
    }),
    (invocation) => invokeCommand(connection, invocation, readCommands),
  ),
});
