import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { asCompany, attempt } from "./company-db";
import { asOwner, type OwnerDb } from "./owner-db";
import copyDemoCompanySql from "../db/seed/copy-demo-company.sql?raw";

// The role the Worker connects as (migration 0005): it may touch business rows, and nothing
// else. If someone widens it, or recreates it in the Neon console, a test here fails.

const BUSINESS_TABLES = ["categories", "company_playbook", "company_settings", "customers", "order_items", "orders", "policy_documents", "policy_passages", "products"];
const NOT_ALLOWED = "42501"; // Postgres: insufficient_privilege

/** Runs one statement as the connector, for a company of its own, and undoes it. */
const tryAsConnector = (sql: string) => asCompany("role-test", (db) => attempt(db, sql));

// Ways around row-level security (book lesson 19.10, gap 3) that a role could reach: a function
// that runs with its owner's rights, a view that reads with its owner's rights, and a
// materialized view, which is a stored copy that policies don't cover at all.
async function waysAround(db: OwnerDb, role: string): Promise<string[]> {
  const { rows } = await db.query<{ what: string }>(
    `SELECT 'function ' || p.proname AS what FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND has_schema_privilege($1, n.oid, 'USAGE') AND has_function_privilege($1, p.oid, 'EXECUTE')
     UNION ALL
     SELECT CASE c.relkind WHEN 'm' THEN 'materialized view ' ELSE 'view ' END || c.relname
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_schema_privilege($1, n.oid, 'USAGE') AND has_table_privilege($1, c.oid, 'SELECT')
        AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce((SELECT option_value::boolean FROM pg_options_to_table(c.reloptions) WHERE option_name = 'security_invoker'), false)))
      ORDER BY 1`,
    [role],
  );
  return rows.map((r) => r.what);
}

describe.skipIf(!env.TEST_OWNER_URL)("the connector role", () => {
  it("is the role the server's own connection uses", async () => {
    const { rows } = await withDb(env.HYPERDRIVE, (db) => db.query<{ role: string }>("SELECT current_user::text AS role"));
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
    expect(await tryAsConnector("INSERT INTO categories (org_id, name) VALUES ('role-test', 'Snacks')")).toBe(1);
    expect(await tryAsConnector("UPDATE products SET list_price = 1 WHERE org_id = 'role-test'")).toBe(0);
    expect(await tryAsConnector("DELETE FROM orders WHERE org_id = 'role-test'")).toBe(0);
    expect(await tryAsConnector("SELECT count(*) FROM customers")).toBe(1);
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

  it("can reach nothing that goes around row-level security", async () => {
    expect(await asOwner((db) => waysAround(db, "stockroom_connector"))).toEqual([]);
  });

  it("and that check does notice each way around (planted, then undone)", async () => {
    const found = await asOwner(async (db) => {
      await db.query("BEGIN");
      try {
        await db.query(`
          CREATE FUNCTION planted_function() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM orders';
          GRANT EXECUTE ON FUNCTION planted_function TO stockroom_connector;
          CREATE VIEW planted_view AS SELECT * FROM orders;
          CREATE VIEW planted_safe_view WITH (security_invoker = true) AS SELECT * FROM orders;
          CREATE MATERIALIZED VIEW planted_copy AS SELECT * FROM orders;
          GRANT SELECT ON planted_view, planted_safe_view, planted_copy TO stockroom_connector;`);
        return await waysAround(db, "stockroom_connector");
      } finally {
        await db.query("ROLLBACK");
      }
    });
    expect(found).toEqual(["function planted_function", "materialized view planted_copy", "view planted_view"]);
  });

  it("gives nobody the right to TRUNCATE, on today's tables or on a new one", async () => {
    const rows = await asOwner(async (db) => {
      await db.query("BEGIN");
      try {
        await db.query("CREATE TABLE a_new_table (id int)");
        return (await db.query(
          `SELECT r.role, c.oid::regclass::text AS name FROM pg_class c CROSS JOIN (VALUES (current_user::text), ('stockroom_connector')) AS r(role)
            WHERE c.relkind IN ('r', 'p') AND c.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace) AND has_table_privilege(r.role, c.oid, 'TRUNCATE')`,
        )).rows;
      } finally {
        await db.query("ROLLBACK");
      }
    });
    expect(rows).toEqual([]);
  });

  it("can run the seed script's SQL, which proves the script sets the company at each half", async () => {
    // The owner skips the policies on Neon, so running it as the owner would prove nothing.
    const copied = await asCompany(null, async (db) => {
      await db.query("SELECT set_config('seed.target_org', 'seed-test', true)");
      await db.query(copyDemoCompanySql);
      return (await db.query("SELECT count(*)::int AS orders FROM orders WHERE org_id = 'seed-test'")).rows[0];
    });
    expect(copied).toEqual({ orders: 152 });
  });
});
