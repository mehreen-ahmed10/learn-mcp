// Applies the numbered SQL files in db/migrations/ to a Postgres database, once each, in order,
// and records which ones ran in a table called schema_migrations (book lesson 19.6).
//
// It always goes through EVERY tenant database (scripts/tenant-databases.ts), so a dedicated
// one can't be left behind on an old version:
//
//   npm run db:migrate        the dev copy of every database
//   npm run db:migrate:all    the live copy of every database
//
// A migration that reads or writes business rows must set the company first, like everyone else:
//   SELECT set_config('app.tenant_id', '<company>', true);   (see 0007_row_level_security.sql)
//
// It runs in Node.js on your computer, not in the Worker. Node 26 runs TypeScript directly.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { type AppliedMigration, type MigrationFile, planMigrations } from "./migration-plan.ts";
import { copyNamed, ownerUrl, TENANT_DATABASES } from "./tenant-databases.ts";

export const MIGRATIONS_DIR = join(import.meta.dirname, "..", "db", "migrations");

// Any fixed number: while one run holds this lock, a second run waits instead of
// applying the same file twice.
const LOCK_ID = 5_005_005;

export async function readMigrationFiles(dir = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql"));
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(join(dir, name), "utf8");
      // Line endings are normalised first, so the same file has the same fingerprint on Windows and Linux.
      const checksum = createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
      return { name, sql, checksum };
    }),
  );
}

/** Applies every migration that hasn't run yet. Returns the names it applied. */
export async function applyMigrations(
  connectionString: string,
  log: (line: string) => void = console.log,
): Promise<string[]> {
  if (new URL(connectionString).hostname.includes("-pooler")) {
    // The lock below belongs to one connection, and a pooler may switch connections between statements.
    throw new Error("Use the direct connection string for migrations: remove -pooler from the host name.");
  }
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => log(`Connection error: ${error.message}`));
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);

    // The runner's own table. filename is the primary key: each file can be recorded only once.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   text        PRIMARY KEY,
        checksum   text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<AppliedMigration>(
      "SELECT filename AS name, checksum FROM schema_migrations ORDER BY filename",
    );

    const toRun = planMigrations(await readMigrationFiles(), rows);
    if (toRun.length === 0) log("Nothing to apply: the database is up to date.");

    for (const file of toRun) {
      // One transaction per file: if any statement fails, the whole file is undone and not recorded.
      await client.query("BEGIN");
      try {
        await client.query(file.sql);
        await client.query("INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)", [file.name, file.checksum]);
        await client.query("COMMIT");
        log(`Applied ${file.name}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file.name} failed and was rolled back: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return toRun.map((file) => file.name);
  } finally {
    await client.end().catch(() => {});
  }
}

// Run from the command line (npm run db:migrate), not when another file imports this one.
if (import.meta.main) {
  try {
    const copy = copyNamed(process.argv[2]);
    // Every connection string first: a missing file must stop the run before any database changes.
    const databases = TENANT_DATABASES.map((database) => ({ name: database.name, url: ownerUrl(database, copy) }));
    const failed: string[] = [];
    for (const { name, url } of databases) {
      try {
        await applyMigrations(url, (line) => console.log(`${name} (${copy}): ${line}`));
      } catch (error) {
        // Carry on: one broken database is no reason to leave the others behind.
        console.error(`${name} (${copy}): ${error instanceof Error ? error.message : error}`);
        failed.push(name);
      }
    }
    if (failed.length) throw new Error(`NOT up to date: ${failed.join(", ")}. Fix the problem and run this again before you deploy.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
