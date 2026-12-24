// Puts a company on a database: the shared one, or a dedicated one. Only you, the platform
// operator, can do this. No tool can.
//
//   npm run tenant:move -- <org-id> <database>      the live server, for example: ... retailer
//
// It changes where the server looks, and moves no rows. So it refuses if the company already has
// rows in another database, because the server would stop seeing them. Do it right after the
// company signs up, before its first order.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { databaseNamed, ownerUrl, TENANT_DATABASES } from "./tenant-databases.ts";

async function countRows(url: string, orgId: string): Promise<number> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    // Every table with an org_id, found in the database, so a table added later is counted too.
    const tables = await client.query<{ name: string }>(
      "SELECT format('%I', table_name) AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'org_id'",
    );
    if (tables.rows.length === 0) throw new Error("A tenant database has no tables. Run npm run db:migrate:all first.");
    const { rows } = await client.query<{ n: number }>(
      `SELECT (${tables.rows.map(({ name }) => `(SELECT count(*) FROM ${name} WHERE org_id = $1)`).join(" + ")})::int AS n`,
      [orgId],
    );
    return rows[0]!.n;
  } finally {
    await client.end().catch(() => {});
  }
}

function signInDatabase(sql: string, params: string[]): { results: Record<string, unknown>[] } {
  const id = /bindings\.d1\(\{\s*id: "([0-9a-f-]{36})"/.exec(readFileSync("cloudflare.config.ts", "utf8"))?.[1];
  if (!id) throw new Error("No D1 database ID in cloudflare.config.ts.");
  // No shell, and the values are parameters, so nothing typed here can become a command or SQL.
  const output = execFileSync(process.execPath, ["node_modules/cf/bin/cf", "d1", "query", id, "--body", JSON.stringify({ sql, params })], { encoding: "utf8" });
  return (JSON.parse(output.slice(output.search(/^\[/m))) as { results: Record<string, unknown>[] }[])[0]!;
}

try {
  const [orgId, name] = process.argv.slice(2);
  if (!orgId) throw new Error("Usage: npm run tenant:move -- <org-id> <database>. The who_am_i tool shows the org ID.");
  const target = databaseNamed(name);

  for (const other of TENANT_DATABASES.filter((database) => database !== target)) {
    const rows = await countRows(ownerUrl(other, "live"), orgId);
    if (rows) throw new Error(`Not moved: the company has ${rows} rows in the ${other.name} database. Move or delete them first.`);
  }
  const { results } = signInDatabase("UPDATE tenants SET tier = ?, database_binding = ? WHERE org_id = ? RETURNING org_id, tier, database_binding", [target.tier, target.binding, orgId]);
  if (results.length !== 1) throw new Error(`Not moved: there is no company ${orgId} in the live sign-in database.`);
  console.log("Moved. From the next request:", results[0]);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
