import { env } from "cloudflare:workers";
import { withDb, type Db } from "../src/db";

/**
 * The server's own connection (stockroom_connector), acting as one company, or as none (null).
 * On the shared database unless told otherwise.
 * Everything it does is undone afterwards. It can do what a tool with a bug in it could do.
 */
export function asCompany<T>(orgId: string | null, work: (db: Db) => Promise<T>, database: Hyperdrive = env.HYPERDRIVE): Promise<T> {
  return withDb(database, async (db) => {
    await db.query("BEGIN");
    try {
      if (orgId !== null) await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

/** Tries one statement and undoes it. Returns the number of rows it touched, or Postgres's error code. */
export async function attempt(db: Db, sql: string, values: unknown[] = []): Promise<number | string> {
  await db.query("SAVEPOINT attempt");
  try {
    return (await db.query(sql, values)).rowCount ?? 0;
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT attempt");
  }
}
