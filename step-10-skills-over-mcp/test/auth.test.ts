import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { signUpAndConnect } from "./auth-helpers";
import { callTool, postMcp } from "./mcp-client";

const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

describe("signing in to /mcp", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await postMcp(listTools);
    expect(response.status).toBe(401);
    // This header is how Claude and ChatGPT find where to sign in.
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource');
  });

  it("answers 401 for a made-up token", async () => {
    const response = await postMcp(listTools, "not-a-real-token");
    expect(response.status).toBe(401);
  });

  it("publishes the discovery documents the 401 points to", async () => {
    const resource = await exports.default.fetch("http://localhost:8787/.well-known/oauth-protected-resource");
    expect(await resource.json()).toMatchObject({
      resource: "http://localhost:8787/mcp",
      authorization_servers: ["http://localhost:8787/api/auth"],
    });
    const server = await exports.default.fetch("http://localhost:8787/.well-known/oauth-authorization-server/api/auth");
    expect(await server.json()).toMatchObject({
      client_id_metadata_document_supported: true,
      registration_endpoint: "http://localhost:8787/api/auth/oauth2/register",
    });
  });

  it("gives tools the user, company and role from the token, with a personal company as admin", async () => {
    const ayesha = await signUpAndConnect("Ayesha");
    const result = await callTool("who_am_i", {}, 1, ayesha.token);
    expect(result.structuredContent).toEqual({ userId: ayesha.userId, orgId: ayesha.orgId, role: "admin" });
  });

  it("uses the role in the database now, not when the token was issued", async () => {
    const bilal = await signUpAndConnect("Bilal");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(bilal.userId).run();
    const result = await callTool("who_am_i", {}, 1, bilal.token);
    expect(result.structuredContent).toMatchObject({ role: "member" });
  });

  it("refuses a removed member with 403, even with a token that hasn't expired", async () => {
    const sara = await signUpAndConnect("Sara");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(sara.userId).run();
    const response = await postMcp(listTools, sara.token);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("no longer a member");
  });
});
