import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

// THE TENANT ROUTER: the one place that turns a company into a database. forTenant
// (src/tenant.ts) calls it. Tools never do, so they work the same on every tier.
//
// The binding's name comes from the tenants table, for the company in the verified token. It is
// never guessed: with no usable database, the answer is null, and the request fails. Falling
// back to the shared database would write one customer's private rows among everyone else's.

const SHARED = "HYPERDRIVE";
const DEDICATED = /^HYPERDRIVE_[A-Z0-9_]+$/;

export function databaseFor({ tier, database }: Pick<TenantContext, "tier" | "database">): Hyperdrive | null {
  const rightKind = tier === "shared" ? database === SHARED : tier === "enterprise" && DEDICATED.test(database);
  if (!rightKind) return null;
  const binding = (env as unknown as Record<string, Hyperdrive | undefined>)[database];
  return binding?.connectionString ? binding : null;
}
