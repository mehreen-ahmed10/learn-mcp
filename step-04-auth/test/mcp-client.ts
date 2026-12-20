import { exports } from "cloudflare:workers";

// Sends one JSON-RPC request to the Worker's /mcp endpoint, the same way a client would.
export async function callMcp(id: number, method: string, params: unknown): Promise<unknown> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real client always sends Host; an in-runtime fetch doesn't, and the handler rejects requests without it.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${await response.text()}`);

  // Streamable HTTP may answer as plain JSON or as a server-sent event stream.
  const body = await response.text();
  if (response.headers.get("Content-Type")?.includes("text/event-stream")) {
    const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No data line in the event stream: ${body}`);
    return JSON.parse(dataLine.slice("data: ".length));
  }
  return JSON.parse(body);
}

export type ToolReply = {
  id: number;
  result: { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
};

// Calls one tool and returns its result.
export async function callTool(name: string, args: Record<string, unknown>, id = 1): Promise<ToolReply["result"]> {
  const reply = (await callMcp(id, "tools/call", { name, arguments: args })) as ToolReply;
  return reply.result;
}

// Pulls the note ID out of create_note's "Saved note <id>: ..." reply.
export function noteIdFrom(text: string): string {
  const match = /note_\d{13}_[0-9a-f]{8}/.exec(text);
  if (!match) throw new Error(`No note ID in: ${text}`);
  return match[0];
}
