import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addTool } from "./add-tool";
import type { AuthAdapter } from "./auth/auth";
import { toRole, type TenantContext } from "./tenant";
import { adminsOnly, logFailure, safely, toolError } from "./tool-helpers";

// Inviting and removing people. The organization plugin has web endpoints for this, but they
// expect a browser session, and a tool call has an access token instead. So these tools write
// the plugin's own records through Better Auth's database adapter. That skips the plugin's
// checks, so each tool makes them itself: the caller is an admin (from this request's tenant
// context), and every read and write names the caller's company. D1 has no row-level security,
// so those filters are the only guard.
//
// People are named by email. No tool takes a user ID or a company ID.

const INVITATION_HOURS = 48;
const MAX_OPEN_INVITATIONS = 100;

const emailField = z.email("Use a full email address, such as sana@example.com.").max(254);

interface Invitation { id: string; email: string; role: string; expiresAt: Date }
interface Member { id: string; userId: string; role: string }

const inCompany = ({ orgId }: TenantContext) => ({ field: "organizationId", value: orgId });

export interface MemberToolsOptions {
  /** Better Auth's database adapter. A function, because Better Auth starts up on first use. */
  adapter: () => Promise<AuthAdapter>;
  /** The server's public origin, for the invitation link. */
  baseURL: string;
}

export function registerMemberTools(server: McpServer, { adapter, baseURL }: MemberToolsOptions): void {
  /** This company's member with that email. Whether the email has an account elsewhere is never revealed. */
  async function memberByEmail(db: AuthAdapter, tenant: TenantContext, email: string): Promise<Member | null> {
    const user = await db.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
    return user && db.findOne<Member>({ model: "member", where: [inCompany(tenant), { field: "userId", value: user.id }] });
  }

  addTool(
    server,
    "invite_member",
    {
      title: "Invite someone to the company (admins only)",
      description:
        "Invite a person to the user's company by email, and get a link for the admin to send them. The server sends no email itself, so always show the user the link. The person joins only after they open it, sign in with that same email address, and accept. Only company admins may use it. Give the admin role only if the user asked for it.",
      inputSchema: z.object({
        email: emailField.describe("The email address of the person to invite. They must sign in with this address."),
        role: z.enum(["member", "admin"]).default("member").describe("What they may do: a member uses the sales tools; an admin also manages settings and people."),
      }),
      outputSchema: z.object({
        email: z.string().describe("Who is invited."),
        role: z.enum(["admin", "member"]).describe("The role they will have."),
        link: z.string().describe("The page where they accept. The admin sends it to them."),
        expiresAt: z.string().describe("When the invitation ends, as an ISO 8601 timestamp in UTC."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email: typed, role }, tenant) => {
      const refused = adminsOnly(tenant, "invite people", "Nobody was invited.");
      if (refused) return refused;
      const email = typed.toLowerCase(); // as Better Auth stores it
      return safely("invite_member", tenant, async () => {
        const db = await adapter();
        if (await memberByEmail(db, tenant, email)) return toolError(`${email} is already in your company. Nobody was invited.`);

        const open = await db.findMany<Invitation>({
          model: "invitation",
          where: [inCompany(tenant), { field: "status", value: "pending" }, { field: "expiresAt", operator: "gt", value: new Date() }],
          limit: MAX_OPEN_INVITATIONS,
        });
        const theirs = open.filter((invitation) => invitation.email === email);
        // Asking twice gives the same link. Asking for another role replaces the invitation.
        let invitation = theirs.find((earlier) => earlier.role === role);
        if (!invitation) {
          if (open.length - theirs.length >= MAX_OPEN_INVITATIONS) {
            return toolError(`Your company already has ${MAX_OPEN_INVITATIONS} open invitations. Wait until some are accepted or run out (after ${INVITATION_HOURS} hours). Nobody was invited.`);
          }
          await cancelInvitations(db, tenant, { field: "email", value: email });
          invitation = await db.create<Record<string, unknown>, Invitation>({
            model: "invitation",
            data: {
              organizationId: tenant.orgId,
              email,
              role,
              status: "pending",
              inviterId: tenant.userId,
              createdAt: new Date(),
              expiresAt: new Date(Date.now() + INVITATION_HOURS * 3_600_000),
            },
          });
        }
        const link = new URL(`/accept-invitation?id=${encodeURIComponent(invitation.id)}`, baseURL).toString();
        const expiresAt = new Date(invitation.expiresAt).toISOString();
        return {
          content: [
            {
              type: "text" as const,
              text: `Invitation ready for ${email} as ${role}. No email was sent: give them this link yourself.\n${link}\nThey must sign in with ${email}, and that address must be verified. It works until ${expiresAt}.`,
            },
          ],
          structuredContent: { email, role, link, expiresAt },
        };
      });
    },
  );

  addTool(
    server,
    "remove_member",
    {
      title: "Remove someone from the company (admins only)",
      description:
        "Remove a person from the user's company by email. They lose access on their very next call, and their open invitations are cancelled. The company's orders and data stay. To undo it, invite them again. Only company admins may use it, and the company's only admin can't be removed. Confirm the exact email with the user first; list_company_members shows it.",
      inputSchema: z.object({ email: emailField.describe("The email address of the member to remove, exactly as list_company_members shows it.") }),
      outputSchema: z.object({ removed: z.string().describe("The email address of the person who was removed.") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ email: typed }, tenant) => {
      const refused = adminsOnly(tenant, "remove people", "Nobody was removed.");
      if (refused) return refused;
      const email = typed.toLowerCase();
      return safely("remove_member", tenant, async () => {
        const db = await adapter();
        const member = await memberByEmail(db, tenant, email);
        if (!member) return toolError(`Nobody in your company has the email ${email}. Nobody was removed. Use list_company_members to see who is.`);
        if (toRole(member.role) === "admin") {
          const everyone = await db.findMany<Member>({ model: "member", where: [inCompany(tenant)], limit: 1000 });
          if (everyone.filter((m) => toRole(m.role) === "admin").length <= 1) {
            return toolError(`${email} is your company's only admin, so they can't be removed: nobody could manage the company. Invite another admin first. Nobody was removed.`);
          }
        }

        // Invitations first, so there is no moment when a removed person can still walk back in:
        // the ones sent to them, and the ones they sent, perhaps to an address of their own.
        await cancelInvitations(db, tenant, { field: "email", value: email });
        await cancelInvitations(db, tenant, { field: "inviterId", value: member.userId });
        // This is what ends their access: resolveTenant looks for this row on every request.
        await db.delete({ model: "member", where: [inCompany(tenant), { field: "id", value: member.id }] });

        // Tidying up: the app's approval and refresh tokens for this company. If they are invited
        // back one day, they must connect again. Their access is already gone, so a failure here
        // is logged and doesn't make the removal look as if it failed.
        try {
          const theirs = [{ field: "userId", value: member.userId }, { field: "referenceId", value: tenant.orgId }];
          await db.deleteMany({ model: "oauthRefreshToken", where: theirs });
          await db.deleteMany({ model: "oauthConsent", where: theirs });
        } catch (error) {
          logFailure("remove_member", tenant, error);
        }
        return {
          content: [{ type: "text" as const, text: `${email} was removed from your company. Their next call is refused.` }],
          structuredContent: { removed: email },
        };
      });
    },
  );
}

const cancelInvitations = (db: AuthAdapter, tenant: TenantContext, whose: { field: "email" | "inviterId"; value: string }) =>
  db.updateMany({ model: "invitation", where: [inCompany(tenant), { field: "status", value: "pending" }, whose], update: { status: "canceled" } });
