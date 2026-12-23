import {
  autocomplete,
  confirm,
  isCancel,
  multiline,
  multiselect,
  password,
  select,
  text,
} from "@clack/prompts";
import type { JsonValue } from "@devboxes/protocol/json";
import { describeErrors } from "@devboxes/protocol/validation-errors";
import Type from "typebox";
import Value from "typebox/value";

import {
  type CommandConnection,
  type CommandDescription,
  CommandError,
  commandInputSchema,
  commandObjectInputSchema,
  type RefusedFields,
  advertisedCommand,
  type Field,
  invokeCommand,
  parseResponse,
  unreadableAnswer,
} from "./commands";

const organizationsSchema = Type.Object({
  organizations: Type.Array(
    Type.Object({ id: Type.String(), name: Type.String(), role: Type.String() }),
  ),
});
const callersSchema = Type.Object({
  roles: Type.Array(Type.String()),
  delegable: Type.Optional(Type.Literal(false)),
});

const listedSchema = Type.Array(
  Type.Object({
    id: Type.String(),
    name: Type.Optional(Type.String()),
    title: Type.Optional(Type.String()),
    label: Type.Optional(Type.String()),
    email: Type.Optional(Type.String()),
  }),
);

type PromptContext = { connection: CommandConnection; description: CommandDescription };

export const answered = async <Answer>(prompt: Promise<Answer>) => {
  const answer = await prompt;
  if (isCancel(answer)) throw new CommandError("CANCELLED", "Command cancelled.");
  return answer as Exclude<Answer, symbol>;
};

const summary = (field: Field) => field.description?.split(/(?<=\.)\s/)[0];

const question = (path: string, field: Field) => {
  const first = summary(field);
  return first ? `${path}: ${first}` : path;
};

const types = (field: Field) =>
  field.type === undefined ? [] : Array.isArray(field.type) ? field.type : [field.type];

const problem = (field: Field, value: JsonValue) =>
  Value.Check(field, value) ? undefined : describeErrors(field, value);

const listed = async (context: PromptContext, name: string, scope: Record<string, JsonValue>) => {
  if (!name.endsWith("Id")) return undefined;
  const plural = `${name.slice(0, -2)}s`;
  const list = context.description.commands.find(
    (command) => command.operationId === `${plural}.list`,
  );
  if (!list) return undefined;
  const required = commandInputSchema(list)?.required ?? [];
  if (!required.every((key) => key in scope)) return undefined;
  let data: JsonValue;
  try {
    ({ data } = await invokeCommand(
      context.connection,
      {
        command: list.operationId,
        input: Object.fromEntries(required.map((key) => [key, scope[key] ?? null])),
      },
      async () => context.description,
    ));
  } catch (error) {
    if (error instanceof CommandError) return undefined;
    throw error;
  }
  const items = Value.Check(commandObjectInputSchema, data) ? data[plural] : data;
  return Value.Check(listedSchema, items) ? items : undefined;
};

export const promptField = async (
  context: PromptContext,
  path: string,
  field: Field,
  scope: Record<string, JsonValue>,
): Promise<JsonValue> => {
  const message = question(path, field);
  const name = path.split(".").at(-1) ?? path;
  if (field.const !== undefined) return field.const;
  if (field.enum) {
    return answered(
      select({
        message,
        options: field.enum.map((value) => ({ value, label: String(value) })),
        output: process.stderr,
      }),
    );
  }
  if (field.anyOf) {
    const variant = await answered(
      select({
        message,
        options: field.anyOf.map((option) => ({
          value: option,
          label:
            option.const === undefined
              ? Object.entries(option.properties ?? {})
                  .flatMap(([key, property]) =>
                    property.const === undefined ? [] : [`${key} ${String(property.const)}`],
                  )
                  .join(", ") || types(option).join(" or ")
              : String(option.const),
        })),
        output: process.stderr,
      }),
    );
    return promptField(context, path, variant, scope);
  }
  const kinds = types(field);
  if (kinds.includes("null")) {
    if (!(await answered(confirm({ message: `Set ${path}?`, output: process.stderr }))))
      return null;
    return promptField(
      context,
      path,
      { ...field, type: kinds.filter((kind) => kind !== "null") },
      scope,
    );
  }
  const [kind] = kinds;
  if (kind === "object" && field.properties) {
    return promptObject(context, path, field, {}, scope);
  }
  if (kind === "object") {
    const entries: Record<string, JsonValue> = {};
    const [entry] = Object.values(field.patternProperties ?? {});
    while (entry) {
      const key = (
        await answered(
          text({
            message: `${message}: name of another entry, or empty to finish`,
            output: process.stderr,
          }),
        )
      )?.trim();
      if (!key) break;
      entries[key] = await promptField(context, `${path}.${key}`, entry, scope);
    }
    return entries;
  }
  if (kind === "array") {
    const items: JsonValue[] = [];
    const { items: item } = field;
    if (item?.enum) {
      return answered(
        multiselect({
          message,
          options: item.enum.map((value) => ({ value, label: String(value) })),
          required: false,
          output: process.stderr,
        }),
      );
    }
    while (
      item &&
      (await answered(
        confirm({
          message: `Add ${items.length === 0 ? "an" : "another"} item to ${path}?`,
          output: process.stderr,
        }),
      ))
    ) {
      items.push(await promptField(context, `${path}[${items.length}]`, item, scope));
    }
    return items;
  }
  if (kind === "boolean") return answered(confirm({ message, output: process.stderr }));
  if (kind === "integer" || kind === "number") {
    const entered = await answered(
      text({
        message,
        validate: (value) => problem(field, Number(value?.trim() || Number.NaN)),
        output: process.stderr,
      }),
    );
    return Number(entered.trim());
  }
  const choices = await listed(context, name, scope);
  if (choices?.length) {
    return answered(
      autocomplete({
        message,
        options: choices.map((choice) => ({
          value: choice.id,
          label: choice.name ?? choice.title ?? choice.label ?? choice.email ?? choice.id,
          hint: choice.id,
        })),
        validate: (id) => (id ? undefined : "Choose one."),
        output: process.stderr,
      }),
    );
  }
  const prompt = field.writeOnly ? password : (field.maxLength ?? 0) >= 2000 ? multiline : text;
  return answered(
    prompt({ message, validate: (value) => problem(field, value ?? ""), output: process.stderr }),
  );
};

const promptObject = async (
  context: PromptContext,
  path: string,
  field: Field,
  value: Record<string, JsonValue>,
  scope: Record<string, JsonValue>,
) => {
  const required = new Set(field.required);
  for (const [name, property] of Object.entries(field.properties ?? {}))
    if (required.has(name) && !(name in value))
      value[name] = await promptField(context, path ? `${path}.${name}` : name, property, scope);
  return value;
};

export const requireOrganization = (interactive: boolean, named: string | undefined) => {
  if (!interactive && named === undefined)
    throw new CommandError(
      "ORGANIZATION_REQUIRED",
      "Name the Organization with --organization <id>, or run the command in a terminal to choose one.",
    );
};

export const chooseOrganization = async (
  context: PromptContext,
  operationId: string,
  { question, deed }: { question: string; deed: string },
  named?: string,
) => {
  const listed = async () =>
    parseResponse(
      organizationsSchema,
      (
        await invokeCommand(
          context.connection,
          { command: "organizations.list", input: {} },
          async () => context.description,
        )
      ).data,
      "organizations.list",
    ).organizations;
  if (named !== undefined) {
    const organization = (await listed()).find((entry) => entry.id === named);
    if (!organization)
      throw new CommandError(
        "ORGANIZATION_NOT_FOUND",
        `devboxes can't find an Organization with the ID ${named} that you belong to.`,
      );
    return organization;
  }
  const contract = advertisedCommand(context.description, operationId)["x-devboxes"];
  if (!Value.Check(callersSchema, contract))
    throw unreadableAnswer(`who may ${deed}`, describeErrors(callersSchema, contract));
  if (context.connection.delegation && contract.delegable === undefined)
    throw new CommandError(
      "ORGANIZATION_REQUIRED",
      "devboxes can't list your Organizations with a delegation token. Name the Organization with --organization <id>.",
    );
  const belongs = await listed();
  if (belongs.length === 0)
    throw new CommandError(
      "ORGANIZATION_NOT_FOUND",
      "You don't belong to an Organization yet. Create one with devboxes invoke organizations.create, or list the invitations sent to you with devboxes invoke invitations.received.",
    );
  const allowed = belongs.filter((entry) => contract.roles.includes(entry.role));
  if (allowed.length === 0)
    throw new CommandError(
      "ORGANIZATION_NOT_FOUND",
      `devboxes can't find an Organization where you can ${deed}. Only an Organization's ${contract.roles.join(" or ")} can ${deed}.`,
    );
  return answered(
    select({
      message: question,
      options: allowed.map((entry) => ({ value: entry, label: entry.name })),
      output: process.stderr,
    }),
  );
};

export const promptCommandInput = async (
  context: PromptContext,
  operationId: string,
  given: JsonValue,
) => {
  const schema = commandInputSchema(advertisedCommand(context.description, operationId));
  if (schema === undefined || !Value.Check(commandObjectInputSchema, given)) return given;
  if (types(schema)[0] !== "object" || !schema.properties)
    return Object.keys(given).length > 0 ? given : promptField(context, operationId, schema, {});
  const value = { ...given };
  if (context.connection.organizationId && value.organizationId === undefined)
    value.organizationId = context.connection.organizationId;
  const organization = schema.properties.organizationId;
  if (operationId === "sessions.dispatch" && organization && value.projectId === undefined) {
    value.organizationId ??= await promptField(context, "organizationId", organization, value);
    if ((await listed(context, "projectId", value))?.length === 0)
      throw new CommandError(
        "PROJECT_REQUIRED",
        "There's no Project to start the work in. An owner or admin creates one with devboxes invoke projects.create.",
      );
  }
  return promptObject(context, "", schema, value, value);
};

export const promptRefusedFields = async (
  context: PromptContext,
  operationId: string,
  refused: RefusedFields,
  scope: Record<string, JsonValue>,
): Promise<Record<string, JsonValue> | undefined> => {
  const properties =
    commandInputSchema(advertisedCommand(context.description, operationId))?.properties ?? {};
  if ("field" in refused) {
    const property = properties[refused.field];
    if (!property) return undefined;
    return {
      [refused.field]: await answered(
        select({
          message: question(refused.field, property),
          options: refused.choices.map(({ value, name, description }) => ({
            value,
            label: name,
            hint: description,
          })),
          output: process.stderr,
        }),
      ),
    };
  }
  const offered = refused.fields.flatMap((name) => {
    const property = properties[name];
    return property ? [{ name, property }] : [];
  });
  if (offered.length === 0) return undefined;
  const options = offered.map(({ name, property }) => ({
    value: name,
    label: name,
    hint: property.description,
  }));
  const [only] = offered;
  const picked =
    offered.length === 1 && only
      ? [only.name]
      : refused.pick === "one"
        ? [await answered(select({ message: "Set which?", options, output: process.stderr }))]
        : await answered(
            multiselect({ message: "Set which?", options, required: true, output: process.stderr }),
          );
  const answers: Record<string, JsonValue> = {};
  for (const { name, property } of offered) {
    if (!picked.includes(name)) continue;
    const kinds = types(property);
    answers[name] = await promptField(
      context,
      name,
      kinds.includes("null")
        ? { ...property, type: kinds.filter((kind) => kind !== "null") }
        : property,
      scope,
    );
  }
  return answers;
};
