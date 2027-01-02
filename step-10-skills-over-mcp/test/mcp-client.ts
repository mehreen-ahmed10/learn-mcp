import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import worker from "../src/index";
import { defaultUser } from "./auth-helpers";

// Sends one JSON-RPC request to the Worker's /mcp endpoint, the same way a signed-in client
// would. Without a token, it signs in as this test file's default user.
export async function callMcp(id: number, method: string, params: unknown, token?: string): Promise<unknown> {
  const response = await postMcp({ jsonrpc: "2.0", id, method, params }, token ?? (await defaultUser()).token);
  return readReply(response);
}

/** The JSON-RPC message inside a 200 response. */
export async function readReply(response: Response): Promise<unknown> {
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

// The raw HTTP call, for tests that check the status code itself. No token: no header.
export function postMcp(message: unknown, token?: string, headers?: Record<string, string>): Promise<Response> {
  return exports.default.fetch(mcpRequest(message, token, headers));
}

export function mcpRequest(message: unknown, token?: string, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      // A real client always sends Host; an in-runtime fetch doesn't, and the handler rejects requests without it.
      Host: "localhost:8787",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(message),
  });
}

export type ToolReply = {
  id: number;
  result: { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
};

// Calls one tool and returns its result.
export async function callTool(name: string, args: Record<string, unknown>, id = 1, token?: string): Promise<ToolReply["result"]> {
  const reply = (await callMcp(id, "tools/call", { name, arguments: args }, token)) as ToolReply;
  return reply.result;
}


// The same, but it runs the Worker's code inside the test, so withEnv can swap a binding for it.
// callTool goes through the Worker's own entrypoint, which always has the real bindings.
export async function callToolHere(name: string, args: Record<string, unknown>, token: string): Promise<ToolReply["result"]> {
  return ((await callMcpHere("tools/call", { name, arguments: args }, token)) as ToolReply).result;
}

export async function callMcpHere(method: string, params: unknown, token: string): Promise<unknown> {
  const request = mcpRequest({ jsonrpc: "2.0", id: 1, method, params }, token);
  return readReply(await worker.fetch(request as Parameters<typeof worker.fetch>[0], env, createExecutionContext()));
}
