import type { CallToolResult, McpServer, ToolAnnotations } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { logFields, tenantFrom, type TenantContext } from "./tenant";

interface ToolConfig<Input extends z.ZodObject> {
  title: string;
  description: string;
  inputSchema: Input;
  outputSchema: z.ZodObject;
  annotations: ToolAnnotations;
}

/**
 * Adds a tool to the server. Every tool goes through here, so three things can't be forgotten:
 *
 * 1. The handler gets the tenant context, worked out from the token (src/tenant.ts).
 * 2. The input schema is strict: a field the tool doesn't have, such as org_id, is refused with
 *    an error. Ignoring it quietly would let the model believe it had picked a company.
 * 3. Each call writes one log line: which company, user and request, which tool, how it ended
 *    and how long it took. Never the input or the answer. (Input the schema refuses never
 *    reaches the tool, so it isn't logged.)
 */
export function addTool<Input extends z.ZodObject>(
  server: McpServer,
  name: string,
  config: ToolConfig<Input>,
  handler: (input: z.output<Input>, tenant: TenantContext) => Promise<CallToolResult>,
): void {
  server.registerTool(name, { ...config, inputSchema: config.inputSchema.strict() }, async (input, ctx) => {
    const tenant = tenantFrom(ctx);
    const started = Date.now();
    let outcome = "crashed";
    try {
      // strict() doesn't change the type of the fields, but TypeScript can't work that out here.
      const result = await handler(input as z.output<Input>, tenant);
      outcome = result.isError ? "error" : "ok";
      return result;
    } finally {
      console.log(JSON.stringify({ event: "tool_call", ...logFields(tenant), tool: name, outcome, ms: Date.now() - started }));
    }
  });
}
