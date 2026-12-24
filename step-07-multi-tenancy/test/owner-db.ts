import { env } from "cloudflare:workers";
import pg from "pg";

// The owner role, for tests only, on the shared database unless told otherwise: loading data and looking at tables the server can't see.
// The server's own code (src/db.ts) always connects as stockroom_connector, through Hyperdrive.

export type OwnerDb = pg.Client;

export async function asOwner<T>(work: (db: OwnerDb) => Promise<T>, url: string = env.TEST_OWNER_URL): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  // Neon may drop the socket as we close it, and with no listener that crashes the test run (see
  // src/db.ts). Nothing is hidden: if a connection drops during a query, the query itself fails.
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}
