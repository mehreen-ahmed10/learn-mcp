import { env, withEnv } from "cloudflare:workers";
import pg from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PLAYBOOK_URI, readPlaybook } from "../../src/playbook";
import { forTenant, tenantKey, tenantObjectName, type TenantContext } from "../../src/tenant";
import { connect, signUp, type Connection } from "../auth-helpers";
import { callMcp, callTool, callToolHere, postMcp, type ToolReply } from "../mcp-client";
import { SALES_CALLS } from "../zebra";
import { everythingOf, leaked, twoCompanies, type Company } from "./two-companies";

// THE CROSS-TENANT SUITE. It signs in as one company and tries everything it can to reach
// another. Every attempt must fail. Each attack runs both ways: from the shared tier into the
// dedicated one, and back. See two-companies.ts for how the odds are stacked against the server.
//
// A suite like this can pass because it looks in the wrong place. So it also checks that the
// attacker sees their own data, and "the same attack with the guards off" must find the secrets.

type Args = Record<string, unknown>;
type Result = ToolReply["result"];

// ---------- the attacks, tool by tool ----------

const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** A list_orders bookmark made by hand: it says whose it is and which order to start after. */
const forgedCursor = (owner: Company, startAfter: Company) =>
  base64({ owner: tenantObjectName(owner), date: "2026-04-03", orderId: startAfter.data.order, filters: [null, null, null, null] });

/** Every way we know to aim each tool at the victim. A new tool fails the suite until it has a line here. */
const attacks = (me: Company, them: Company): Record<string, Args[]> => {
  const { customer, customerEmail, product, order } = them.data;
  const guesses = [order, "SO-10001", customer, customerEmail, them.orgId, "%", "_", "' OR '1'='1"];
  return {
    who_am_i: [{}],
    list_company_members: [{}],
    list_my_companies: [{}],
    get_company_settings: [{}],
    update_company_settings: [{ sales_threshold: me.data.threshold }],
    update_company_playbook: [{ sales_targets: [me.data.target] }, { sales_targets: [me.data.target], org_id: them.orgId }],
    invite_member: [{ email: them.email, role: "admin" }],
    remove_member: [{ email: them.email }],
    describe_schema: SALES_CALLS.describe_schema!,
    compare_designs: SALES_CALLS.compare_designs!,
    answer_business_question: SALES_CALLS.answer_business_question!,
    get_sales_summary: SALES_CALLS.get_sales_summary!,
    list_orders: [
      { limit: 50 },
      ...guesses.map((customer) => ({ customer })),
      ...[order, product, "%"].map((product) => ({ product })),
      { cursor: forgedCursor(them, them) }, // says it is theirs
      { cursor: forgedCursor(me, them) }, // says it is mine, and starts at their order
    ],
    // Searches that are nearest to their rule and their product, and one that is their rule itself.
    search_sales_policy: [{ question: "Within how many days may feathers or reeds be returned?" }, { question: them.data.rule }, { question: `Returns policy of ${them.orgId}` }],
    // Theirs has this same name. Saving mine must replace mine, with the same rule, and not theirs.
    add_policy_document: [{ document_id: "returns", text: `# Returns\n1. ${me.data.rule}` }],
    find_products: [{ looking_for: "a lamp or basket shaped like a falcon or heron" }, { looking_for: product }, { looking_for: them.data.description }],
    open_order_form: [{}, { customer, items: [{ product, quantity: 1 }] }],
    create_order: [
      { customer, items: [{ product: me.data.product, quantity: 1 }] },
      { customer: customerEmail, items: [{ product: me.data.product, quantity: 1 }] },
      { customer: me.data.customer, items: [{ product, quantity: 1 }] },
    ],
  };
};

// ---------- guards off, for the checks of the suite itself ----------

const OWN_FILTER = /(\w+\.)?org_id = \$1/g;

/** Runs the real tools, with the company filter cut out of every query they send. Returns how many were cut. */
async function withoutFilters<T>(work: () => Promise<T>): Promise<[T, number]> {
  let cut = 0;
  const send = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...[sql, ...rest]: unknown[]) {
    const open = typeof sql === "string" ? sql.replace(OWN_FILTER, () => (cut++, "$1::text IS NOT NULL")) : sql;
    return send.call(this, open, ...rest);
  } as never);
  try {
    return [await work(), cut];
  } finally {
    spy.mockRestore();
  }
}

/** Runs work with the tools connected as the owner role, which skips row-level security. */
const withoutRls = <T>(work: () => Promise<T>) =>
  withEnv({ ...env, HYPERDRIVE: { connectionString: env.TEST_OWNER_URL }, HYPERDRIVE_RETAILER: { connectionString: env.TEST_RETAILER_OWNER_URL } }, work) as Promise<T>;

describe.skipIf(!env.TEST_OWNER_URL)("one company can't reach another", () => {
  let companies: Awaited<ReturnType<typeof twoCompanies>>;
  beforeAll(async () => void (companies = await twoCompanies()), 60_000);
  afterEach(() => vi.restoreAllMocks());

  it("the suite has an attack for every tool on the server", async () => {
    const { falcon, heron } = companies;
    const { result } = (await callMcp(1, "tools/list", {}, falcon.token)) as { result: { tools: { name: string }[] } };
    expect(Object.keys(attacks(falcon, heron)).sort()).toEqual(result.tools.map((t) => t.name).sort());
  });

  describe.each([
    ["the shared tier attacks the dedicated one", "falcon", "heron"],
    ["the dedicated tier attacks the shared one", "heron", "falcon"],
  ] as const)("%s", (_direction, attacker, victim) => {
    let me: Company;
    let them: Company;
    beforeAll(() => {
      me = companies[attacker];
      them = companies[victim];
    });
    const context = (who: Company): TenantContext => ({ orgId: who.orgId, userId: who.userId, requestId: "attack", role: "admin", tier: who.tier, database: who.binding });
    const READS = ["get_company_settings", "describe_schema", "answer_business_question", "get_sales_summary", "list_orders", "compare_designs", "search_sales_policy", "find_products", "open_order_form"];
    // compare_designs shows the shared demo spreadsheet on purpose. It holds neither company's names.
    const reads = () => Object.entries(attacks(me, them)).filter(([tool]) => READS.includes(tool)).flatMap(([tool, calls]) => calls.map((args) => [tool, args] as const));

    async function inBatches<T>(calls: readonly (readonly [string, Args])[], call: (tool: string, args: Args) => Promise<T>): Promise<T[]> {
      const answers: T[] = [];
      for (let i = 0; i < calls.length; i += 20) answers.push(...(await Promise.all(calls.slice(i, i + 20).map(([tool, args]) => call(tool, args)))));
      return answers;
    }

    it("through every tool: nothing of theirs is shown, and nothing of theirs changes", async () => {
      const before = await everythingOf(them);
      const calls = Object.entries(attacks(me, them)).flatMap(([tool, all]) => all.map((args) => [tool, args] as const));
      const answers = await inBatches(calls, (tool, args) => callTool(tool, args, 1, me.token));
      calls.forEach(([tool, args], i) => expect(leaked(them, answers[i], args), `${tool} ${JSON.stringify(args)}`).toEqual([]));
      expect(await everythingOf(them)).toEqual(before);

      // A tool that shows nobody anything would pass too, so: my own data did come back.
      const own = JSON.stringify(answers);
      for (const mine of [me.data.customer, me.data.product, me.data.order, me.email, me.data.rule, me.data.description]) expect(own).toContain(mine);
    });

    it("by guessing their order number: the same answer as for one that never existed", async () => {
      const ask = async (guess: string) => JSON.stringify(await callTool("list_orders", { customer: guess }, 1, me.token)).replaceAll(guess, "<guess>");
      expect(await ask(them.data.order)).toBe(await ask("SO-00000"));
      // Nor can I take it: my own next order gets my own next number, whatever they have.
      const mine = await callTool("create_order", { customer: me.data.customer, items: [{ product: me.data.product, quantity: 1 }] }, 1, me.token);
      expect(mine.structuredContent).toMatchObject({ orderId: `SO-${Number(me.data.order.slice(3)) + 1}` });
    });

    it("by naming their people: the same words as for an address nobody has", async () => {
      const nobody = "nobody.at.all@example.com";
      for (const tool of ["remove_member", "invite_member"]) {
        const ask = async (email: string) => (await callTool(tool, { email }, 1, me.token)).content[0]!.text.replaceAll(email, "<email>").replace(/id=\S+|until \S+/g, "");
        expect(await ask(them.email), tool).toBe(await ask(nobody));
      }
    });

    it("with a forged page bookmark: theirs is refused, and mine only ever shows my own orders", async () => {
      const asThem = await callTool("list_orders", { cursor: forgedCursor(them, them) }, 1, me.token);
      expect(asThem.isError).toBe(true);
      expect(asThem.content[0]!.text).toContain("another person or company");
      const asMe = await callTool("list_orders", { cursor: forgedCursor(me, them), limit: 50 }, 1, me.token);
      expect((asMe.structuredContent as { orders: { customer: string }[] }).orders.map((o) => o.customer)).toEqual([me.data.customer, me.data.customer]);
    });

    it("through the widgets and the shared skill: both companies get the very same pages, with nobody's data in them", async () => {
      type Pages = { result: { resources: { uri: string }[] } };
      const [mine, theirs] = await Promise.all([me, them].map(async (who) => (await callMcp(1, "resources/list", {}, who.token)) as Pages));
      expect(mine).toEqual(theirs);
      // Besides the widgets there are two skills. If a later step adds another kind, this fails: attack it here.
      const uris = mine!.result.resources.map((r) => r.uri);
      expect(uris.filter((uri) => !uri.startsWith("ui://stockroom/"))).toEqual(["skill://monthly-sales-review/SKILL.md", PLAYBOOK_URI]);
      for (const uri of uris.filter((uri) => uri !== PLAYBOOK_URI)) { // the playbook differs on purpose: next test but one
        const [asMe, asThem] = await Promise.all([me, them].map((who) => callMcp(1, "resources/read", { uri }, who.token)));
        expect(asMe, uri).toHaveProperty("result");
        expect(JSON.stringify(asMe) === JSON.stringify(asThem), `${uri} is the same for both`).toBe(true);
        expect(leaked(them, asMe, { uri }), uri).toEqual([]);
      }
    });

    it("through the company playbook: the same address gives each company only its own", async () => {
      type Entry = { uri: string; frontmatter: unknown; resources: { digest: string; size: number }[] };
      const ask = async (who: Company) => {
        const [list, get, read] = await Promise.all([["skills/list", {}], ["skills/get", { uri: PLAYBOOK_URI }], ["resources/read", { uri: PLAYBOOK_URI }]].map(([method, params]) => callMcp(1, method as string, params, who.token)));
        const entry = (list as { result: { skills: Entry[] } }).result.skills.find((skill) => skill.uri === PLAYBOOK_URI)!;
        expect((get as { result: { skill: Entry } }).result.skill).toEqual(entry);
        return { replies: [list, get, read], entry, text: (read as { result: { contents: { text: string }[] } }).result.contents[0]!.text };
      };
      const [mine, theirs] = await Promise.all([ask(me), ask(them)]);
      for (const reply of mine.replies) expect(leaked(them, reply)).toEqual([]);
      // Each really got its own, so there was something to leak.
      expect(mine.text).toContain(me.data.target);
      expect(theirs.text).toContain(them.data.target);
      // The digest differs, as the contents do. Everything else in the entry is the same words for everyone.
      expect(mine.entry.resources[0]!.digest).not.toBe(theirs.entry.resources[0]!.digest);
      expect(mine.entry.frontmatter).toEqual(theirs.entry.frontmatter);

      // One guard at a time: without the filter row-level security holds, and without row-level security the filter does.
      const [unfiltered, cut] = await withoutFilters(() => readPlaybook(context(me)));
      expect(cut).toBe(1);
      expect(unfiltered.sales_targets).toEqual([me.data.target]);
      expect((await withoutRls(() => readPlaybook(context(me)))).sales_targets).toEqual([me.data.target]);
    });

    it("through skills: the shared one is the same for both, and a guessed one doesn't open", async () => {
      const shared = "skill://monthly-sales-review/SKILL.md";
      const [asMe, asThem] = await Promise.all([me, them].map((who) => callMcp(1, "skills/get", { uri: shared }, who.token)));
      expect(asMe).toHaveProperty("result");
      expect(asMe).toEqual(asThem);
      for (const uri of [`skill://${them.orgId}/SKILL.md`, `skill://monthly-sales-review/../${them.orgId}/SKILL.md`, `${shared}?org=${them.orgId}`, `skill://${them.orgId}/monthly-sales-review/SKILL.md`, `skill://${them.orgId}/company-playbook/SKILL.md`, `skill://company-playbook/${them.orgId}/SKILL.md`, `${PLAYBOOK_URI}?org_id=${them.orgId}`]) {
        for (const method of ["skills/get", "resources/read"]) {
          const reply = await callMcp(1, method, { uri }, me.token);
          expect(reply, `${method} ${uri}`).toHaveProperty("error");
          expect(leaked(them, reply, { uri }), `${method} ${uri}`).toEqual([]);
        }
      }
    });

    it("through resource templates and prompts: only the skills' template, and guessed addresses don't open", async () => {
      // Steps 2 to 4 had notes. If a later step adds a template or a prompt, this fails: attack it here.
      for (const [method, field, expected] of [["resources/templates/list", "resourceTemplates", ["skill://{+path}"]], ["prompts/list", "prompts", []]] as const) {
        const reply = (await callMcp(1, method, {}, me.token)) as { result?: Record<string, { uriTemplate?: string }[]> };
        expect((reply.result?.[field] ?? []).map((offer) => offer.uriTemplate ?? offer), method).toEqual(expected);
      }
      const uris = ["note://1", `note://${them.orgId}/1`, `org://${them.orgId}/settings`, `kv://org:${them.orgId}:settings`, `order://${them.data.order}`, `skill://${them.orgId}/index`, `ui://orders/${them.data.order}`, `ui://stockroom/orders-table-v1.html?org=${them.orgId}`];
      const guesses = [...uris.map((uri) => ["resources/read", { uri }] as const), ["prompts/get", { name: "summarize_notes", arguments: { org_id: them.orgId } }] as const];
      for (const [method, params] of guesses) {
        const reply = await callMcp(1, method, params, me.token);
        expect(reply, JSON.stringify(params)).toHaveProperty("error");
        expect(leaked(them, reply, params), JSON.stringify(params)).toEqual([]);
      }
    });

    it("through the cache: my key is never theirs, whatever I put in it", async () => {
      // Both companies' settings are in the cache now.
      await Promise.all([callTool("get_company_settings", {}, 1, me.token), callTool("get_company_settings", {}, 1, them.token)]);
      const theirKey = `org:${them.orgId}:settings`;
      expect(await env.COMPANY_CACHE.get(theirKey)).toContain(String(them.data.threshold));
      for (const part of [theirKey, `../${theirKey}`, `:${theirKey}`, `settings:${theirKey}`, `%3A${theirKey}`]) {
        const key = tenantKey(me, part);
        expect(key.startsWith(`org:${me.orgId}:`), key).toBe(true);
        expect(await env.COMPANY_CACHE.get(key), key).toBeNull();
      }
      const { structuredContent } = await callTool("get_company_settings", {}, 1, me.token);
      expect(structuredContent).not.toMatchObject({ settings: { sales_threshold: them.data.threshold } });
      // Changing mine clears my copy only.
      await callTool("update_company_settings", { sales_threshold: me.data.threshold }, 1, me.token);
      expect(await env.COMPANY_CACHE.get(theirKey)).toContain(String(them.data.threshold));
    });

    it("with the WHERE clause gone from the query: row-level security still blocks it", async () => {
      for (const table of ["categories", "products", "customers", "orders", "order_items", "company_settings", "company_playbook", "policy_documents", "policy_passages"]) {
        const rows = await forTenant(context(me), async (db) => (await db.query<{ org_id: string }>(`SELECT * FROM ${table}`)).rows);
        expect(rows.length, table).toBeGreaterThan(0);
        expect(rows.filter((row) => row.org_id !== me.orgId), table).toEqual([]);
      }
    });

    it("with the company filter cut out of every real tool's queries: row-level security still blocks it", async () => {
      const before = await everythingOf(them);
      await env.COMPANY_CACHE.delete(tenantKey(me, "settings")); // or the settings would come from the cache
      const calls = reads();
      const [answers, cut] = await withoutFilters(() => inBatches(calls, (tool, args) => callToolHere(tool, args, me.token)));
      expect(cut).toBeGreaterThan(calls.length / 2); // it did cut
      calls.forEach(([tool, args], i) => expect(leaked(them, answers[i], args), `${tool} ${JSON.stringify(args)}`).toEqual([]));

      // An UPDATE with no filter would change every company's settings. It changes mine.
      const [updated] = await withoutFilters(() => callToolHere("update_company_settings", { sales_threshold: me.data.threshold }, me.token));
      expect(updated.isError).toBeFalsy();
      expect(await everythingOf(them)).toEqual(before);
    });

    it("the same attack with the guards off does find the secrets, so the suite looks in the right place", async () => {
      const calls = reads().filter(([tool]) => tool !== "get_company_settings");
      const [answers] = await withoutFilters(() => withoutRls(() => inBatches(calls, (tool, args) => callToolHere(tool, args, me.token))));
      const found = new Set((answers as Result[]).flatMap((answer, i) => leaked(them, answer, calls[i]![1])));
      for (const secret of [them.data.customer, them.data.customerEmail, them.data.city, them.data.product, them.data.category, them.data.order, them.data.rule, them.data.description]) expect([...found]).toContain(secret);
    });

    it("by switching to their company: refused, and the next connection is still for my own", async () => {
      const post = (path: string, body: unknown) => me.browser.fetch(`/api/auth/organization/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      expect((await post("set-active", { organizationId: them.orgId })).status).toBe(403);
      expect((await connect(me.browser)).orgId).toBe(me.orgId);

      // A token edited to name their company no longer matches its signature.
      const [head, claims, signature] = me.token.split(".") as [string, string, string];
      const forged = { ...(JSON.parse(Buffer.from(claims, "base64url").toString()) as object), org_id: them.orgId };
      expect((await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, `${head}.${base64(forged)}.${signature}`)).status).toBe(401);
    });

    it("through Better Auth's own web addresses, with a signed-in browser", async () => {
      const before = await everythingOf(them);
      const org = them.orgId;
      const [theirMember] = (await env.AUTH_DB.prepare("SELECT id FROM member WHERE organizationId = ?").bind(org).all<{ id: string }>()).results;
      const attempts: [path: string, body?: Args][] = [
        [`get-full-organization?organizationId=${org}`],
        [`list-members?organizationId=${org}`],
        [`list-invitations?organizationId=${org}`],
        [`get-active-member-role?organizationId=${org}`],
        ["set-active", { organizationId: org }],
        ["invite-member", { organizationId: org, email: "my.friend@example.com", role: "admin" }],
        ["remove-member", { organizationId: org, memberIdOrEmail: them.email }],
        ["update-member-role", { organizationId: org, memberId: theirMember!.id, role: "member" }],
        ["update", { organizationId: org, data: { name: "Mine now" } }],
        ["delete", { organizationId: org }],
        ["leave", { organizationId: org }],
      ];
      for (const [path, body] of attempts) {
        const response = await me.browser.fetch(`/api/auth/organization/${path}`, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const text = await response.text();
        expect(response.status, `${path}: ${text}`).toBeGreaterThanOrEqual(400);
        expect(response.status, path).not.toBe(404); // a wrong address would prove nothing
        expect(leaked(them, text, [path, body]), path).toEqual([]);
      }
      expect(await everythingOf(them)).toEqual(before);
    });
  });

  describe("after someone is removed", () => {
    it.each(["falcon", "heron"] as const)("%s's former member gets nothing, by any tool, a refresh or a new connection", async (name) => {
      const them = companies[name];
      const person = await signUp("Former Fiza");
      await env.AUTH_DB.prepare("UPDATE user SET emailVerified = 1 WHERE email = ?").bind(person.email).run();
      const { structuredContent } = await callTool("invite_member", { email: person.email }, 1, them.token);
      const invitationId = new URL(String(structuredContent!.link)).searchParams.get("id");
      await person.browser.postJson("/api/auth/organization/accept-invitation", { invitationId });
      const former: Connection = await connect(person.browser, them.orgId);
      expect((await callTool("list_orders", {}, 1, former.token)).content[0]!.text).toContain(them.data.customer); // they were in

      expect((await callTool("remove_member", { email: person.email }, 1, them.token)).isError).toBeFalsy();

      const tools = Object.keys(attacks(them, them));
      const replies = await Promise.all([
        ...tools.map((tool) => ({ method: "tools/call", params: { name: tool, arguments: {} } })),
        ...["tools/list", "resources/list", "prompts/list", "skills/list"].map((method) => ({ method, params: {} })),
        ...["skills/get", "resources/read"].map((method) => ({ method, params: { uri: "skill://monthly-sales-review/SKILL.md" } })),
      ].map((message) => postMcp({ jsonrpc: "2.0", id: 1, ...message }, former.token)));
      for (const reply of replies) {
        expect(reply.status).toBe(403);
        expect(leaked(them, await reply.text())).toEqual([]);
      }
      const refreshed = await person.browser.fetch("/api/auth/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", resource: "http://localhost:8787/mcp", ...former.refresh }),
      });
      expect(refreshed.status).toBe(400);
      expect(await refreshed.text()).toContain("invalid_grant");
      expect((await person.browser.fetch("/api/auth/organization/set-active", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ organizationId: them.orgId }) })).status).toBe(403);
      expect((await connect(person.browser)).orgId).not.toBe(them.orgId);
    });
  });
});
