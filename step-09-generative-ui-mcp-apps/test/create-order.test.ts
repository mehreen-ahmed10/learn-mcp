import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callMcp, callTool } from "./mcp-client";
import { asOwner } from "./owner-db";
import { seedCompany } from "./sales-helpers";

type Saved = { orderId: string; date: string; customer: string; customerEmail: string; items: { product: string; quantity: number; unitPrice: number; lineTotal: number }[]; total: number };

const OIL = { product: "Cooking Oil 1L", quantity: 10 };

describe.skipIf(!env.TEST_OWNER_URL)("create_order", () => {
  let ayesha: Connection;
  beforeAll(async () => {
    ayesha = await signUpAndConnect("Ayesha");
    await seedCompany(ayesha.orgId);
  });

  const newCompany = async (name: string) => {
    const who = await signUpAndConnect(name);
    await seedCompany(who.orgId);
    return who;
  };
  const create = async (args: Record<string, unknown>, who = ayesha) => {
    const result = await callTool("create_order", args, 1, who.token);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return result.structuredContent as Saved;
  };
  /** Sends an order that must be refused, checks that nothing was saved, and returns the message. */
  const refused = async (args: Record<string, unknown>, who = ayesha) => {
    const before = await counts(who.orgId);
    const result = await callTool("create_order", args, 1, who.token);
    expect(result.isError).toBe(true);
    expect(await counts(who.orgId)).toEqual(before);
    return result.content[0]!.text;
  };
  const counts = (orgId: string) =>
    asOwner(async (db) => (await db.query("SELECT (SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders, (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS items", [orgId])).rows[0]);

  it("is marked as a tool that writes, adds only, and isn't safe to repeat", async () => {
    const reply = (await callMcp(1, "tools/list", {}, ayesha.token)) as { result: { tools: { name: string; annotations?: object }[] } };
    expect(reply.result.tools.find((t) => t.name === "create_order")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });

  it("saves the order and its lines with the next number and today's catalog prices", async () => {
    const who = await newCompany("Farah");
    const saved = await create({ customer: "indus traders", items: [OIL, { product: "ghee 1kg", quantity: 2 }], order_date: "2026-12-20" }, who);
    expect(saved).toMatchObject({ orderId: "SO-10153", date: "2026-12-20", customer: "Indus Traders" });
    const rows = await asOwner(async (db) =>
      (await db.query(
        `SELECT p.name AS product, i.quantity, i.unit_price::float8 AS "unitPrice", (i.quantity * p.list_price)::float8 AS "lineTotal"
           FROM order_items i JOIN products p USING (org_id, product_id) WHERE org_id = $1 AND order_id = 'SO-10153' ORDER BY p.name`, [who.orgId])).rows);
    expect(rows).toEqual(saved.items);
    expect(saved.items[0]).toEqual({ product: "Cooking Oil 1L", quantity: 10, unitPrice: 620, lineTotal: 6200 });
    expect(saved.total).toBe(rows.reduce((sum, r) => sum + r.lineTotal, 0));
  });

  it("keeps the price of the day when the catalog price changes later, and shows up in list_orders", async () => {
    const who = await newCompany("Gul");
    const { orderId } = await create({ customer: "Indus Traders", items: [OIL] }, who);
    await asOwner((db) => db.query("UPDATE products SET list_price = 999 WHERE org_id = $1 AND name = 'Cooking Oil 1L'", [who.orgId]));
    const page = await callTool("list_orders", { limit: 1 }, 2, who.token);
    expect((page.structuredContent as { orders: object[] }).orders[0]).toMatchObject({ orderId, items: ["10 x Cooking Oil 1L"], total: 6200 });
  });

  it("gives ten orders created at the same moment ten different numbers", async () => {
    const who = await newCompany("Hina");
    const saved = await Promise.all(Array.from({ length: 10 }, () => create({ customer: "Indus Traders", items: [OIL] }, who)));
    expect(saved.map((s) => s.orderId).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `SO-${10153 + i}`));
  });

  it("saves nothing when a line fails after the order was inserted", async () => {
    const who = await newCompany("Iqra");
    // A trigger that breaks order lines for this one company: the header goes in, then the lines fail.
    await asOwner((db) =>
      db.query(`CREATE FUNCTION break_lines() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'secret detail'; END $$;
                CREATE TRIGGER break_lines BEFORE INSERT ON order_items FOR EACH ROW WHEN (NEW.org_id = '${who.orgId}') EXECUTE FUNCTION break_lines();`),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const message = await refused({ customer: "Indus Traders", items: [OIL] }, who);
      expect(message).toContain("The order was not saved");
      expect(message).not.toContain("secret detail");
      // The log says which company, user and request, which tool and Postgres's code for the failure, and nothing else.
      expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([{ event: "tool_failed", org: `org:${who.orgId}`, user: who.userId, request: expect.any(String), database: "HYPERDRIVE", tool: "create_order", failure: "P0001" }]);
    } finally {
      log.mockRestore();
      await asOwner((db) => db.query("DROP FUNCTION break_lines CASCADE"));
    }
    expect((await create({ customer: "Indus Traders", items: [OIL] }, who)).orderId).toBe("SO-10153");
  });

  it("reports an unknown customer and an unknown product together, with names to choose from", async () => {
    const message = await refused({ customer: "Indus Trading", items: [{ product: "Cooking Oil 5L", quantity: 1 }] });
    expect(message).toMatch(/No customer called "Indus Trading"\. Names in your company include: Indus Traders/);
    expect(message).toMatch(/No product called "Cooking Oil 5L"\. Names in your company include: .*Cooking Oil 1L/);
  });

  it("asks for the email when two customers share a name, and accepts it", async () => {
    const who = await newCompany("Javeria");
    await asOwner((db) => db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 900, 'Indus Traders', 'second@indus.example', 'Multan')", [who.orgId]));
    expect(await refused({ customer: "Indus Traders", items: [OIL] }, who)).toContain("second@indus.example");
    expect((await create({ customer: "SECOND@indus.example", items: [OIL] }, who)).customerEmail).toBe("second@indus.example");
  });

  it("the order form opens with what the user said, saves nothing, and gives names that create_order accepts", async () => {
    type Form = { customers: { name: string; email: string | null }[]; products: { name: string; price: number }[]; draft: object };
    const who = await newCompany("Maryam");
    await asOwner((db) => db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 900, 'indus traders', 'second@indus.example', 'Multan')", [who.orgId]));
    const before = await counts(who.orgId);
    const result = await callTool("open_order_form", { customer: "Indus", items: [{ product: "Ghee 1kg" }], order_date: "2026-12-20" }, 1, who.token);
    const form = result.structuredContent as Form;
    expect(form.draft).toEqual({ customer: "Indus", items: [{ product: "Ghee 1kg", quantity: null }], date: "2026-12-20" });
    expect(form.products).toContainEqual({ name: "Cooking Oil 1L", price: 620 });
    expect(await counts(who.orgId)).toEqual(before);

    // Only the two customers who share a name come with an email. That email picks the right one.
    expect(form.customers).toHaveLength(13);
    const twins = form.customers.filter((c) => c.email !== null);
    expect(twins.map((c) => c.name.toLowerCase())).toEqual(["indus traders", "indus traders"]);
    for (const { email } of twins) expect((await create({ customer: email, items: [OIL] }, who)).customerEmail).toBe(email);
  });

  it.each([
    ["no items", { items: [] }, "at least one item"],
    ["a quantity of zero", { items: [{ product: "Ghee 1kg", quantity: 0 }] }, "at least 1"],
    ["half a unit", { items: [{ product: "Ghee 1kg", quantity: 1.5 }] }, "whole number"],
    ["a huge quantity", { items: [{ product: "Ghee 1kg", quantity: 10_001 }] }, "at most 10,000"],
    ["the same product twice", { items: [OIL, { product: "cooking oil 1l", quantity: 1 }] }, "more than once"],
    ["a price from the model", { items: [{ ...OIL, unit_price: 1 }] }, "unit_price"],
    ["a company from the model", { items: [OIL], org_id: "demo-company" }, "org_id"],
    ["a date in the future", { items: [OIL], order_date: "2099-01-01" }, "in the future"],
    ["a date that doesn't exist", { items: [OIL], order_date: "2026-02-30" }, "Use a date like"],
  ])("refuses %s, says why and saves nothing", async (_what, args, expected) => {
    expect(await refused({ customer: "Indus Traders", ...args })).toContain(expected);
  });

  it("lets a member, not only an admin, create an order", async () => {
    const who = await newCompany("Kiran");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(who.userId).run();
    expect((await create({ customer: "Indus Traders", items: [OIL] }, who)).orderId).toBe("SO-10153");
  });

  it("tenant isolation: another company's customer and product look exactly like ones that don't exist", async () => {
    const lina = await newCompany("Lina");
    await asOwner(async (db) => {
      await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 901, 'Secret Shop', 'hello@secret.example', 'Quetta')", [ayesha.orgId]);
      await db.query("INSERT INTO products (org_id, product_id, name, category_id, list_price) SELECT $1, 901, 'Secret Sauce', min(category_id), 50 FROM categories WHERE org_id = $1", [ayesha.orgId]);
    });
    const theirs = await refused({ customer: "Secret Shop", items: [{ product: "Secret Sauce", quantity: 1 }] }, lina);
    const nowhere = await refused({ customer: "Nobody Shop", items: [{ product: "Nobody Sauce", quantity: 1 }] }, lina);
    expect(theirs.replaceAll("Secret", "Nobody")).toBe(nowhere);
  });
});
