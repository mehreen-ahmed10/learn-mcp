// pg is a CommonJS package, so we take Client from its default export.
import pg from "pg";

// The one place the server talks to Postgres. Tools never use this file: they call forTenant
// (src/tenant.ts), which sets the company first.
//
// The connection goes to Hyperdrive, which keeps a pool of open connections to Neon. Opening
// one here is cheap, because the slow part (reaching Neon, TLS, logging in) is already done.
// Hyperdrive lends a real connection for one transaction at a time, then gives it to someone
// else. So anything set on the connection must be set inside the transaction that needs it.

export type Db = pg.Client;

/**
 * What went wrong, for the logs: Postgres's five-character error code (57014 is a query that
 * ran out of time) or a few words of our own. Never the error's text, because Postgres may
 * quote a row in it, and logs are read by people who may not see a company's rows.
 */
export function failureKind(error: unknown): string {
  const { code, message, name } = (error ?? {}) as { code?: unknown; message?: unknown; name?: unknown };
  if (typeof code === "string" && /^[A-Z0-9_]{3,30}$/.test(code)) return code;
  if (/timeout/i.test(String(message))) return "connection_timeout";
  if (/terminated|closed/i.test(String(message))) return "connection_dropped";
  return typeof name === "string" ? name : "unknown";
}

/** Who a connection is for, added to its log lines (logFields in src/tenant.ts). */
export type LogFields = Record<string, string>;

// Long enough for Neon to wake up after scaling to zero, short enough not to leave the user waiting.
const CONNECT_TIMEOUT_MS = 5_000;

/**
 * Opens a connection to one database (which one is the tenant router's choice) for one piece of work, runs it, and always closes the connection.
 * A Worker must not keep a connection (or any data) between requests (book lesson 17.4),
 * so every request opens its own and closes it in `finally`, even when the work fails.
 */
export async function withDb<T>(database: Hyperdrive, work: (db: Db) => Promise<T>, who: LogFields = {}): Promise<T> {
  const client = new pg.Client({ connectionString: database.connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });

  // If the connection drops while it is idle (Neon scales to zero, networks blip), pg emits
  // an "error" event. With no listener, Node-style event emitters throw it as an unhandled
  // error and the whole request crashes. With one, we log it and the query in flight fails
  // normally, so the tool can return a clear message.
  // Once we are closing, a dropped connection is what we asked for, so it isn't logged.
  let closing = false;
  client.on("error", (error) => {
    if (closing) return;
    console.error(JSON.stringify({ event: "postgres_connection_error", ...who, failure: failureKind(error) }));
  });

  await client.connect();
  try {
    return await work(client);
  } finally {
    closing = true;
    // Closing can fail too if the connection is already gone; that must not hide the real result.
    await client.end().catch((error: unknown) => {
      console.error(JSON.stringify({ event: "postgres_close_error", ...who, failure: failureKind(error) }));
    });
  }
}

/** COMMIT was sent but its answer never came back, so nobody knows whether the work was saved. */
export class CommitUnknownError extends Error {}

/**
 * Runs the work in one transaction: everything it writes is saved together, or, if anything
 * throws, nothing is.
 */
export function inTransaction<T>(database: Hyperdrive, work: (db: Db) => Promise<T>, who: LogFields): Promise<T> {
  return withDb(database, async (db) => {
    await db.query("BEGIN");
    let result: T;
    try {
      result = await work(db);
    } catch (error) {
      // If the connection is gone, Postgres has already undone the work by itself.
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    }
    try {
      await db.query("COMMIT");
    } catch (error) {
      throw new CommitUnknownError(error instanceof Error ? error.message : String(error));
    }
    return result;
  }, who);
}
