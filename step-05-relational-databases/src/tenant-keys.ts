// Tenant helpers: the one place that builds storage keys from the caller's identity.
//
// Every note key starts with the company, then the user:
//   org:<orgId>:user:<userId>:note:<noteId>
// The IDs come from the verified token (see src/auth/identity.ts), never from tool input,
// so a caller can only ever build keys inside their own prefix. Listing by that prefix is
// what keeps one user's notes out of another user's list, and one company's out of another's.
import type { Identity } from "./auth/identity";

export type Owner = Pick<Identity, "orgId" | "userId">;

/** The prefix of every note key that belongs to this user in this company. */
export function notePrefix(owner: Owner): string {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

/** The KV key of one of this user's notes. */
export function noteKey(owner: Owner, noteId: string): string {
  return notePrefix(owner) + noteId;
}
