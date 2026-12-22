// Copies the demo company's sample sales into your own company, so your signed-in account
// sees data. Your company's ID is the org_id the who_am_i tool shows.
//
//   npm run db:seed -- <your-org-id>            your dev branch    (DATABASE_URL from .env.step-06-dev)
//   npm run db:seed:step-06 -- <your-org-id>    the step-06 branch (DATABASE_URL from .env.step-06)
//
// The SQL is in db/seed/copy-demo-company.sql. Safe to run twice: it skips rows that exist.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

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
  const url = process.env.DATABASE_URL;
  const orgId = process.argv[2]?.trim();
  if (!url?.startsWith("postgres")) {
    console.error("DATABASE_URL is missing. Paste your Neon branch's connection string into the env file this script reads.");
    process.exit(1);
  }
  if (!orgId) {
    console.error("Give your company's org_id: npm run db:seed -- <your-org-id>. Ask the who_am_i tool for it.");
    process.exit(1);
  }
  try {
    const counts = await copyDemoCompany(url, orgId);
    console.log(`Company ${orgId} now has:`, counts);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
