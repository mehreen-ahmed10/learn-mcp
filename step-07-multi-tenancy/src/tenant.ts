import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inTransaction, type Db } from "./db";

// THE TENANT MODULE. A tenant is one customer company. Everything the server needs to know
// about "whose request is this?" is worked out here, once per request, and handed to every
// tool, resource and prompt (see TENANCY.md).
//
//   userId, orgId  from the verified access token only. The user picks the company when they
//                  connect, and the token speaks for that company for its whole life.
//   role           from the member table, read on every request. So someone who is removed or
//                  demoted loses access on their next call, not when their token runs out.
//   tier           which kind of database the company has. Only forTenant may care.
//
// Membership decides which company's data a call may touch. The role decides what it may do there.

export type Role = "admin" | "member";

// Everyone is on the shared database for now. The next prompt adds the tenants table and reads
// the tier from it, in resolveTenant below.
export type Tier = "shared" | "enterprise";

/**
 * Who some work is for. It is small enough to send along with work that happens later: a queue
 * message, a Workflow's params, a task or an event. It has no role on purpose. The work may run
 * long after the request, so whoever handles it must call resolveTenant and use today's role.
 */
export const tenantEnvelopeSchema = z.strictObject({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1).describe("The request that started the work, to follow it through the logs."),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

/** The caller of this request. Read-only, so no tool can change whose request it is. */
export type TenantContext = Readonly<TenantEnvelope & { role: Role; tier: Tier }>;

// The organization plugin's roles. We create companies with an admin, and later members
// default to member; "owner" is Better Auth's built-in top role, treated as admin.
export function toRole(stored: string): Role | null {
  if (stored === "admin" || stored === "owner") return "admin";
  if (stored === "member") return "member";
  return null; // an unknown role gets no access rather than a guess
}

/**
 * Turns "this user, for this company" into a tenant context, or null if they are not a member
 * of that company right now. Never remember the answer: the next request must ask again.
 */
export async function resolveTenant(authDb: D1Database, { orgId, userId, requestId }: TenantEnvelope): Promise<TenantContext | null> {
  const row = await authDb
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1")
    .bind(userId, orgId)
    .first<{ role: string }>();
  const role = row && toRole(row.role);
  return role ? Object.freeze({ orgId, userId, requestId, role, tier: "shared" as const }) : null;
}

/** Puts the tenant context where the SDK hands it to every handler of this request. */
export const withTenant = (authInfo: AuthInfo, tenant: TenantContext): AuthInfo => ({ ...authInfo, extra: { tenant } });

/**
 * The tenant context, inside a handler. Tools get it from addTool (src/add-tool.ts); a resource
 * or prompt handler calls this first. Throws if it's missing, which would mean /mcp was reached
 * without the token check: better to fail than to guess.
 */
export function tenantFrom(ctx: Pick<ServerContext, "http">): TenantContext {
  const tenant = ctx.http?.authInfo?.extra?.tenant as TenantContext | undefined;
  if (!tenant) throw new Error("No signed-in caller for this request.");
  return tenant;
}

// ---------- names that start with the company ----------
//
// Two companies can never share an entry, because the company is the first part of its name.

type Company = Pick<TenantContext, "orgId">;

// An empty part would make a name like "org::settings", which every caller with the same bug
// would share. A ":" inside a part is escaped (%3A), so ("a:b") and ("a", "b") stay different.
function scoped(...parts: string[]): string {
  if (parts.some((part) => typeof part !== "string" || part === "")) throw new Error("A tenant-scoped name can't have an empty part.");
  return parts.map(encodeURIComponent).join(":");
}

/** The company, as it is written in keys, object names and logs: org:<orgId>. */
export const companyName = ({ orgId }: Company): string => scoped("org", orgId);

/** A Workers KV key: tenantKey(tenant, "settings") is org:<orgId>:settings. */
export function tenantKey({ orgId }: Company, ...parts: [string, ...string[]]): string {
  if (parts.length === 0) throw new Error("A tenant key needs a name after the company.");
  return scoped("org", orgId, ...parts);
}

/**
 * A Durable Object name. By default one object per person in a company, org:<orgId>:user:<userId>,
 * because the same person in two companies must have two. Use "company" for something the whole
 * company shares, such as a limit on its calls.
 */
export const tenantObjectName = (tenant: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string =>
  scope === "company" ? companyName(tenant) : scoped("org", tenant.orgId, "user", tenant.userId);

/** What to send with work that happens later. Only these three fields leave the request. */
export const tenantEnvelope = ({ orgId, userId, requestId }: TenantContext): TenantEnvelope => ({ orgId, userId, requestId });

/** What every log line says about the caller: IDs only, never a name, an email or a row. */
export const logFields = (tenant: TenantContext) => ({ org: companyName(tenant), user: tenant.userId, request: tenant.requestId });

// ---------- the business database ----------

// Longer than any of our queries should take, short enough that the user isn't left waiting.
const QUERY_TIMEOUT_MS = "3000";

/**
 * Runs a tool's queries as the caller's company, in one transaction. It is the only way a tool
 * reaches the business tables: none opens a connection or sets the company itself. That leaves
 * one place to get right, and to check.
 *
 * The company is set for this transaction only (the "true"), because the connection goes back to
 * Hyperdrive's pool afterwards and the next transaction on it may belong to another company.
 * Row-level security (migration 0007) then hides every other company's rows.
 *
 * The queries still filter on org_id themselves. That is the first guard, and the policies are
 * the second: a mistake in one is caught by the other.
 */
export function forTenant<T>(tenant: TenantContext, work: (db: Db, orgId: string) => Promise<T>): Promise<T> {
  return inTransaction(async (db) => {
    await db.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)", [tenant.orgId, QUERY_TIMEOUT_MS]);
    return work(db, tenant.orgId);
  }, logFields(tenant));
}
