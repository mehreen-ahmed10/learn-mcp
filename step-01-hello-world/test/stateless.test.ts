import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC request to the Worker's /mcp endpoint, the same way a client would.
async function callMcp(id: number, method: string, params: unknown): Promise<unknown> {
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

type GreetReply = {
  id: number;
  result: { structuredContent: { greeting: string }; content: { type: string; text: string }[] };
};

describe("the server keeps no state between requests", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person-${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const replies = (await Promise.all(
      names.map((name, i) => callMcp(i + 1, "tools/call", { name: "greet", arguments: { name } })),
    )) as GreetReply[];

    replies.forEach((reply, i) => {
      const name = names[i];
      expect(reply.id).toBe(i + 1);
      expect(reply.result.structuredContent.greeting).toContain(`Hello, ${name}!`);
      expect(reply.result.content[0]?.text).toContain(`Hello, ${name}!`);
      // No other person's name leaked into this reply. The trailing "!" stops Person-1 matching Person-10.
      for (const other of names) {
        if (other !== name) expect(reply.result.content[0]?.text).not.toContain(`${other}!`);
      }
    });
  });
});
