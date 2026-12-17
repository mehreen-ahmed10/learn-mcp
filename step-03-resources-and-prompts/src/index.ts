import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";

// Created once per Worker instance, when it starts. It holds no request data, so sharing it is safe.
// It answers on /mcp (the handler's default route) over Streamable HTTP.
const handler = createMcpHandler(() => {
  // Called on every request: a fresh server, so two requests never share an object.
  const server = new McpServer(
    { name: "learn-mcp-step-03", version: "0.1.0" },
    // listChanged: we promise to say when the list of note:// resources changes.
    { capabilities: { resources: { listChanged: true } } },
  );
  // The notes live in Workers KV (the NOTES binding), never in this Worker's memory.
  // After a create or delete, tell clients listening on this handler that the resource list changed.
  registerTools(server, env.NOTES, () => handler.notify.resourcesChanged());
  registerResources(server, env.NOTES);
  // The prompt only builds a message, so it needs no access to the notes.
  registerPrompts(server);
  return server;
});

export default {
  fetch: handler,
} satisfies ExportedHandler<Env>;
