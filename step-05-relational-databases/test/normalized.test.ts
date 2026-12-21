import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb, type Db } from "../src/db";
// The same SQL file scripts/seed-my-company.ts runs (?raw imports a file as text).
import copyDemoCompanySql from "../db/seed/copy-demo-company.sql?raw";

// Migrations 0002 to 0004 against this run's own Neon branch. The numbers come from the
// spreadsheet in 0001: 358 rows, four of which hold two products, so 362 order lines.

const one = <T>(sql: string, params: unknown[] = []) => withDb(async (db) => (await db.query(sql, params)).rows[0] as T);

/** Runs SQL that must fail, inside a transaction that is always rolled back, and returns the Postgres error code. */
async function errorCodeOf(db: Db, sql: string, params: unknown[] = []): Promise<string | undefined> {
  await db.query("BEGIN");
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.query("ROLLBACK");
  }
}

// Postgres error codes (SQLSTATE) for each kind of broken rule.
const NOT_NULL = "23502";
const FOREIGN_KEY = "23503";
const UNIQUE = "23505";
const CHECK = "23514";

describe.skipIf(!env.DATABASE_URL)("normalizing the spreadsheet", () => {
  it("1NF: one product per cell, 362 order lines, each with a key", async () => {
    const row = await one<{ lines: number; crammed: number }>(
      "SELECT count(*)::int AS lines, count(*) FILTER (WHERE product_name LIKE '%,%')::int AS crammed FROM staging.sales_1nf",
    );
    expect(row).toEqual({ lines: 362, crammed: 0 });
  });

  it("3NF: the demo company has each fact once", async () => {
    const row = await one(
      `SELECT (SELECT count(*)::int FROM categories  WHERE org_id = 'demo-company') AS categories,
              (SELECT count(*)::int FROM products    WHERE org_id = 'demo-company') AS products,
              (SELECT count(*)::int FROM customers   WHERE org_id = 'demo-company') AS customers,
              (SELECT count(*)::int FROM orders      WHERE org_id = 'demo-company') AS orders,
              (SELECT count(*)::int FROM order_items WHERE org_id = 'demo-company') AS order_items`,
    );
    expect(row).toEqual({ categories: 5, products: 17, customers: 12, orders: 152, order_items: 362 });
  });

  it("loses no sales: the year's revenue is the same before and after", async () => {
    const row = await one<{ before: string; after: string }>(
      `SELECT (SELECT sum(unit_price * quantity) FROM staging.sales_1nf)::text AS before,
              (SELECT sum(unit_price * quantity) FROM order_items WHERE org_id = 'demo-company')::text AS after`,
    );
    expect(row.after).toBe(row.before);
  });

  it("gives every customer one city and one email", async () => {
    const indus = await one<{ city: string }>("SELECT city FROM customers WHERE org_id = 'demo-company' AND name = 'Indus Traders'");
    const margalla = await one<{ email: string }>("SELECT email FROM customers WHERE org_id = 'demo-company' AND name = 'Margalla Mart'");
    expect(indus.city).toBe("Islamabad");
    expect(margalla.email).toBe("hello@margallamart.example");
  });

  it("keeps the price at the time of sale (the copy on purpose)", async () => {
    const row = await one<{ list_price: string; january_price: string }>(
      `SELECT p.list_price::text,
              (SELECT min(i.unit_price)::text FROM order_items i JOIN orders o USING (org_id, order_id)
                WHERE i.org_id = p.org_id AND i.product_id = p.product_id AND o.order_date < '2026-02-01') AS january_price
         FROM products p WHERE p.org_id = 'demo-company' AND p.name = 'Cooking Oil 1L'`,
    );
    expect(row).toEqual({ list_price: "620.00", january_price: "560.00" });
  });
});

describe.skipIf(!env.DATABASE_URL)("the constraints refuse bad rows", () => {
  it("NOT NULL: a customer needs a city", async () => {
    const code = await withDb((db) =>
      errorCodeOf(db, "INSERT INTO customers (org_id, name, email, city) VALUES ('demo-company', 'No City Shop', 'a@b.example', NULL)"),
    );
    expect(code).toBe(NOT_NULL);
  });

  it("CHECK: a quantity must be above zero", async () => {
    const code = await withDb((db) =>
      errorCodeOf(db, "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('demo-company', 'SO-10001', 16, 0, 100)"),
    );
    expect(code).toBe(CHECK);
  });

  it("UNIQUE: two customers in one company can't share an email", async () => {
    const code = await withDb((db) =>
      errorCodeOf(db, "INSERT INTO customers (org_id, name, email, city) VALUES ('demo-company', 'Copy Cat', 'orders@karachifoods.example', 'Karachi')"),
    );
    expect(code).toBe(UNIQUE);
  });

  it("FOREIGN KEY: an order needs a customer that exists", async () => {
    const code = await withDb((db) =>
      errorCodeOf(db, "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ('demo-company', 'SO-99999', 999999, '2026-12-01')"),
    );
    expect(code).toBe(FOREIGN_KEY);
  });

  it("company in every key: a row can't point at another company's row", async () => {
    // Another company has an order but no products. Its order line points at product 1,
    // which exists, but only in demo-company. The foreign key includes org_id, so it is refused.
    const code = await withDb(async (db) => {
      await db.query("BEGIN");
      try {
        const customer = await db.query<{ customer_id: number }>(
          "INSERT INTO customers (org_id, name, email, city) VALUES ('other-company', 'Their Shop', 'shop@other.example', 'Lahore') RETURNING customer_id",
        );
        await db.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ('other-company', 'SO-1', $1, '2026-12-01')", [
          customer.rows[0]!.customer_id,
        ]);
        await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('other-company', 'SO-1', 1, 1, 100)");
        return undefined;
      } catch (error) {
        return (error as { code?: string }).code;
      } finally {
        await db.query("ROLLBACK");
      }
    });
    expect(code).toBe(FOREIGN_KEY);
  });
});

describe.skipIf(!env.DATABASE_URL)("copying the demo data into a company (the seed)", () => {
  const seed = (orgId: string) =>
    withDb(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('seed.target_org', $1, true)", [orgId]);
      await db.query(copyDemoCompanySql);
      await db.query("COMMIT");
    });
  const counts = (orgId: string) =>
    one<{ customers: number; order_items: number; revenue: string }>(
      `SELECT (SELECT count(*)::int FROM customers WHERE org_id = $1) AS customers,
              (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_items,
              (SELECT coalesce(sum(unit_price * quantity), 0)::text FROM order_items WHERE org_id = $1) AS revenue`,
      [orgId],
    );

  it("copies every row, and running it twice adds nothing", async () => {
    const orgId = `test-seed-${crypto.randomUUID()}`;
    await seed(orgId);
    await seed(orgId);
    expect(await counts(orgId)).toEqual(await counts("demo-company"));
  });
});
