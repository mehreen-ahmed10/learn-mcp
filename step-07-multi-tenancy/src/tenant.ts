import type { ServerContext } from "@modelcontextprotocol/server";
import { identityFrom } from "./auth/identity";
import { inTransaction, type Db } from "./db";

// The only way a tool reaches the business tables. Every tool calls forTenant; none opens a
// connection or sets the company itself. That leaves one place to get right, and to check.

// Longer than any of our queries should take, short enough that the user isn't left waiting.
const QUERY_TIMEOUT_MS = "3000";

/**
 * Runs a tool's queries as the caller's company, in one transaction.
 *
 * The company comes from the verified token (ctx), never from the tool's input. It is set for
 * this transaction only (the "true"), because the connection goes back to Hyperdrive's pool
 * afterwards and the next transaction on it may belong to another company. Row-level security
 * (migration 0007) then hides every other company's rows.
 *
 * The queries still filter on org_id themselves. That is the first guard, and the policies are
 * the second: a mistake in one is caught by the other.
 */
export function forTenant<T>(ctx: Pick<ServerContext, "http">, work: (db: Db, orgId: string) => Promise<T>): Promise<T> {
  const { orgId } = identityFrom(ctx);
  return inTransaction(async (db) => {
    await db.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)", [orgId, QUERY_TIMEOUT_MS]);
    return work(db, orgId);
  });
}
