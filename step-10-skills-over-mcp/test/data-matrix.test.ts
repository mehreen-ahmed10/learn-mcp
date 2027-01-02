import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { asCompany, attempt } from "./company-db";
import { callMcp, callTool } from "./mcp-client";
import { asOwner } from "./owner-db";
import { seedCompany } from "./sales-helpers";
import { answersOf, demoNames, loadZebra, SALES_CALLS, ZEBRA_ROWS, ZEBRA_SETTINGS, ZEBRA_TOTALS } from "./zebra";

// THE DATA MATRIX (book lesson 19.12). Acting as one company, Zebra, it tries every business
// table and every tool, and must find everything of Zebra's and nothing of anyone else's.
// "Everything of its own" matters as much: a tool that shows nobody anything is broken too.
//
// It finds the tables in the database and the tools on the server, not in a list written
// here, so a table or tool added later fails until it is covered.

// These have a test of their own for two companies: test/company-tools.test.ts, test/policy-tools.test.ts, or below.
const COMPANY_TOOLS = ["who_am_i", "list_company_members", "list_my_companies", "update_company_settings", "update_company_playbook", "invite_member", "remove_member", "add_policy_document"];

const REFUSED = "42501"; // Postgres: "new row violates row-level security policy"
const POLICY = "(org_id = current_setting('app.tenant_id'::text, true))";

describe.skipIf(!env.TEST_OWNER_URL)("data matrix", () => {
  let zebra: Connection;
  let rival: Connection; // a company with the full sample data, and the same IDs as Zebra
  let tables: string[];
  beforeAll(async () => {
    zebra = await signUpAndConnect("Zara");
    rival = await signUpAndConnect("Rival Rashid");
    await loadZebra(zebra.orgId);
    await seedCompany(rival.orgId);
    tables = await asOwner(async (db) =>
      (await db.query<{ name: string }>("SELECT tablename::text AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY 1")).rows.map((r) => r.name),
    );
  });

  describe("every table", () => {
    it("is covered here, and Zebra has rows in it", () => {
      expect(tables).toEqual(Object.keys(ZEBRA_ROWS).sort());
    });

    it("has row-level security enabled and forced, with the one policy for every role", async () => {
      const { rows } = await asOwner((db) =>
        db.query(
          `SELECT c.relname::text AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                  (SELECT json_agg(json_build_object('for', p.cmd, 'roles', p.roles::text, 'using', p.qual, 'check', p.with_check))
                     FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
             FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) ORDER BY 1`,
          [tables],
        ),
      );
      expect(rows).toEqual(tables.map((name) => ({ name, enabled: true, forced: true, policies: [{ for: "ALL", roles: "{public}", using: POLICY, check: POLICY }] })));
    });

    it("has the company in every key, so an 'already exists' error can't reveal another company's ID", async () => {
      const { rows } = await asOwner((db) =>
        db.query(
          `SELECT i.indexrelid::regclass::text AS key FROM pg_index i
            WHERE i.indisunique AND i.indrelid::regclass::text = ANY($1)
              AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attname = 'org_id' AND a.attnum = ANY(i.indkey))`,
          [tables],
        ),
      );
      expect(rows).toEqual([]);
    });

    // One row of results per table, so a failure shows exactly which table let what through.
    const everyTable = <T>(company: string | null, tryIt: (db: Parameters<typeof attempt>[0], table: string) => Promise<T>) =>
      asCompany(company, async (db) => {
        const results: Record<string, T> = {};
        for (const table of tables) results[table] = await tryIt(db, table);
        return results;
      });
    const all = <T>(value: T) => Object.fromEntries(tables.map((table) => [table, value]));

    it("shows Zebra all its own rows, and nobody else's, even with no WHERE clause", async () => {
      expect(await everyTable(zebra.orgId, async (db, table) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n)).toEqual(ZEBRA_ROWS);
      expect(await everyTable(zebra.orgId, (db, table) => attempt(db, `SELECT 1 FROM ${table} WHERE org_id <> $1`, [zebra.orgId]))).toEqual(all(0));
    });

    it("lets Zebra change or delete none of the rival's rows", async () => {
      expect(await everyTable(zebra.orgId, (db, table) => attempt(db, `UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [rival.orgId]))).toEqual(all(0));
      expect(await everyTable(zebra.orgId, (db, table) => attempt(db, `DELETE FROM ${table} WHERE org_id = $1`, [rival.orgId]))).toEqual(all(0));
    });

    it("refuses a row Zebra writes for the rival, or hands over to it", async () => {
      const copyOwnRowTo = (table: string) => `INSERT INTO ${table} SELECT (jsonb_populate_record(own, jsonb_build_object('org_id', $1::text))).* FROM ${table} AS own LIMIT 1`;
      expect(await everyTable(zebra.orgId, (db, table) => attempt(db, copyOwnRowTo(table), [rival.orgId]))).toEqual(all(REFUSED));
      expect(await everyTable(zebra.orgId, (db, table) => attempt(db, `UPDATE ${table} SET org_id = $1`, [rival.orgId]))).toEqual(all(REFUSED));
    });

    it("shows nothing when no company is set, not even on a connection that had one a moment ago", async () => {
      expect(await everyTable(null, (db, table) => attempt(db, `SELECT 1 FROM ${table}`))).toEqual(all(0));
      expect(await everyTable("", (db, table) => attempt(db, `SELECT 1 FROM ${table}`))).toEqual(all(0));
      expect(await asCompany(null, (db) => attempt(db, "INSERT INTO categories (org_id, name) VALUES ($1, 'Sneaky')", [zebra.orgId]))).toBe(REFUSED);
    });
  });

  describe("every tool", () => {
    it("is covered here", async () => {
      const reply = (await callMcp(1, "tools/list", {}, zebra.token)) as { result: { tools: { name: string }[] } };
      expect(reply.result.tools.map((t) => t.name).sort()).toEqual([...Object.keys(SALES_CALLS), ...COMPANY_TOOLS].sort());
    });

    it("the account tools show Zebra's own user, company and members only", async () => {
      expect((await callTool("who_am_i", {}, 1, zebra.token)).structuredContent).toMatchObject({ userId: zebra.userId, orgId: zebra.orgId });
      const members = JSON.stringify(await callTool("list_company_members", {}, 1, zebra.token));
      expect(members).toContain("Zara");
      expect(members).not.toContain("Rival Rashid");
    });

    it("the sales tools give Zebra its own numbers, and never a rival's name", async () => {
      const answers = await answersOf(zebra, (tool, args) => callTool(tool, args, 1, zebra.token));
      const answer = (label: string) => {
        const found = answers.find(([l]) => l === label);
        if (!found) throw new Error(`No call ${label}`);
        return found[1];
      };
      const data = (label: string) => answer(label).structuredContent as Record<string, any>; // any: each tool's answer has its own shape

      const { company_settings: _settings, company_playbook: _playbook, policy_documents: _documents, policy_passages: _passages, ...SALES_ROWS } = ZEBRA_ROWS; // describe_schema covers the sales tables only
      // Everything of its own. These numbers were added up by hand (test/zebra.ts).
      expect(Object.fromEntries(data("describe_schema {}").tables.map((t: { name: string; rowsInYourCompany: number }) => [t.name, t.rowsInYourCompany]))).toEqual(SALES_ROWS);
      expect(data("get_company_settings {}").settings).toEqual(ZEBRA_SETTINGS);
      expect(data('answer_business_question {"question":"average_order_value","limit":50}').rows[0]).toMatchObject(ZEBRA_TOTALS);
      for (const [label, { isError, structuredContent }] of answers) {
        if (!label.startsWith("answer_business_question")) continue;
        expect(isError, label).toBeFalsy();
        expect((structuredContent as { rows: unknown[] }).rows.length, label).toBeGreaterThan(0);
      }
      for (const group_by of ["month", "product", "customer"]) {
        const summary = data(`get_sales_summary {"group_by":"${group_by}","limit":50}`);
        expect(summary.totals, group_by).toMatchObject(ZEBRA_TOTALS);
        expect(summary.groups, group_by).toHaveLength(2);
      }
      expect(data('list_orders {"limit":50}').orders.map((o: { orderId: string; total: number }) => [o.orderId, o.total])).toEqual([["SO-10003", 1000], ["SO-10002", 600], ["SO-10001", 700]]);
      expect(data('compare_designs {"question":"total_revenue"}').normalized).toEqual([{ revenue: 2300 }]);
      expect(data('compare_designs {"question":"customer_count"}').normalized).toEqual([{ customers: 4 }]);
      const created = answers.at(-1)![1];
      expect(created.structuredContent, created.content[0]!.text).toMatchObject({ orderId: "SO-10004", total: 290 });

      // Nothing of anyone else's. compare_designs shows the shared demo spreadsheet by design,
      // so only its "normalized" half, the company's own tables, is checked.
      const foreign = await demoNames();
      expect(foreign.length).toBeGreaterThan(30);
      for (const [label, { content, structuredContent }] of answers) {
        const answered = label.startsWith("compare_designs") ? JSON.stringify(structuredContent?.normalized) : JSON.stringify({ content, structuredContent });
        const shown = answered.replaceAll("such as Staples or Spices", ""); // describe_schema's own help text, the same for everyone
        // What the caller typed may be repeated back to them ("No customer called ...").
        const leaked = foreign.filter((name) => shown.includes(name) && !label.includes(name));
        expect(leaked, label).toEqual([]);
      }

      // The rival's customer and product get the same words as ones that exist nowhere.
      const words = (label: string) => answer(label).content[0]!.text;
      const theirs = words('create_order {"customer":"Indus Traders","items":[{"product":"Cooking Oil 1L","quantity":1}]}');
      const nowhere = words('create_order {"customer":"Nobody","items":[{"product":"Nothing","quantity":1}]}');
      expect(theirs.replace("Indus Traders", "Nobody").replace("Cooking Oil 1L", "Nothing")).toBe(nowhere);
    });

    it("the rival's own answers are untouched by Zebra's new order", async () => {
      const summary = await callTool("get_sales_summary", { group_by: "month" }, 1, rival.token);
      expect(summary.structuredContent).toMatchObject({ totals: { orders: 152, revenue: 3169960 } });
    });
  });
});
