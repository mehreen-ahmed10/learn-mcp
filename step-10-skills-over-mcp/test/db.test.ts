import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { asOwner } from "./owner-db";
import { planMigrations } from "../scripts/migration-plan";

// These run against this run's own Neon branch (see vitest.config.ts), never a mock.

describe("the test database", () => {
  it("is set up", () => {
    expect(
      env.TEST_OWNER_URL,
      "No test database. Copy .env.example to .env.test and fill in NEON_API_KEY and NEON_PROJECT_ID.",
    ).toMatch(/^postgres/);
  });
});

// Skipped (not failed again) when there is no test database: the test above already says why.
describe.skipIf(!env.TEST_OWNER_URL)("the Neon connection", () => {
  it("opens a connection, runs a query and closes it", async () => {
    const result = await withDb(env.HYPERDRIVE, (db) => db.query<{ answer: number }>("SELECT 1 + 1 AS answer"));
    expect(result.rows[0]?.answer).toBe(2);
  });

  it("passes a SQL error back to the caller instead of crashing", async () => {
    await expect(withDb(env.HYPERDRIVE, (db) => db.query("SELECT * FROM a_table_that_does_not_exist"))).rejects.toThrow(/does not exist/);
    // The next request still works: the failed one closed its own connection.
    const result = await withDb(env.HYPERDRIVE, (db) => db.query("SELECT 1"));
    expect(result.rowCount).toBe(1);
  });

  it("recorded the migrations in schema_migrations, keyed by file name", async () => {
    const { rows } = await asOwner((db) =>
      db.query<{ column_name: string }>(
        `SELECT a.attname AS column_name
           FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = 'schema_migrations'::regclass AND i.indisprimary`,
      ),
    );
    expect(rows.map((row) => row.column_name)).toEqual(["filename"]);
  });
});

describe("the migration runner's rules", () => {
  const file = (name: string, checksum = "a") => ({ name, checksum, sql: "SELECT 1" });

  it("runs only the files that haven't run, in number order", () => {
    const plan = planMigrations([file("0003_c.sql"), file("0001_a.sql"), file("0002_b.sql")], [{ name: "0001_a.sql", checksum: "a" }]);
    expect(plan.map((f) => f.name)).toEqual(["0002_b.sql", "0003_c.sql"]);
  });

  it("refuses a file that was edited after it ran", () => {
    expect(() => planMigrations([file("0001_a.sql", "new")], [{ name: "0001_a.sql", checksum: "old" }])).toThrow(/changed after it ran/);
  });

  it("refuses when a file that ran was deleted", () => {
    expect(() => planMigrations([], [{ name: "0001_a.sql", checksum: "a" }])).toThrow(/file is gone/);
  });

  it("refuses badly named files and duplicate numbers", () => {
    expect(() => planMigrations([file("create_customers.sql")], [])).toThrow(/not a migration file name/);
    expect(() => planMigrations([file("0001_a.sql"), file("0001_b.sql")], [])).toThrow(/Two migration files/);
  });
});
