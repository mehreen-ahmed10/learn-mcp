// Who is calling: the user, the company they connected for, and their role there.
//
// It is worked out once per request, in src/index.ts, before any tool runs:
//   - userId and orgId come only from the verified access token (its sub and org_id
//     claims). No tool, resource or prompt ever takes a user or company ID as input.
//   - role is looked up in the member table on every request, so if an admin removes or
//     demotes someone, it takes effect on their very next call, not when the token expires.
// It then travels to the tools inside the SDK's authInfo, and tools read it with
// identityFrom(ctx).
import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";

export type Role = "admin" | "member";

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
}

// The organization plugin's roles. We create companies with an admin, and later members
// default to member; "owner" is Better Auth's built-in top role, treated as admin.
export function toRole(stored: string): Role | null {
  if (stored === "admin" || stored === "owner") return "admin";
  if (stored === "member") return "member";
  return null; // an unknown role gets no access rather than a guess
}

/** The caller's current role in that company, or null if they are no longer a member. */
export async function currentRole(db: D1Database, userId: string, orgId: string): Promise<Role | null> {
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1")
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row ? toRole(row.role) : null;
}

/** Packs the identity into the SDK's authInfo, so it reaches every handler of this request. */
export function toAuthInfo(identity: Identity, token: string, clientId: string, scopes: string[], expiresAt: number | undefined, resource: string): AuthInfo {
  return { token, clientId, scopes, expiresAt, resource: new URL(resource), extra: { identity } };
}

/**
 * The caller, inside a tool, resource or prompt handler. Throws if it's missing, which
 * would mean /mcp was reached without the token check: better to fail than to guess.
 */
export function identityFrom(ctx: Pick<ServerContext, "http">): Identity {
  const identity = ctx.http?.authInfo?.extra?.identity as Identity | undefined;
  if (!identity) throw new Error("No signed-in caller for this request.");
  return identity;
}
