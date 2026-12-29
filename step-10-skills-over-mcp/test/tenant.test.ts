import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { companyName, logFields, resolveTenant, tenantEnvelope, tenantEnvelopeSchema, tenantFrom, tenantKey, tenantObjectName, toRole, type TenantContext } from "../src/tenant";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callMcp, callTool, mcpRequest, postMcp, readReply, type ToolReply } from "./mcp-client";

// THE TENANT MODULE (src/tenant.ts): the helpers, then attempts to get past it. The attempts use
// real sign-ins and real tokens, and each first proves the token works, so a refusal means something.

const ali: TenantContext = { orgId: "orgA", userId: "ali", requestId: "req-1", role: "admin", tier: "shared", database: "HYPERDRIVE" };
const sameAliElsewhere: TenantContext = { ...ali, orgId: "orgB" };

describe("names that start with the company", () => {
  it("builds KV keys", () => {
    expect(tenantKey(ali, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(ali, "import", "42")).toBe("org:orgA:import:42");
  });

  it("builds Durable Object names, per person by default or for the whole company", () => {
    expect(tenantObjectName(ali)).toBe("org:orgA:user:ali");
    expect(tenantObjectName(ali, "company")).toBe("org:orgA");
  });

  it("never gives two companies the same name, even for the same person", () => {
    expect(tenantKey(ali, "settings")).not.toBe(tenantKey(sameAliElsewhere, "settings"));
    expect(tenantObjectName(ali)).not.toBe(tenantObjectName(sameAliElsewhere));
  });

  it("escapes the separator, so no part can pretend to be two, or to be another company", () => {
    expect(tenantKey(ali, "a:b")).toBe("org:orgA:a%3Ab");
    expect(tenantKey(ali, "a:b")).not.toBe(tenantKey(ali, "a", "b"));
    expect(tenantKey({ orgId: "orgA:user" }, "ali")).not.toBe(tenantObjectName(ali));
  });

  it("refuses an empty part, which every company with the same bug would share", () => {
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow(/empty part/);
    expect(() => tenantKey(ali, "")).toThrow(/empty part/);
    expect(() => tenantObjectName({ orgId: "orgA", userId: "" })).toThrow(/empty part/);
    expect(() => companyName({ orgId: undefined as unknown as string })).toThrow(/empty part/);
    expect(() => (tenantKey as unknown as (t: TenantContext) => string)(ali)).toThrow(/needs a name/);
  });
});

describe("the tenant envelope", () => {
  it("carries the company, user and request, and leaves the role and tier behind", () => {
    expect(tenantEnvelope(ali)).toEqual({ orgId: "orgA", userId: "ali", requestId: "req-1" });
  });

  it("survives being sent as JSON, and refuses one with a field missing, empty or added", () => {
    const sent = tenantEnvelope(ali);
    expect(tenantEnvelopeSchema.parse(JSON.parse(JSON.stringify(sent)))).toEqual(sent);
    for (const bad of [{ orgId: "orgA", userId: "ali" }, { ...sent, orgId: "" }, { ...sent, role: "admin" }]) {
      expect(tenantEnvelopeSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("gives later work today's role, and nothing at all once the person is removed", async () => {
    const rana = await signUpAndConnect("Rana");
    const envelope = { orgId: rana.orgId, userId: rana.userId, requestId: "req-1" };
    expect(await resolveTenant(env.AUTH_DB, envelope)).toEqual({ ...envelope, role: "admin", tier: "shared", database: "HYPERDRIVE" });
    await setRole(rana, "member");
    expect(await resolveTenant(env.AUTH_DB, envelope)).toMatchObject({ role: "member" });
    await removeFromCompany(rana);
    expect(await resolveTenant(env.AUTH_DB, envelope)).toBe("not_a_member");
  });
});

describe("the tenant context", () => {
  it("gives a role we don't know no access, instead of guessing", async () => {
    expect(["owner", "admin", "member", "superadmin", ""].map(toRole)).toEqual(["admin", "admin", "member", null, null]);
    const odd = await signUpAndConnect("Odd Role");
    await setRole(odd, "superadmin");
    expect((await postMcp(listTools, odd.token)).status).toBe(403);
  });

  it("can't be changed by a tool", async () => {
    const nadia = await signUpAndConnect("Nadia");
    const tenant = await resolveTenant(env.AUTH_DB, { ...nadia, requestId: "req-1" });
    expect(() => Object.assign(tenant as TenantContext, { orgId: "someone-else" })).toThrow(TypeError);
  });

  it("fails when a handler runs without a signed-in caller", () => {
    expect(() => tenantFrom({ http: undefined })).toThrow(/No signed-in caller/);
  });
});

// ---------- attempts that must fail ----------

const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const callWhoAmI = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "who_am_i", arguments: {} } };

const setRole = ({ userId, orgId }: Connection, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, userId, orgId).run();
const removeFromCompany = ({ userId, orgId }: Connection) =>
  env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(userId, orgId).run();
const addToCompany = (userId: string, orgId: string, role: string) =>
  env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();

describe("a removed member's token", () => {
  it("works until the removal and is refused on the very next call", async () => {
    const sara = await signUpAndConnect("Sara");
    expect((await postMcp(callWhoAmI, sara.token)).status).toBe(200);
    await removeFromCompany(sara);
    for (const message of [callWhoAmI, listTools]) {
      const response = await postMcp(message, sara.token);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("no longer a member");
    }
  });

  it("is refused even if they are an admin of another company, and never switches to it", async () => {
    const sara = await signUpAndConnect("Sara");
    const other = await signUpAndConnect("Other Company");
    await addToCompany(sara.userId, other.orgId, "admin");
    // In two companies, the token still speaks for the one it was made for.
    expect((await callTool("who_am_i", {}, 1, sara.token)).structuredContent).toMatchObject({ orgId: sara.orgId });
    await removeFromCompany(sara);
    expect((await postMcp(callWhoAmI, sara.token)).status).toBe(403);
  });
});

describe("a demoted admin", () => {
  it("loses the admin tool on the very next call, with the same token", async () => {
    const omar = await signUpAndConnect("Omar");
    expect((await callTool("list_company_members", {}, 1, omar.token)).isError).toBeFalsy();
    await setRole(omar, "member");
    const refused = await callTool("list_company_members", {}, 1, omar.token);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/^Forbidden \(403\)/);
    expect(JSON.stringify(refused)).not.toContain("omar.");
    // Still a member, so the rest of the server still works.
    expect((await callTool("who_am_i", {}, 1, omar.token)).structuredContent).toMatchObject({ role: "member" });
  });

  it("isn't saved by being an admin of another company", async () => {
    const omar = await signUpAndConnect("Omar");
    const other = await signUpAndConnect("Other Company");
    await addToCompany(omar.userId, other.orgId, "admin");
    await setRole(omar, "member");
    expect((await callTool("list_company_members", {}, 1, omar.token)).isError).toBe(true);
  });
});

describe("naming another company", () => {
  type Tool = { name: string; inputSchema: { additionalProperties?: unknown } };
  const toolsOf = async (who: Connection) => ((await callMcp(1, "tools/list", {}, who.token)) as { result: { tools: Tool[] } }).result.tools;

  // Every field name in a schema, however deep.
  const fieldNames = (schema: unknown): string[] => {
    if (typeof schema !== "object" || schema === null) return [];
    const { properties } = schema as { properties?: object };
    return [...Object.keys(properties ?? {}), ...Object.values(schema).flatMap(fieldNames)];
  };

  it("no tool has a field for a company or a user, and none accepts a field it doesn't have", async () => {
    const tools = await toolsOf(await signUpAndConnect("Reader"));
    expect(tools.length).toBeGreaterThan(0);
    for (const { name, inputSchema } of tools) {
      expect(fieldNames(inputSchema).filter((field) => /org|tenant|company|user|member/i.test(field)), name).toEqual([]);
      expect(inputSchema.additionalProperties, name).toBe(false);
    }
  });

  it("every tool refuses an argument that names another company", async () => {
    const mallory = await signUpAndConnect("Mallory");
    const victim = await signUpAndConnect("Victim Vera");
    for (const { name } of await toolsOf(mallory)) {
      for (const field of ["org_id", "orgId", "company", "user_id"]) {
        const result = await callTool(name, { [field]: victim.orgId }, 1, mallory.token);
        expect(result.isError, `${name} ${field}`).toBe(true);
        expect(result.content[0]!.text, `${name} ${field}`).toContain(field);
        expect(JSON.stringify(result), `${name} ${field}`).not.toContain("Victim Vera");
      }
    }
  });

  it("a header or the address can't choose the company either", async () => {
    const mallory = await signUpAndConnect("Mallory");
    const victim = await signUpAndConnect("Victim Vera");
    const honest = mcpRequest(callWhoAmI, mallory.token);
    const headers = new Headers(honest.headers);
    for (const header of ["X-Tenant", "X-Org-Id"]) headers.set(header, victim.orgId);
    const forged = new Request(`http://localhost:8787/mcp?org_id=${victim.orgId}`, { method: "POST", headers, body: await honest.text() });
    const reply = (await readReply(await exports.default.fetch(forged))) as ToolReply;
    expect(reply.result.structuredContent).toMatchObject({ orgId: mallory.orgId });
  });
});

describe("the log", () => {
  afterEach(() => vi.restoreAllMocks());

  it("gets one line per call, with the company, user and request, and no name or email", async () => {
    const lena = await signUpAndConnect("Lena");
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    await callTool("list_company_members", {}, 1, lena.token);
    await setRole(lena, "member");
    await callTool("list_company_members", {}, 1, lena.token);

    const calls = lines.filter((line) => line.includes('"tool_call"')).map((line) => JSON.parse(line) as Record<string, unknown>);
    const { org, user } = logFields({ ...ali, orgId: lena.orgId, userId: lena.userId });
    expect(calls).toEqual(["ok", "error"].map((outcome) => ({ event: "tool_call", org, user, request: expect.any(String), database: "HYPERDRIVE", tool: "list_company_members", outcome, ms: expect.any(Number) })));
    expect(calls[0]!.request).not.toBe(calls[1]!.request);
    expect(lines.join("\n")).not.toMatch(/lena[ .]|@example/i);
    expect(lines.join("\n")).not.toContain(lena.token);
  });
});
