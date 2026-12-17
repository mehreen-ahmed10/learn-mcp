import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ⚠️ A DELIBERATELY BAD tool, kept only to compare with create_note in tools.ts.
// It is never registered: index.ts doesn't import this file, so it never reaches Claude or
// ChatGPT. See TOOL-DESIGN-COMPARISON.md for what is wrong with it and why it matters.

export function registerBadTools(server: McpServer, notes: KVNamespace): void {
  server.registerTool(
    // Vague name: "save" what? It matches almost any request with the word "save" in it.
    "save",
    {
      // No title, no description, no annotations: the model and the host must guess.
      // Loose schema: any strings, no limits, no explanation, nothing required to make sense.
      inputSchema: z.object({
        data: z.string(),
        type: z.string().optional(),
      }),
    },
    async ({ data, type }) => {
      // Throws instead of returning a recoverable error.
      if (!data) throw new Error("bad input");
      await notes.put(String(Date.now()), JSON.stringify({ data, type }));
      // Returns no ID, so the model can't read or delete what it just saved.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
