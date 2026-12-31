import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth } from "./auth/auth";
import { acceptInvitationPage, chooseCompanyPage, consentPage, signInPage } from "./auth/pages";
import { sharedSkills } from "./skills";
import { resolveTenant, withTenant } from "./tenant";
import { registerTools } from "./tools";
import { registerWidgets } from "./widgets";

// Created once per Worker instance, when it starts. It holds no request data, so sharing it is safe.
// It answers on /mcp (the handler's default route) over Streamable HTTP.
const handler = createMcpHandler(() => {
  // Called on every request: a fresh server, so two requests never share an object.
  const server = new McpServer({ name: "learn-mcp-step-10", version: "0.1.0" });
  // Account tools read the sign-in database (D1); sales tools read Neon through src/db.ts.
  // The notes tools, note:// resources and summarize_notes prompt of steps 2 to 4 are gone:
  // this server now answers from sales data.
  registerTools(server, env.AUTH_DB, { adapter: async () => (await auth.$context).adapter, baseURL: env.BETTER_AUTH_URL });
  registerWidgets(server);
  sharedSkills.attach(server);
  return server;
});

// Better Auth, also created once. Its data lives in D1 (AUTH_DB), not in this object.
const auth = createAuth({
  database: env.AUTH_DB,
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  // Every new company starts on the shared database. Only the operator's script can move it (scripts/move-tenant.ts).
  onNewCompany: async (orgId) => {
    await env.AUTH_DB.prepare("INSERT INTO tenants (org_id, tier, database_binding) VALUES (?, 'shared', 'HYPERDRIVE')").bind(orgId).run();
  },
  companiesOf: async (userId) => {
    const { results } = await env.AUTH_DB.prepare("SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt, id")
      .bind(userId)
      .all<{ organizationId: string }>();
    return results.map((row) => row.organizationId);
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
    if (request.method === "GET" && pathname === "/choose-company") return chooseCompanyPage();
    // The page an invitation link opens (invite_member in src/member-tools.ts).
    if (request.method === "GET" && pathname === "/accept-invitation") return acceptInvitationPage();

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

    // The one place a request learns whose it is. Membership and role are looked up now, not
    // taken from the token, so a removal or a demotion counts from the very next call.
    const tenant = await resolveTenant(env.AUTH_DB, { orgId, userId, requestId: crypto.randomUUID() });
    if (tenant === "not_set_up") {
      return forbidden("Your company isn't fully set up on this server yet, so nothing was read or changed. Ask the server's operator to finish setting it up.");
    }
    if (tenant === "not_a_member") {
      return forbidden("You are no longer a member of the company you connected with. Ask its admin, or connect again.");
    }

    const token = request.headers.get("Authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
    const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
    const authInfo = withTenant({ token, clientId, scopes, expiresAt: claims.exp, resource: new URL(mcpResource) }, tenant);
    return handler.fetch(request, { authInfo });
  },
  { resource: mcpResource },
);

// A JSON-RPC error with HTTP 403: the caller is signed in but not allowed. Unlike a 401,
// signing in again with the same account wouldn't help, so the message says what would.
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status: 403 });
}
