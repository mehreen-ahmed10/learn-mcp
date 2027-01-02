import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addTool } from "./add-tool";
import { playbookSchema, savePlaybook, type Playbook } from "./playbook";
import { readSettings, saveSettings, settingsSchema, type Settings } from "./settings";
import { toRole } from "./tenant";
import { adminsOnly, safely, safelyQuery, toolError } from "./tool-helpers";

// Tools about the company itself: which ones the user belongs to, and this one's settings and playbook.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const inWords = (s: Settings) =>
  `Currency ${s.currency}. The financial year starts in ${MONTHS[s.fiscal_year_start_month - 1]}. An order of ${s.sales_threshold.toLocaleString("en-US")} ${s.currency} or more is a large sale.`;

const countLines = (p: Playbook) => `sales targets: ${p.sales_targets.length}, product terms: ${p.product_terms.length}, sign-off steps: ${p.sign_off_steps.length}`;

const HOW_TO_SWITCH =
  "This connection works in one company only, and no tool can change that. To work in another, the user disconnects this server in their AI app, connects it again, and picks the other company on the page that opens.";

export function registerCompanyTools(server: McpServer, authDb: D1Database): void {
  addTool(
    server,
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to, their role in each, and which one this connection works in. Use this when the user asks which companies they have or wants to switch company. It can't switch: the answer says how the user can, by connecting again.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z
          .array(
            z.object({
              name: z.string().describe("The company's name."),
              role: z.enum(["admin", "member"]).describe("The user's role there."),
              current: z.boolean().describe("True for the one company this connection works in."),
            }),
          )
          .describe("The user's companies, the one they joined first at the top."),
        howToSwitch: z.string().describe("What to tell a user who wants to work in another company."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (_input, tenant) =>
      safely("list_my_companies", tenant, async () => {
        // The only query that looks beyond the current company, so it filters on the user instead.
        const { results } = await authDb
          .prepare("SELECT o.id, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ? ORDER BY m.createdAt, m.id")
          .bind(tenant.userId)
          .all<{ id: string; name: string; role: string }>();
        const companies = results.flatMap(({ id, name, role: stored }) => {
          const role = toRole(stored);
          return role ? [{ name, role, current: id === tenant.orgId }] : [];
        });
        const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.current ? " (this connection)" : ""}`);
        return {
          content: [{ type: "text" as const, text: `You belong to ${companies.length} ${companies.length === 1 ? "company" : "companies"}:\n${lines.join("\n")}\n${HOW_TO_SWITCH}` }],
          structuredContent: { companies, howToSwitch: HOW_TO_SWITCH },
        };
      }),
  );

  addTool(
    server,
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the settings of the user's company: its currency, the month its financial year starts, and the amount that makes an order a large sale. Anyone in the company may use it. Use this before you mention a currency, a financial year or a large sale. Right after a change, it can show the old values for a few minutes.",
      inputSchema: z.object({}),
      outputSchema: z.object({ settings: settingsSchema.nullable().describe("The settings, or null if an admin hasn't set them yet. Then don't guess them.") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (_input, tenant) =>
      safelyQuery("get_company_settings", tenant, async () => {
        const settings = await readSettings(tenant);
        const text = settings ? inWords(settings) : "This company has no settings yet. Don't guess a currency or financial year. An admin can set them with update_company_settings.";
        return { content: [{ type: "text" as const, text }], structuredContent: { settings } };
      }),
  );

  addTool(
    server,
    "update_company_settings",
    {
      title: "Update company settings (admins only)",
      description:
        "Change the settings of the user's company: currency, the month its financial year starts, or the amount that makes an order a large sale. Send only the ones to change; the first time, send all three. Changing the currency relabels amounts and converts nothing. Only company admins may use it. Use values the user gave you, never guesses.",
      inputSchema: settingsSchema.partial(),
      outputSchema: z.object({ settings: settingsSchema.describe("All the settings as they are now.") }),
      // It overwrites the old values, so an app should ask the user first.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (change, tenant) => {
      const refused = adminsOnly(tenant, "change the company's settings", "Nothing was changed.");
      if (refused) return refused;
      if (Object.values(change).every((value) => value === undefined)) {
        return toolError("Nothing to change. Send at least one of currency, fiscal_year_start_month or sales_threshold.");
      }
      if (change.currency && !Intl.supportedValuesOf("currency").includes(change.currency)) {
        return toolError(`${change.currency} isn't a currency code. Use a three-letter ISO 4217 code such as PKR, USD or EUR. Nothing was changed.`);
      }
      return safelyQuery("update_company_settings", tenant, async () => {
        const settings = await saveSettings(tenant, change);
        if (!settings) {
          return toolError("This company has no settings yet, so the first time all three are needed: currency, fiscal_year_start_month and sales_threshold. Ask the user for the missing ones. Nothing was saved.");
        }
        return { content: [{ type: "text" as const, text: `Saved. ${inWords(settings)}` }], structuredContent: { settings } };
      });
    },
  );

  addTool(
    server,
    "update_company_playbook",
    {
      title: "Update the company playbook (admins only)",
      description:
        "Save the sales targets, product terms or sign-off steps of the user's company, which everyone in the company then sees in the company-playbook skill. Send only the lists to change. Each list you send replaces that whole list, so include the lines to keep; an empty list clears it. Before you replace a list, show the user the full new list and get their yes. Only company admins may use it. Use the user's own words, and never add or change a line yourself. For the currency, financial year or large-sale amount, use update_company_settings. For full policies, use add_policy_document.",
      inputSchema: playbookSchema.partial(),
      outputSchema: z.object({
        playbook: playbookSchema.describe("The whole playbook as it is now."),
        before: playbookSchema.describe("The whole playbook as it was, in case the user wants a line back."),
      }),
      // It replaces whole lists, so an app should ask the user first.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (change, tenant) => {
      const refused = adminsOnly(tenant, "change the company's playbook", "Nothing was changed.");
      if (refused) return refused;
      if (Object.values(change).every((list) => list === undefined)) {
        return toolError("Nothing to change. Send at least one of sales_targets, product_terms or sign_off_steps.");
      }
      return safelyQuery("update_company_playbook", tenant, async () => {
        const { before, playbook } = await savePlaybook(tenant, change);
        const text = `Saved. The playbook now has ${countLines(playbook)}. Before, it had ${countLines(before)}. AI apps may ask each user to approve the changed company-playbook skill again.`;
        return { content: [{ type: "text" as const, text }], structuredContent: { playbook, before } };
      });
    },
  );
}
