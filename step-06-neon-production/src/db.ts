import { env } from "cloudflare:workers";
// pg is a CommonJS package, so we take Client from its default export.
import pg from "pg";

// The one place the server talks to Postgres. Tools call withDb and never import pg themselves.
//
// The connection goes to Hyperdrive, which keeps a pool of open connections to Neon. Opening
// one here is cheap, because the slow part (reaching Neon, TLS, logging in) is already done.
// Hyperdrive lends a real connection for one transaction at a time, then gives it to someone
// else. So anything set on the connection must be set inside the transaction that needs it.

export type Db = pg.Client;

// Long enough for Neon to wake up after scaling to zero, short enough not to leave the user waiting.
const CONNECT_TIMEOUT_MS = 5_000;

/**
 * Opens a connection for one piece of work, runs it, and always closes the connection.
 * A Worker must not keep a connection (or any data) between requests (book lesson 17.4),
 * so every request opens its own and closes it in `finally`, even when the work fails.
 */
export async function withDb<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });

  // If the connection drops while it is idle (Neon scales to zero, networks blip), pg emits
  // an "error" event. With no listener, Node-style event emitters throw it as an unhandled
  // error and the whole request crashes. With one, we log it and the query in flight fails
  // normally, so the tool can return a clear message.
  client.on("error", (error) => {
    console.error(JSON.stringify({ event: "postgres_connection_error", message: error.message }));
  });

  await client.connect();
  try {
    return await work(client);
  } finally {
    // Closing can fail too if the connection is already gone; that must not hide the real result.
    await client.end().catch((error: unknown) => {
      console.error(JSON.stringify({ event: "postgres_close_error", message: String(error) }));
    });
  }
}
