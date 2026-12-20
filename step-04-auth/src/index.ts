import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth } from "./auth/auth";
import { currentRole, toAuthInfo } from "./auth/identity";
import { consentPage, signInPage } from "./auth/pages";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";

// Created once per Worker instance, when it starts. It holds no request data, so sharing it is safe.
// It answers on /mcp (the handler's default route) over Streamable HTTP.
const handler = createMcpHandler(() => {
  // Called on every request: a fresh server, so two requests never share an object.
  const server = new McpServer(
    { name: "learn-mcp-step-04", version: "0.1.0" },
    // listChanged: we promise to say when the list of note:// resources changes.
    { capabilities: { resources: { listChanged: true } } },
  );
  // The notes live in Workers KV (the NOTES binding), never in this Worker's memory.
  // After a create or delete, tell clients listening on this handler that the resource list changed.
  registerTools(server, env.NOTES, env.AUTH_DB, () => handler.notify.resourcesChanged());
  registerResources(server, env.NOTES);
  // The prompt only builds a message, so it needs no access to the notes.
  registerPrompts(server);
  return server;
});

// Better Auth, also created once. Its data lives in D1 (AUTH_DB), not in this object.
const auth = createAuth({
  database: env.AUTH_DB,
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  firstCompanyOf: async (userId) => {
    const row = await env.AUTH_DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1",
    )
      .bind(userId)
      .first<{ organizationId: string }>();
    return row?.organizationId ?? null;
  },
});

export default {
  async fetch(request, workerEnv, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth's own routes (sign-in, OAuth authorize/token/register, JWKS) and the
    // discovery documents clients read after a 401: /.well-known/oauth-protected-resource
    // and /.well-known/oauth-authorization-server.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    // The pages a person sees while connecting the server to an AI app.
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage();

    // The MCP endpoint: only with a valid token (see protectedMcp below).
    if (pathname === "/mcp") return protectedMcp(request);
    return handler(request, workerEnv, ctx); // anything else: the handler answers 404
  },
} satisfies ExportedHandler<Env>;

// The resource every token must be issued for: this server's /mcp.
const mcpResource = new URL("/mcp", env.BETTER_AUTH_URL).toString();

// requireMcpAuth checks the bearer token on every /mcp request: its signature (against
// our own JWKS), issuer, audience (it must be for mcpResource), and expiry. With no token
// or a bad one, it answers 401 with a WWW-Authenticate header whose resource_metadata
// points at /.well-known/oauth-protected-resource, which is how Claude and ChatGPT find
// out where to sign in (book lesson 18.3).
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const userId = claims.sub;
    const orgId = claims.org_id;
    const clientId = typeof claims.azp === "string" ? claims.azp : "unknown";
    if (typeof userId !== "string" || typeof orgId !== "string") {
      return forbidden("This token doesn't name a user and a company. Disconnect and connect again.");
    }

    // The role is looked up now, not taken from the token, so a removal or a demotion
    // counts from the very next call.
    const role = await currentRole(env.AUTH_DB, userId, orgId);
    if (!role) {
      return forbidden("You are no longer a member of the company you connected with. Ask its admin, or connect again.");
    }

    const token = request.headers.get("Authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
    const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
    const authInfo = toAuthInfo({ userId, orgId, role }, token, clientId, scopes, claims.exp, mcpResource);
    return handler.fetch(request, { authInfo });
  },
  { resource: mcpResource },
);

// A JSON-RPC error with HTTP 403: the caller is signed in but not allowed. Unlike a 401,
// signing in again with the same account wouldn't help, so the message says what would.
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status: 403 });
}
