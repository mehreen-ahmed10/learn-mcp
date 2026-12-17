import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools";

// Created once per Worker instance, when it starts. It holds no request data, so sharing it is safe.
// It answers on /mcp (the handler's default route) over Streamable HTTP.
const handler = createMcpHandler(() => {
  // Called on every request: a fresh server, so two requests never share an object.
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0" });
  // The notes live in Workers KV (the NOTES binding), never in this Worker's memory.
  registerTools(server, env.NOTES);
  return server;
});

export default {
  fetch: handler,
} satisfies ExportedHandler<Env>;
