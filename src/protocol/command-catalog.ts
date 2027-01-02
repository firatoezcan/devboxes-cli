import Type, { type Static, type TSchema } from "typebox";
import Value from "typebox/value";

import type { JsonValue } from "./json";
import { describeErrors } from "../values/validation-errors";

export const commandDocumentSchema = Type.Object({
  openapi: Type.String(),
  paths: Type.Record(Type.String(), Type.Object({ post: Type.Optional(Type.Unknown()) })),
  components: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const organizationRoles = ["owner", "admin", "member"] as const;

export const invitedRole: (typeof organizationRoles)[number] = "member";

export const defaultRunnerName = "Runner";

export const credentialRoles: readonly (typeof organizationRoles)[number][] = ["owner", "admin"];

export const grantableRoles = (
  role: (typeof organizationRoles)[number] | null | undefined,
): readonly (typeof organizationRoles)[number][] =>
  role === "owner"
    ? organizationRoles
    : role === "admin"
      ? organizationRoles.filter((each) => each !== "owner")
      : [];

export const capabilitySteps = [
  "pull_request",
  "running",
  "questions",
  "artifacts",
  "other_thread",
] as const;

export type CapabilityStep = (typeof capabilitySteps)[number];

const sharedFields = {
  delegable: Type.Optional(Type.Literal(false)),
  chat: Type.Optional(
    Type.Union([Type.Literal("policy"), Type.Literal("private"), Type.Literal("always")]),
  ),
  authority: Type.Optional(Type.String({ minLength: 1 })),
  shipped: Type.Optional(
    Type.Object({
      on: Type.String({ format: "date" }),
      note: Type.String({ pattern: "^[^\\n]+$" }),
      step: Type.Optional(Type.Enum(capabilitySteps)),
    }),
  ),
};

const rowWords = {
  doing: Type.String({ pattern: "^[A-Z][^\\n]*[^.\\s]$" }),
  done: Type.String({ pattern: "^[A-Z][^\\n]*[^.\\s]$" }),
};

const contractFields = {
  does: Type.String({ pattern: "^[a-z][^\\n]*[^.\\n]$" }),
  row: Type.Optional(
    Type.Object(
      {
        ...rowWords,
        named: Type.Optional(
          Type.Object(
            {
              ...rowWords,
              name: Type.String({ minLength: 1 }),
              in: Type.Optional(Type.String({ minLength: 1 })),
            },
            { additionalProperties: false },
          ),
        ),
      },
      { additionalProperties: false },
    ),
  ),
  roles: Type.Immutable(Type.Array(Type.Enum(organizationRoles), { uniqueItems: true })),
  lifecycle: Type.Optional(Type.Literal("any")),
  crossProject: Type.Optional(Type.Literal("referable")),
  seenIn: Type.Optional(
    Type.String({
      pattern: "^[^\\n]*[^.\\s]$",
      description:
        "Where a member finds the same in the web app. Chat says it when the Organization's Chat policy withholds the command.",
    }),
  ),
  ...sharedFields,
};

export const approvedHeldWrite =
  "Once it's approved, you go on with the request in this thread, in a new turn that makes the same call, so don't call it again in this turn.";

const elevationSchema = Type.Union([
  Type.Literal(false),
  Type.Literal("money"),
  Type.Literal("access"),
  Type.Literal("credential"),
  Type.Literal("unrestorable"),
  Type.Literal("external"),
]);

export type Elevation = Static<typeof elevationSchema>;

const elevationConditionSchema = Type.Union([
  Type.Literal("sensitive"),
  Type.Literal("replaces"),
  Type.Literal("more-than-models"),
  Type.Literal("unused"),
  Type.Literal("own-server"),
  Type.Literal("links-account"),
  Type.Literal("approved-change"),
  Type.Literal("chat-shares"),
]);

export type ElevationCondition = Static<typeof elevationConditionSchema>;

export const commandContractSchema = Type.Union([
  Type.Object({ effect: Type.Literal("read"), ...contractFields }, { additionalProperties: false }),
  Type.Object(
    {
      effect: Type.Literal("write"),
      elevated: elevationSchema,
      elevatedWhen: Type.Optional(elevationConditionSchema),
      approverRoles: Type.Optional(
        Type.Immutable(
          Type.Array(Type.Enum(organizationRoles), { uniqueItems: true, minItems: 1 }),
        ),
      ),
      chatRequesterRoles: Type.Optional(
        Type.Immutable(
          Type.Array(Type.Enum(organizationRoles), { uniqueItems: true, minItems: 1 }),
        ),
      ),
      approvedByMessage: Type.Optional(Type.Literal(true)),
      postsAtOnce: Type.Optional(Type.Literal(true)),
      chatOwnRequests: Type.Optional(Type.Literal(true)),
      direct: Type.Optional(Type.Literal(true)),
      ...contractFields,
    },
    { additionalProperties: false },
  ),
]);

export type CommandContract = Static<typeof commandContractSchema>;

const servedFields = { roles: Type.Array(Type.String()), ...sharedFields };
export const servedContractSchema = Type.Union([
  Type.Object({ effect: Type.Literal("read"), ...servedFields }),
  Type.Object({
    effect: Type.Literal("write"),
    elevated: elevationSchema,
    elevatedWhen: Type.Optional(elevationConditionSchema),
    ...servedFields,
  }),
]);

export const elevationOf = (contract: CommandContract, sensitive: boolean): Elevation =>
  contract.effect === "write" &&
  (contract.elevatedWhen === undefined || (contract.elevatedWhen === "sensitive" && sensitive))
    ? contract.elevated
    : false;

export const sensitiveByConnection = (contract: CommandContract) =>
  contract.effect === "write" && contract.elevatedWhen === "sensitive";

export const callerRoles = (
  contract: CommandContract,
  call: { sensitive: boolean; run: boolean },
): readonly (typeof organizationRoles)[number][] =>
  call.run ? organizationRoles : call.sensitive ? ["owner", "admin"] : contract.roles;

const operationSchema = Type.Object({
  operationId: Type.String({ minLength: 1 }),
  summary: Type.String({ minLength: 1 }),
  "x-devboxes": Type.Object({ effect: Type.String() }),
  requestBody: Type.Optional(Type.Unknown()),
  responses: Type.Optional(Type.Unknown()),
});

export type CatalogCommand = Static<typeof operationSchema> & { path: string; method: "POST" };

const failureComponents = Type.Object({
  schemas: Type.Object({
    CommandError: Type.Object({
      description: Type.String(),
      properties: Type.Object({
        error: Type.Object({ properties: Type.Record(Type.String(), Type.Unknown()) }),
      }),
    }),
  }),
});

const servedOperationSchema = Type.Object({
  operationId: Type.Optional(Type.String()),
  "x-devboxes": Type.Optional(Type.Unknown()),
  requestBody: Type.Optional(Type.Unknown()),
  responses: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export type DetailCodeSources = {
  schemas: Readonly<Record<string, TSchema>>;
  raised: Readonly<Record<string, readonly string[]>>;
};

export const detailCodesOf = (
  command: { operationId: string; contract: CommandContract; takesBody: boolean },
  raised: DetailCodeSources["raised"],
) => {
  const codes = new Set(raised[command.operationId]);
  if (command.takesBody) codes.add("INVALID_INPUT");
  if (command.contract.effect === "write" && command.contract.approverRoles)
    codes.add("ELEVATION_REQUIRED");
  return [...codes].sort();
};

const fnvOffsetBasis = 0x811c9dc5;
const fnvPrime = 0x01000193;

const objectSchema = Type.Object({ type: Type.Literal("object") });

const closedObject = (_key: string, node: JsonValue) =>
  Value.Check(objectSchema, node) && !("additionalProperties" in node)
    ? { ...node, additionalProperties: false }
    : node;

const identifiedSchema = Type.Object({ $id: Type.String() });

const nullableIdentifiedSchema = Type.Object({
  $id: Type.String(),
  type: Type.Tuple([Type.String(), Type.Literal("null")]),
});

export const servedDocument = (
  document: Static<typeof commandDocumentSchema>,
  sources: DetailCodeSources,
) => {
  Value.Assert(failureComponents, document.components);
  const { CommandError } = document.components.schemas;
  const { details: _details, ...errorFields } = CommandError.properties.error.properties;
  const body = {
    ...CommandError,
    properties: {
      ...CommandError.properties,
      error: { ...CommandError.properties.error, properties: errorFields },
    },
  };
  const elysiaFailure = {
    description: CommandError.description,
    content: { "application/json": { schema: { $ref: "#/components/schemas/CommandError" } } },
  };
  const codesOf = (operation: Static<typeof servedOperationSchema>) => {
    const { operationId, requestBody } = operation;
    const contract = operation["x-devboxes"];
    return operationId !== undefined && Value.Check(commandContractSchema, contract)
      ? detailCodesOf(
          { operationId, contract, takesBody: requestBody !== undefined },
          sources.raised,
        )
      : [];
  };
  const detailedFailure = (codes: readonly string[]) => ({
    description: `${CommandError.description} Most codes carry only that message. These also carry details, which the full manual, read with detail=full, describes, and other codes can still come back: ${codes.join(", ")}.`,
    content: {
      "application/json": {
        schema: {
          allOf: [
            { $ref: "#/components/schemas/CommandError" },
            {
              properties: {
                error: {
                  properties: {
                    details: {
                      anyOf: codes.map((code) => ({
                        $ref: `#/components/schemas/CommandErrorDetails.${code}`,
                      })),
                    },
                  },
                },
              },
            },
          ],
        },
      },
    },
  });
  const failureName = (codes: readonly string[]) => {
    if (codes.length === 0) return "CommandError";
    let hash = fnvOffsetBasis;
    for (const character of codes.join(" "))
      hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), fnvPrime);
    return `CommandError.${(hash >>> 0).toString(36)}`;
  };
  const failing = Object.values(document.paths).flatMap((item) =>
    Object.values(item).flatMap((operation) =>
      Value.Check(servedOperationSchema, operation) &&
      Object.values(operation.responses ?? {}).some((response) =>
        Value.Equal(response, elysiaFailure),
      )
        ? [operation]
        : [],
    ),
  );
  const codeSets = new Map<string, readonly string[]>();
  for (const operation of failing) {
    const codes = codesOf(operation);
    const name = failureName(codes);
    const stated = codeSets.get(name);
    if (stated !== undefined && !Value.Equal(stated, codes))
      throw new Error(`Two sets of detail codes hash to ${name}.`);
    if (codes.length > 0) codeSets.set(name, codes);
  }
  const raisedCodes = [...new Set([...codeSets.values()].flat())].sort();
  const named = new Map<string, JsonValue>();
  const statedOnce = (_key: string, node: JsonValue): JsonValue => {
    if (!Value.Check(identifiedSchema, node)) return node;
    const nullable = Value.Check(nullableIdentifiedSchema, node);
    const { $id, ...schema } = nullable ? { ...node, type: node.type[0] } : node;
    const stated: JsonValue = JSON.parse(JSON.stringify(schema, statedOnce));
    const earlier = named.get($id);
    if (earlier !== undefined && !Value.Equal(earlier, stated))
      throw new Error(`Two different answer schemas carry the $id ${$id}.`);
    named.set($id, stated);
    const ref = { $ref: `#/components/schemas/${$id}` };
    return nullable ? { anyOf: [ref, { type: "null" }] } : ref;
  };
  const statedInline = (key: string, node: JsonValue) => {
    if (!Value.Check(identifiedSchema, node)) return closedObject(key, node);
    const { $id: _id, ...schema } = node;
    return closedObject(key, schema);
  };
  const served = (operation: Static<typeof servedOperationSchema>) => {
    const { requestBody, responses } = operation;
    const failure = failing.includes(operation)
      ? { $ref: `#/components/responses/${failureName(codesOf(operation))}` }
      : undefined;
    const referred = {
      ...operation,
      ...(requestBody !== undefined && {
        requestBody: JSON.parse(JSON.stringify(requestBody, statedInline)),
      }),
      ...(responses && {
        responses: {
          ...Object.fromEntries(
            Object.entries(responses).flatMap(([status, response]) =>
              failure && Value.Equal(response, elysiaFailure)
                ? []
                : [[status, JSON.parse(JSON.stringify(response, statedOnce))]],
            ),
          ),
          ...(failure && { "4XX": failure, "5XX": failure }),
        },
      }),
    };
    const contract = operation["x-devboxes"];
    if (!Value.Check(commandContractSchema, contract)) return referred;
    const { does: _does, row: _row, seenIn: _seenIn, ...servedContract } = contract;
    return { ...referred, "x-devboxes": servedContract };
  };
  const paths = Object.fromEntries(
    Object.entries(document.paths).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(item).map(([method, operation]) => [
          method,
          Value.Check(servedOperationSchema, operation) ? served(operation) : operation,
        ]),
      ),
    ]),
  );
  return {
    ...document,
    paths,
    components: {
      ...document.components,
      schemas: {
        ...document.components.schemas,
        CommandError: body,
        ...Object.fromEntries(named),
        ...Object.fromEntries(
          raisedCodes.map((code) => {
            const schema = sources.schemas[code];
            if (!schema) throw new Error(`${code} is raised, but no details schema states it.`);
            return [`CommandErrorDetails.${code}`, schema];
          }),
        ),
      },
      responses: {
        CommandError: elysiaFailure,
        ...Object.fromEntries([...codeSets].map(([name, codes]) => [name, detailedFailure(codes)])),
      },
    },
  };
};

export const commandOperationId = (path: string) => {
  const route = /^\/api\/commands\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(path);
  return route ? `${route[1]}.${route[2]}` : null;
};

export const catalogCommands = (document: Static<typeof commandDocumentSchema>) => {
  const commands: CatalogCommand[] = [];
  const unreadable: { operationId: string; problem: string }[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    const operationId = commandOperationId(path);
    if (operationId === null || item.post === undefined) continue;
    const operation = item.post;
    if (!Value.Check(operationSchema, operation))
      unreadable.push({ operationId, problem: describeErrors(operationSchema, operation) });
    else if (operation.operationId !== operationId)
      unreadable.push({ operationId, problem: `/operationId must be ${operationId}` });
    else commands.push({ ...operation, path, method: "POST" });
  }
  return { commands, unreadable };
};

const componentReference = (reference: string) => {
  const [section, name] = (/^#\/components\/([^/]+)\/([^/]+)$/.exec(reference) ?? [])
    .slice(1)
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
  return section && name ? { section, name } : null;
};

const references = (value: JsonValue | CatalogCommand) => {
  const found: string[] = [];
  JSON.stringify(value, (key, child: JsonValue) => {
    if (key === "$ref" && Value.Check(Type.String(), child)) found.push(child);
    return child;
  });
  return found;
};

const describedResponseSchema = Type.Object({ description: Type.String() });
const responseReferenceSchema = Type.Object({ $ref: Type.String() });

export const commandManual = (
  document: Static<typeof commandDocumentSchema>,
  operationId: string,
  full: boolean,
) => {
  const served = catalogCommands(document).commands.find(
    (command) => command.operationId === operationId,
  );
  if (!served) return null;
  const components = document.components ?? {};
  let operation = served;
  if (!full) {
    const failures = new Map<string, string[]>();
    const responses: Record<string, JsonValue> = {};
    const servedResponses: Record<string, JsonValue> = Object(served.responses);
    for (const [status, response] of Object.entries(servedResponses)) {
      const reference = Value.Check(responseReferenceSchema, response)
        ? componentReference(response.$ref)
        : null;
      const failure =
        reference?.section === "responses"
          ? Object(components.responses)[reference.name]
          : response;
      if (status.startsWith("2") || !Value.Check(describedResponseSchema, failure)) {
        responses[status] = response;
        continue;
      }
      failures.set(failure.description, [...(failures.get(failure.description) ?? []), status]);
    }
    for (const [description, statuses] of failures) responses[statuses.join("/")] = { description };
    operation = { ...served, responses };
  }
  const referred: Record<string, Record<string, JsonValue>> = {};
  const pending = references(operation);
  for (let reference = pending.pop(); reference !== undefined; reference = pending.pop()) {
    const component = componentReference(reference);
    if (!component) continue;
    const { section, name } = component;
    if (referred[section]?.[name] !== undefined) continue;
    const target: JsonValue | undefined = Object(components[section])[name];
    if (target === undefined) continue;
    referred[section] = { ...referred[section], [name]: target };
    pending.push(...references(target));
  }
  return { openapi: document.openapi, commands: [operation], components: referred };
};

export const resourceOf = (operationId: string) => operationId.split(".", 1)[0] ?? operationId;

export type GrantLevel = "read" | "write";

export type ResourceGrants = Record<string, GrantLevel>;

export const grants = (
  resources: ResourceGrants,
  operationId: string,
  effect: CommandContract["effect"],
) => {
  const level = resources[resourceOf(operationId)];
  return level === "write" || (level === "read" && effect === "read");
};

export const ungrantedResources = (
  resources: ResourceGrants,
  contracts: Iterable<readonly [operationId: string, contract: CommandContract]>,
) => {
  const granted = new Set(
    [...contracts].flatMap(([operationId, { effect }]) =>
      grants(resources, operationId, effect) ? [resourceOf(operationId)] : [],
    ),
  );
  return Object.keys(resources).filter((resource) => !granted.has(resource));
};

export type DelegationResource = Record<GrantLevel, string[]> & { elevated: string[] };

export const delegationResources = (
  operations: Iterable<
    readonly [
      operationId: string,
      contract: { effect: "read" } | { effect: "write"; elevated: Elevation },
    ]
  >,
) => {
  const resources = new Map<string, DelegationResource>();
  for (const [operationId, detail] of operations) {
    const resource = resourceOf(operationId);
    const entry = resources.get(resource) ?? { read: [], write: [], elevated: [] };
    for (const level of ["read", "write"] as const)
      if (grants({ [resource]: level }, operationId, detail.effect)) entry[level].push(operationId);
    if (detail.effect === "write" && detail.elevated !== false) entry.elevated.push(operationId);
    resources.set(resource, entry);
  }
  return resources;
};

export const tokenResources = (document: Static<typeof commandDocumentSchema>) => {
  const { commands, unreadable } = catalogCommands(document);
  if (unreadable.length > 0)
    throw new Error(
      `The command list holds commands the dashboard can't read: ${unreadable
        .map(({ operationId, problem }) => `${operationId} (${problem})`)
        .join(", ")}.`,
    );
  return delegationResources(
    commands.flatMap(({ operationId, "x-devboxes": served }) => {
      const contract = Value.Parse(servedContractSchema, served);
      return contract.delegable === false ? [] : [[operationId, contract] as const];
    }),
  );
};
