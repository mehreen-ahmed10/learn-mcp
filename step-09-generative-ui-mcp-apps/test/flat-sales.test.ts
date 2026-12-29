import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { asOwner } from "./owner-db";

// Migration 0001 loads the flat spreadsheet. These checks pin down what it contains, so the
// normalization in 0002 onwards can be checked against the same numbers.
describe.skipIf(!env.TEST_OWNER_URL)("staging.flat_sales (migration 0001)", () => {
  const one = <T>(sql: string) => asOwner(async (db) => (await db.query(sql)).rows[0] as T);

  it("holds a year of sales: 358 order lines in 152 orders, all in 2026", async () => {
    const totals = await one<{ lines: number; orders: number; first: string; last: string }>(
      `SELECT count(*)::int AS lines, count(DISTINCT order_id)::int AS orders,
              min(order_date)::text AS first, max(order_date)::text AS last
         FROM staging.flat_sales`,
    );
    expect(totals).toEqual({ lines: 358, orders: 152, first: "2026-01-02", last: "2026-12-15" });
  });

  it("has four rows that cram two products into one cell (a 1NF problem)", async () => {
    const { count } = await one<{ count: number }>(
      "SELECT count(*)::int AS count FROM staging.flat_sales WHERE product_name LIKE '%,%'",
    );
    expect(count).toBe(4);
  });

  it("gives Indus Traders two different cities (the result of an update anomaly)", async () => {
    const { cities } = await one<{ cities: string[] }>(
      `SELECT array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
         FROM staging.flat_sales WHERE customer_name = 'Indus Traders'`,
    );
    expect(cities).toEqual(["Islamabad", "Lahore"]);
  });
});
