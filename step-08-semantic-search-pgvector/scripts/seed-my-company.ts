// Copies the demo company's sample sales into your own company, so your signed-in account
// sees data. Your company's ID is the org_id the who_am_i tool shows.
//
//   npm run db:seed -- <your-org-id> <database>         the dev copy
//   npm run db:seed:live -- <your-org-id> <database>    the live copy
//
// <database> is the one the company is on: shared, or a dedicated one such as retailer.
//
// The SQL is in db/seed/copy-demo-company.sql. Safe to run twice: it skips rows that exist.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { copyNamed, databaseNamed, ownerUrl } from "./tenant-databases.ts";

export const SEED_SQL_FILE = join(import.meta.dirname, "..", "db", "seed", "copy-demo-company.sql");

export async function copyDemoCompany(connectionString: string, orgId: string): Promise<Record<string, number>> {
  if (!orgId || orgId === "demo-company") throw new Error("Give your own company's org_id, not demo-company.");
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    // One transaction: either every table is copied or none is.
    await client.query("BEGIN");
    // The third argument (true) keeps the setting to this transaction only.
    await client.query("SELECT set_config('seed.target_org', $1, true)", [orgId]);
    await client.query(await readFile(SEED_SQL_FILE, "utf8"));
    const { rows } = await client.query<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM customers   WHERE org_id = $1) AS customers,
              (SELECT count(*)::int FROM products    WHERE org_id = $1) AS products,
              (SELECT count(*)::int FROM orders      WHERE org_id = $1) AS orders,
              (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_items`,
      [orgId],
    );
    await client.query("COMMIT");
    return rows[0]!;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

if (import.meta.main) {
  try {
    const copy = copyNamed(process.argv[2]);
    const orgId = process.argv[3]?.trim();
    if (!orgId) throw new Error("Give your company's org_id: npm run db:seed -- <your-org-id> <database>. Ask the who_am_i tool for it.");
    const database = databaseNamed(process.argv[4]);
    const counts = await copyDemoCompany(ownerUrl(database, copy), orgId);
    console.log(`Company ${orgId} now has, in the ${database.name} database (${copy}):`, counts);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
