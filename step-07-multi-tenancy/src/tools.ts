import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { identityFrom, toRole } from "./auth/identity";
import { failureKind } from "./db";
import { registerCreateOrder } from "./create-order";
import { registerOrderTools } from "./order-tools";
import { registerSalesTools } from "./sales-tools";

// Tool names, descriptions and schemas are prompts: the model reads them to decide
// which tool to call and what to send, so they say plainly what each tool does, when to
// use it, and which sibling tool to use instead.
//
// This file holds the account tools (who_am_i, list_company_members), which read the
// sign-in database (D1). The sales tools, which read Neon, are in
// sales-tools.ts, order-tools.ts and create-order.ts.

// A company in this step has a handful of people; this cap keeps the reply small if not.
const MAX_MEMBERS = 100;

const companyMembersOutput = z.object({
  members: z
    .array(
      z.object({
        name: z.string().describe("The member's name."),
        email: z.string().describe("The member's email address."),
        role: z.enum(["admin", "member"]).describe("Their role in the company."),
        joinedAt: z.string().describe("When they joined the company, as an ISO 8601 timestamp in UTC."),
      }),
    )
    .describe(`The company's members, earliest first, at most ${MAX_MEMBERS}.`),
});

const whoAmIOutput = z.object({
  userId: z.string().describe("The signed-in user's ID."),
  orgId: z.string().describe("The ID of the company this connection is for."),
  role: z.enum(["admin", "member"]).describe("The user's current role in that company."),
});

// A tool error the model can read and act on. isError tells the model the call failed,
// and the text says what went wrong and what to do next.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// Runs a tool's work and turns an unexpected failure (D1 down, rate limited)
// into a recoverable error instead of an exception. The details go to the Worker's logs,
// not to the model: internal error text is no help to it and can leak how the server works.
export async function safely<T>(tool: string, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await work();
  } catch (error) {
    console.error(JSON.stringify({ event: "tool_failed", tool, failure: failureKind(error) }));
    return toolError(
      `${tool} couldn't reach the sign-in database just now, so nothing was changed. Try again in a moment; if it keeps failing, tell the user the sign-in service is having trouble.`,
    );
  }
}

// authDb is the sign-in database (D1), used only by list_company_members to read the
// company's member list. Sales data is in Neon.
export function registerTools(server: McpServer, authDb: D1Database): void {
  // Shows the identity the server worked out from the token, so you can check sign-in
  // end to end from Claude or ChatGPT. It takes no input: the caller can't claim to be
  // anyone else.
  server.registerTool(
    "who_am_i",
    {
      title: "Who am I",
      description:
        "Show who the server thinks is calling: the signed-in user's ID, the company they connected with, and their role there (admin or member). Use this when the user asks which account or company they are using.",
      inputSchema: z.object({}),
      outputSchema: whoAmIOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      const { userId, orgId, role } = identityFrom(ctx);
      return {
        content: [{ type: "text" as const, text: `You are user ${userId}, signed in to company ${orgId} as ${role}.` }],
        structuredContent: { userId, orgId, role },
      };
    },
  );


  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in the user's company, with each person's name, email, role (admin or member) and when they joined. Only company admins may use it; for a member it returns a permission error. Use this when an admin asks who is in their company or team.",
      inputSchema: z.object({}),
      outputSchema: companyMembersOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      const { orgId, role } = identityFrom(ctx);
      // The role was looked up in the database for this very request (src/index.ts).
      if (role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can list the company's members, and you are a member. Nothing was shown. If you need the member list, ask an admin of your company.",
        );
      }
      return safely("list_company_members", async () => {
        // Only this company's members: the company ID comes from the verified token.
        const { results } = await authDb
          .prepare(
            `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
             FROM member m JOIN user u ON u.id = m.userId
             WHERE m.organizationId = ?
             ORDER BY m.createdAt
             LIMIT ?`,
          )
          .bind(orgId, MAX_MEMBERS)
          .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
        const members = results.map((row) => ({
          name: row.name,
          email: row.email,
          role: toRole(row.role) ?? "member",
          // D1 may hand back a date as a string or a number; always show ISO 8601.
          joinedAt: new Date(row.joinedAt).toISOString(),
        }));
        const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}, joined ${m.joinedAt.slice(0, 10)}`);
        return {
          content: [{ type: "text" as const, text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }],
          structuredContent: { members },
        };
      });
    },
  );

  registerSalesTools(server);
  registerOrderTools(server);
  registerCreateOrder(server);
}
