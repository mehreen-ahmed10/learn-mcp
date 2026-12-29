import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callTool } from "./mcp-client";
import { asOwner } from "./owner-db";
import { seedCompany } from "./sales-helpers";

// list_orders and get_sales_summary, called through /mcp. The expected numbers come from SQL
// written here, separately from the tools' own queries.

interface Order {
  orderId: string;
  date: string;
  customer: string;
  items: string[];
  total: number;
}
type Page = { orders: Order[]; nextCursor: string | null };
type Summary = {
  totals: { orders: number; revenue: number; averageOrderValue: number };
  groups: { name: string; revenue: number; percentOfRevenue: number; orders?: number; units?: number }[];
  moreGroups: boolean;
};

describe.skipIf(!env.TEST_OWNER_URL)("the order tools", () => {
  let ayesha: Connection; // her company has the sample sales
  let bilal: Connection; // his company has none
  beforeAll(async () => {
    ayesha = await signUpAndConnect("Ayesha");
    bilal = await signUpAndConnect("Bilal");
    await seedCompany(ayesha.orgId);
  });

  const list = async (args: Record<string, unknown> = {}, who = ayesha) => {
    const result = await callTool("list_orders", args, 1, who.token);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return result.structuredContent as Page;
  };
  const summarize = async (args: Record<string, unknown>, who = ayesha) => {
    const result = await callTool("get_sales_summary", args, 1, who.token);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return result.structuredContent as Summary;
  };
  const errorOf = async (tool: string, args: Record<string, unknown>) => {
    const result = await callTool(tool, args, 1, ayesha.token);
    expect(result.isError).toBe(true);
    return result.content[0]!.text;
  };
  const sql = <T>(text: string, values: unknown[] = []) => asOwner(async (db) => (await db.query(text, [ayesha.orgId, ...values])).rows as T[]);

  describe("list_orders", () => {
    it("gives 20 orders at first, newest first", async () => {
      const page = await list();
      expect(page.orders).toHaveLength(20);
      expect(page.nextCursor).not.toBeNull();
      const newest = await sql<{ order_id: string }>("SELECT order_id FROM orders WHERE org_id = $1 ORDER BY order_date DESC, order_id DESC LIMIT 20");
      expect(page.orders.map((o) => o.orderId)).toEqual(newest.map((r) => r.order_id));
    });

    it("pages through all 152 orders, each exactly once, and then stops", async () => {
      const seen: string[] = [];
      let revenue = 0;
      let cursor: string | null = null;
      do {
        const page: Page = await list({ limit: 50, ...(cursor ? { cursor } : {}) });
        seen.push(...page.orders.map((o) => o.orderId));
        revenue += page.orders.reduce((sum, o) => sum + o.total, 0);
        cursor = page.nextCursor;
      } while (cursor && seen.length < 1000);
      expect(seen).toHaveLength(152);
      expect(new Set(seen).size).toBe(152);
      expect(revenue).toBeCloseTo(3169960, 2);
    });

    it("isn't thrown off by an order that arrives between two pages", async () => {
      const carol = await signUpAndConnect("Carol");
      await seedCompany(carol.orgId);
      const first = await list({ limit: 5 }, carol);
      await asOwner(async (db) => {
        await db.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) SELECT $1, 'SO-99999', min(customer_id), '2026-12-31' FROM customers WHERE org_id = $1", [carol.orgId]);
        await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, 'SO-99999', min(product_id), 1, 100 FROM products WHERE org_id = $1", [carol.orgId]);
      });
      const second = await list({ limit: 5, cursor: first.nextCursor }, carol);
      const both = [...first.orders, ...second.orders].map((o) => o.orderId);
      expect(new Set(both).size).toBe(10);
      expect(both).not.toContain("SO-99999");
    });

    it("still shows an order that has no lines, and doesn't stop paging there", async () => {
      const dana = await signUpAndConnect("Dana");
      await seedCompany(dana.orgId);
      await asOwner((db) => db.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) SELECT $1, 'SO-88888', min(customer_id), '2026-12-31' FROM customers WHERE org_id = $1", [dana.orgId]));
      const page = await list({ limit: 5 }, dana);
      expect(page.orders).toHaveLength(5);
      expect(page.orders[0]).toMatchObject({ orderId: "SO-88888", items: [], total: 0 });
      expect(page.nextCursor).not.toBeNull();
    });

    it("filters by dates, both ends included", async () => {
      const page = await list({ from: "2026-01-02", to: "2026-01-31", limit: 50 });
      const [row] = await sql<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_date BETWEEN '2026-01-02' AND '2026-01-31'");
      expect(page.orders).toHaveLength(row!.n);
      expect(page.orders.at(-1)!.date).toBe("2026-01-02");
    });

    it("filters by part of a customer's name, whatever the capitals", async () => {
      const page = await list({ customer: "indus", limit: 50 });
      const [row] = await sql<{ n: number }>("SELECT count(*)::int AS n FROM orders JOIN customers USING (org_id, customer_id) WHERE org_id = $1 AND name = 'Indus Traders'");
      expect(page.orders).toHaveLength(row!.n);
      expect(new Set(page.orders.map((o) => o.customer))).toEqual(new Set(["Indus Traders"]));
    });

    it("filters by product, but still shows and totals the whole order", async () => {
      const page = await list({ product: "cooking oil 1l", limit: 50 });
      expect(page.orders.length).toBeGreaterThan(0);
      expect(page.orders.every((o) => o.items.some((item) => item.endsWith(" x Cooking Oil 1L")))).toBe(true);
      const mixed = page.orders.find((o) => o.items.length > 1)!;
      const [row] = await sql<{ total: number; lines: number }>("SELECT sum(quantity * unit_price)::float8 AS total, count(*)::int AS lines FROM order_items WHERE org_id = $1 AND order_id = $2", [mixed.orderId]);
      expect(mixed.total).toBe(row!.total);
      expect(mixed.items).toHaveLength(row!.lines);
    });

    it("treats % and _ as ordinary text, and says so kindly when nothing matches", async () => {
      expect((await list({ customer: "%" })).orders).toEqual([]);
      const result = await callTool("list_orders", { customer: "no such shop" }, 1, ayesha.token);
      expect(result.content[0]!.text).toContain("No orders match");
    });

    it("explains a bad cursor, a cursor for other filters, dates the wrong way round and a limit over 50", async () => {
      expect(await errorOf("list_orders", { cursor: "nonsense" })).toContain("isn't valid");
      const { nextCursor } = await list({ limit: 5 });
      expect(await errorOf("list_orders", { cursor: nextCursor, customer: "Indus" })).toContain("different filters");
      expect(await errorOf("list_orders", { from: "2026-06-01", to: "2026-01-01" })).toContain("is after to");
      expect(await errorOf("list_orders", { limit: 51 })).toContain("at most 50");
    });
  });

  describe("get_sales_summary", () => {
    it.each(["month", "product", "customer"])("by %s, the groups add up to the year's revenue", async (group_by) => {
      const { totals, groups, moreGroups } = await summarize({ group_by });
      expect(totals).toMatchObject({ orders: 152, revenue: 3169960 });
      expect(moreGroups).toBe(false);
      expect(groups).toHaveLength({ month: 12, product: 17, customer: 12 }[group_by]!);
      expect(groups.reduce((sum, g) => sum + g.revenue, 0)).toBeCloseTo(totals.revenue, 2);
      expect(Math.abs(groups.reduce((sum, g) => sum + g.percentOfRevenue, 0) - 100)).toBeLessThan(1);
    });

    it("counts only the period asked for", async () => {
      const { totals, groups } = await summarize({ group_by: "month", from: "2026-01-01", to: "2026-03-31" });
      const [row] = await sql<{ revenue: number; orders: number }>(
        "SELECT sum(quantity * unit_price)::float8 AS revenue, count(DISTINCT order_id)::int AS orders FROM orders JOIN order_items USING (org_id, order_id) WHERE org_id = $1 AND order_date BETWEEN '2026-01-01' AND '2026-03-31'",
      );
      expect(groups.map((g) => g.name)).toEqual(["2026-01", "2026-02", "2026-03"]);
      expect(totals).toMatchObject(row!);
    });

    it("says when it left groups out, and still totals everything", async () => {
      const { totals, groups, moreGroups } = await summarize({ group_by: "product", limit: 3 });
      expect(groups).toHaveLength(3);
      expect(moreGroups).toBe(true);
      expect(totals.revenue).toBe(3169960);
    });

    it("explains a group it doesn't know", async () => {
      expect(await errorOf("get_sales_summary", { group_by: "colour" })).toContain("month, product or customer");
    });
  });

  it("keeps answers small: the biggest page and the biggest summary stay under 25,000 characters", async () => {
    const page = await callTool("list_orders", { limit: 50 }, 1, ayesha.token);
    const summary = await callTool("get_sales_summary", { group_by: "product", limit: 50 }, 2, ayesha.token);
    expect(JSON.stringify(page).length).toBeLessThan(25_000);
    expect(JSON.stringify(summary).length).toBeLessThan(25_000);
  });

  it("tenant isolation: another company sees none of it, even with this company's cursor", async () => {
    expect(await list({}, bilal)).toEqual({ orders: [], nextCursor: null });
    const { nextCursor } = await list({ limit: 5 });
    const stolen = await callTool("list_orders", { limit: 5, cursor: nextCursor }, 1, bilal.token);
    expect(stolen.isError).toBe(true);
    expect(stolen.content[0]!.text).toContain("another person or company");
    for (const group_by of ["month", "product", "customer"]) {
      expect(await summarize({ group_by }, bilal)).toMatchObject({ totals: { orders: 0, revenue: 0, averageOrderValue: 0 }, groups: [] });
    }
  });
});
