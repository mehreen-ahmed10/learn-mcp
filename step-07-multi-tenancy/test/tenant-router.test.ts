import { env, withEnv } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import configText from "../cloudflare.config.ts?raw";
import databasesText from "../scripts/tenant-databases.ts?raw";
import { databaseFor } from "../src/tenant-router";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { asCompany } from "./company-db";
import { callTool, callToolHere, postMcp } from "./mcp-client";
import { asOwner } from "./owner-db";
import { answersOf, loadZebra, ZEBRA_TOTALS } from "./zebra";

// THE TENANT ROUTER (src/tenant-router.ts): two companies, one on the shared database and one on
// its own. They have the same data and the same IDs, so only the router keeps them apart.

const RETAILER = "HYPERDRIVE_RETAILER";
const shared = { tier: "shared", database: "HYPERDRIVE" } as const;
const dedicated = { tier: "enterprise", database: RETAILER } as const;

const tenantRow = (orgId: string) => env.AUTH_DB.prepare("SELECT tier, database_binding AS database FROM tenants WHERE org_id = ?").bind(orgId).first();
const setTenant = (orgId: string, tier: string, database: string) =>
  env.AUTH_DB.prepare("UPDATE tenants SET tier = ?, database_binding = ? WHERE org_id = ?").bind(tier, database, orgId).run();

describe("choosing the database", () => {
  it("sends each tier to its own binding", () => {
    expect(databaseFor(shared)?.connectionString).toBe(env.HYPERDRIVE.connectionString);
    expect(databaseFor(dedicated)?.connectionString).toBe(env.HYPERDRIVE_RETAILER.connectionString);
    expect(env.HYPERDRIVE.connectionString).not.toBe(env.HYPERDRIVE_RETAILER.connectionString);
  });

  it.each([
    ["an enterprise company pointed at the shared database", { tier: "enterprise", database: "HYPERDRIVE" }],
    ["a shared company pointed at someone's own database", { tier: "shared", database: RETAILER }],
    ["a binding that doesn't exist", { tier: "enterprise", database: "HYPERDRIVE_NOBODY" }],
    ["a binding that isn't a business database", { tier: "enterprise", database: "AUTH_DB" }],
    ["a tier we don't know", { tier: "gold", database: "HYPERDRIVE" }],
  ])("gives nothing, never the shared database, for %s", (_what, tenant) => {
    expect(databaseFor(tenant as Parameters<typeof databaseFor>[0])).toBeNull();
  });
});

describe("the tenants table", () => {
  it("gets a row for every new company, on the shared database", async () => {
    const nida = await signUpAndConnect("Nida");
    expect(await tenantRow(nida.orgId)).toEqual(shared);
  });

  it("refuses a tier and a binding that don't match, and one database for two companies", async () => {
    const [a, b] = await Promise.all([signUpAndConnect("First"), signUpAndConnect("Second")]);
    await expect(setTenant(a.orgId, "enterprise", "HYPERDRIVE")).rejects.toThrow(/CHECK/);
    await expect(setTenant(a.orgId, "shared", RETAILER)).rejects.toThrow(/CHECK/);
    await setTenant(a.orgId, "enterprise", RETAILER);
    await expect(setTenant(b.orgId, "enterprise", RETAILER)).rejects.toThrow(/UNIQUE/);
    await setTenant(a.orgId, "shared", "HYPERDRIVE"); // the retailer's binding is free again
  });
});

describe("a company that isn't fully set up", () => {
  afterEach(() => vi.restoreAllMocks());
  const whoAmI = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "who_am_i", arguments: {} } };

  it.each([
    ["has no row in tenants", (orgId: string) => env.AUTH_DB.prepare("DELETE FROM tenants WHERE org_id = ?").bind(orgId).run()],
    ["names a database this server doesn't have", (orgId: string) => setTenant(orgId, "enterprise", "HYPERDRIVE_NOBODY")],
  ])("is refused with a clear message when it %s", async (_what, breakIt) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const hina = await signUpAndConnect("Hina");
    await breakIt(hina.orgId);
    const response = await postMcp(whoAmI, hina.token);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("isn't fully set up");
    expect(log.mock.calls.join()).toContain("tenant_not_set_up"); // so the operator can find it
  });
});

describe("nobody else knows about tiers", () => {
  const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("only the tenant module and the router mention a tier or a Hyperdrive binding", () => {
    const allowed = ["../src/tenant.ts", "../src/tenant-router.ts", "../src/index.ts"]; // index.ts puts a new company on shared
    const mentions = Object.entries(sources).filter(([, code]) => /\btier\b|HYPERDRIVE|\bdatabaseFor\b|tenant\.database|enterprise/.test(code));
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    expect(mentions.map(([file]) => file).filter((file) => !allowed.includes(file))).toEqual([]);
  });

  it("only the tenant module opens a transaction, and tools never import the database code that does", () => {
    const users = Object.entries(sources).filter(([file, code]) => file !== "../src/db.ts" && /\b(withDb|inTransaction)\b/.test(code));
    expect(users.map(([file]) => file)).toEqual(["../src/tenant.ts"]);
  });

  it("every Hyperdrive binding is in the scripts' list, so its migrations are never forgotten", () => {
    const bindings = [...configText.matchAll(/^\s*(HYPERDRIVE\w*): bindings\.hyperdrive/gm)].map((m) => m[1]);
    const listed = [...databasesText.matchAll(/binding: "(\w+)"/g)].map((m) => m[1]);
    expect(bindings.length).toBeGreaterThanOrEqual(2);
    expect(listed.sort()).toEqual(bindings.sort());
  });
});

describe.skipIf(!env.TEST_OWNER_URL)("a shared company and an enterprise company, side by side", () => {
  let distributor: Connection; // shared
  let retailer: Connection; // enterprise
  beforeAll(async () => {
    [distributor, retailer] = await Promise.all([signUpAndConnect("Zara"), signUpAndConnect("Zara")]);
    await setTenant(retailer.orgId, "enterprise", RETAILER);
    await loadZebra(distributor.orgId);
    await loadZebra(retailer.orgId, env.TEST_RETAILER_OWNER_URL);
  });

  // As the owner, who sees every row: how many orders each company has in each database.
  const ordersIn = (url: string) =>
    asOwner(async (db) => {
      const { rows } = await db.query<{ org_id: string; n: number }>("SELECT org_id, count(*)::int AS n FROM orders WHERE org_id = ANY($1) GROUP BY org_id", [[distributor.orgId, retailer.orgId]]);
      return Object.fromEntries(rows.map((r) => [r.org_id, r.n]));
    }, url);

  it("has the same migrations in both databases", async () => {
    const applied = (url: string) => asOwner(async (db) => (await db.query("SELECT filename, checksum FROM schema_migrations ORDER BY filename")).rows, url);
    const inShared = await applied(env.TEST_OWNER_URL);
    expect(inShared.length).toBeGreaterThanOrEqual(7);
    expect(await applied(env.TEST_RETAILER_OWNER_URL)).toEqual(inShared);
  });

  it("answers overlapping calls from both, each from its own database", async () => {
    // The retailer gets one more order, in its own database only, so the two answers differ.
    const order = { customer: "Quill House", items: [{ product: "Zebra Pen", quantity: 1 }], order_date: "2026-05-01" };
    expect((await callTool("create_order", order, 1, retailer.token)).isError).toBeFalsy();
    expect(await ordersIn(env.TEST_OWNER_URL)).toEqual({ [distributor.orgId]: 3 });
    expect(await ordersIn(env.TEST_RETAILER_OWNER_URL)).toEqual({ [retailer.orgId]: 4 });

    const totals = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => (await callTool("get_sales_summary", { group_by: "month" }, i, i % 2 ? retailer.token : distributor.token)).structuredContent!.totals as object),
    );
    totals.forEach((total, i) => expect(total).toMatchObject(i % 2 ? { orders: 4, revenue: ZEBRA_TOTALS.revenue + 50 } : ZEBRA_TOTALS));
    await asOwner((db) => db.query("DELETE FROM orders WHERE org_id = $1 AND order_id = 'SO-10004'", [retailer.orgId]), env.TEST_RETAILER_OWNER_URL);
  });

  it("gives the same answer to every call on both tiers, so no tool behaves differently", async () => {
    const [onShared, onDedicated] = await Promise.all([distributor, retailer].map((who) => answersOf(who, (tool, args) => callTool(tool, args, 1, who.token))));
    const different = onShared!.filter(([, answer], i) => JSON.stringify(answer) !== JSON.stringify(onDedicated![i]![1])).map(([label]) => label);
    expect(different).toEqual([]);
  });

  it("still has row-level security on in the dedicated database, if the router ever sent the wrong company there", async () => {
    const seen = (orgId: string | null) => asCompany(orgId, async (db) => (await db.query("SELECT 1 FROM orders")).rowCount, env.HYPERDRIVE_RETAILER);
    expect(await seen(retailer.orgId)).toBeGreaterThan(0);
    expect(await seen(distributor.orgId)).toBe(0);
    expect(await seen(null)).toBe(0);
  });

  it("fails, and writes nothing to the shared database, when the retailer's database is gone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = await ordersIn(env.TEST_OWNER_URL);
    const down = { ...env, HYPERDRIVE_RETAILER: { connectionString: "postgresql://nobody:nothing@localhost:1/none" } };
    const order = { customer: "Quill House", items: [{ product: "Zebra Pen", quantity: 1 }] };
    const [theirs, ours] = (await withEnv(down, () => Promise.all([callToolHere("create_order", order, retailer.token), callToolHere("list_orders", {}, distributor.token)]))) as Awaited<ReturnType<typeof callTool>>[];
    vi.restoreAllMocks();
    expect(theirs!.isError).toBe(true);
    expect(theirs!.content[0]!.text).toContain("not saved");
    expect(ours!.isError).toBeFalsy(); // the other companies don't notice
    expect(await ordersIn(env.TEST_OWNER_URL)).toEqual(before);
  });
});
