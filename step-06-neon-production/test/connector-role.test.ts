import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { asOwner } from "./owner-db";

// The role the Worker connects as (migration 0005): it may touch business rows, and nothing
// else. If someone widens it, or recreates it in the Neon console, a test here fails.

const BUSINESS_TABLES = ["categories", "customers", "order_items", "orders", "products"];
const NOT_ALLOWED = "42501"; // Postgres: insufficient_privilege

/** Runs SQL as the connector in a transaction that is always undone. Returns the error code, or "ok". */
const tryAsConnector = (sql: string) =>
  withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(sql);
      return "ok";
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      await db.query("ROLLBACK");
    }
  });

describe.skipIf(!env.TEST_OWNER_URL)("the connector role", () => {
  it("is the role the server's own connection uses", async () => {
    const { rows } = await withDb((db) => db.query<{ role: string }>("SELECT current_user::text AS role"));
    expect(rows[0]?.role).toBe("stockroom_connector");
  });

  it("can't skip row-level security: rolbypassrls is false", async () => {
    const { rows } = await asOwner((db) =>
      db.query("SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'stockroom_connector'"),
    );
    expect(rows).toEqual([{ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false }]);
  });

  it("belongs to no other role, so it can't borrow one's rights (neon_superuser above all)", async () => {
    const { rows } = await asOwner((db) =>
      db.query("SELECT roleid::regrole::text AS member_of FROM pg_auth_members WHERE member = 'stockroom_connector'::regrole"),
    );
    expect(rows).toEqual([]);
  });

  it("has exactly these table rights: rows in the business tables, and reading the demo spreadsheet", async () => {
    // has_table_privilege also counts rights that come from PUBLIC, not only direct grants.
    const { rows } = await asOwner((db) =>
      db.query<{ name: string; rights: string[] }>(
        `SELECT c.oid::regclass::text AS name, array_agg(p.right_name ORDER BY p.right_name) AS rights
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname IN ('public', 'staging')
          CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) AS p(right_name)
          WHERE c.relkind IN ('r', 'p', 'v', 'm') AND has_table_privilege('stockroom_connector', c.oid, p.right_name)
          GROUP BY 1`,
      ),
    );
    const expected = Object.fromEntries(BUSINESS_TABLES.map((name) => [name, ["DELETE", "INSERT", "SELECT", "UPDATE"]]));
    expect(Object.fromEntries(rows.map((r) => [r.name, r.rights]))).toEqual({ ...expected, "staging.flat_sales": ["SELECT"] });
  });

  it("can read and write business rows", async () => {
    expect(await tryAsConnector("INSERT INTO categories (org_id, name) VALUES ('role-test', 'Snacks')")).toBe("ok");
    expect(await tryAsConnector("UPDATE products SET list_price = 1 WHERE org_id = 'role-test'")).toBe("ok");
    expect(await tryAsConnector("DELETE FROM orders WHERE org_id = 'role-test'")).toBe("ok");
    expect(await tryAsConnector("SELECT count(*) FROM customers")).toBe("ok");
  });

  it.each([
    ["create a table", "CREATE TABLE sneaky (id int)"],
    ["change a table", "ALTER TABLE orders ADD COLUMN sneaky text"],
    ["drop a table", "DROP TABLE order_items"],
    ["empty a table", "TRUNCATE order_items"],
    ["read the migration history", "SELECT * FROM schema_migrations"],
    ["change the demo spreadsheet", "DELETE FROM staging.flat_sales"],
  ])("can't %s", async (_what, sql) => {
    expect(await tryAsConnector(sql)).toBe(NOT_ALLOWED);
  });
});
