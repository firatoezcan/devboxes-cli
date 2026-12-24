import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Type from "typebox";
import Value from "typebox/value";

const usage =
  "usage: bun apps/devboxes-cli/scripts/mcp-client.ts <clients.json> <server> tools/list | <tool> [<arguments JSON>]";

const clientsSchema = Type.Object({
  mcpServers: Type.Record(
    Type.String(),
    Type.Object({
      command: Type.String(),
      args: Type.Array(Type.String()),
      env: Type.Optional(Type.Record(Type.String(), Type.String())),
    }),
  ),
});

const [clientsPath, serverName, operation, input = "{}"] = process.argv.slice(2);
if (!clientsPath || !serverName || !operation) throw new Error(usage);

const { mcpServers } = Value.Parse(clientsSchema, await Bun.file(clientsPath).json());
const server = mcpServers[serverName];
if (!server) throw new Error(`${clientsPath} names no server ${serverName}`);

const client = new Client({ name: "devboxes-validation-guide", version: "1.0.0" });
await client.connect(new StdioClientTransport(server));
try {
  const result =
    operation === "tools/list"
      ? await client.listTools()
      : await client.callTool({ name: operation, arguments: JSON.parse(input) });
  console.log(JSON.stringify(result));
} finally {
  await client.close();
}
