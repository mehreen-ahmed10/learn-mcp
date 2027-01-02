import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callMcp, callTool } from "./mcp-client";
import { seedCompany } from "./sales-helpers";
import { QUESTION_NAMES } from "../src/sales-queries";

// The three sales tools, called through /mcp as a signed-in client would, against this
// run's own Neon branch. Ayesha's company has the sample sales; nobody else's does.

type Rows = Record<string, string | number | null>[];

describe.skipIf(!env.TEST_OWNER_URL)("the sales tools", () => {
  let ayesha: Connection;
  beforeAll(async () => {
    ayesha = await signUpAndConnect("Ayesha");
    await seedCompany(ayesha.orgId);
  });

  it("lists exactly the account and sales tools, and marks the sales tools read-only", async () => {
    const reply = (await callMcp(1, "tools/list", {}, ayesha.token)) as {
      result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
    };
    const tools = reply.result.tools;
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "answer_business_question", "compare_designs", "create_order", "describe_schema", "get_sales_summary", "list_company_members", "list_orders", "open_order_form", "who_am_i",
        "list_my_companies", "get_company_settings", "update_company_settings", "update_company_playbook", "invite_member", "remove_member",
        "search_sales_policy", "find_products", "add_policy_document",
      ].sort(),
    );
    for (const name of ["describe_schema", "answer_business_question", "compare_designs", "list_orders", "get_sales_summary", "search_sales_policy", "find_products", "open_order_form"]) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint).toBe(true);
    }
  });

  it("describe_schema shows the keys, with the company in each, and the caller's row counts", async () => {
    const result = await callTool("describe_schema", {}, 1, ayesha.token);
    expect(result.isError).toBeFalsy();
    const tables = (result.structuredContent as { tables: { name: string; primaryKey: string[]; rowsInYourCompany: number; foreignKeys: { columns: string[]; referencesTable: string }[] }[] }).tables;
    const items = tables.find((t) => t.name === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(items.foreignKeys).toContainEqual(expect.objectContaining({ columns: ["org_id", "product_id"], referencesTable: "products" }));
    expect(items.rowsInYourCompany).toBe(362);
    expect(tables.find((t) => t.name === "customers")?.rowsInYourCompany).toBe(12);
  });

  it("answers every one of the ten questions", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const [i, question] of QUESTION_NAMES.entries()) {
      const result = await callTool("answer_business_question", { question }, i + 1, ayesha.token);
      expect(result.isError, question).toBeFalsy();
      expect((result.structuredContent as { rows: Rows }).rows.length, question).toBeGreaterThan(0);
    }
  });

  it("gives the right numbers: the year's revenue, and a quarter of months", async () => {
    const year = await callTool("answer_business_question", { question: "average_order_value" }, 1, ayesha.token);
    expect((year.structuredContent as { rows: Rows }).rows[0]).toMatchObject({ orders: 152, revenue: 3169960 });

    const q1 = await callTool("answer_business_question", { question: "monthly_revenue", from: "2026-01-01", to: "2026-03-31" }, 2, ayesha.token);
    expect((q1.structuredContent as { rows: Rows }).rows.map((r) => r.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
  });

  it("finds the three products whose price rose in July (the copy on purpose at work)", async () => {
    const result = await callTool("answer_business_question", { question: "price_changes" }, 1, ayesha.token);
    const rows = (result.structuredContent as { rows: Rows }).rows;
    expect(rows.map((r) => r.product)).toEqual(["Black Tea 475g", "Cooking Oil 1L", "Ghee 1kg"]);
    expect(rows.find((r) => r.product === "Cooking Oil 1L")).toMatchObject({ list_price: 620, lowest_sale_price: 560 });
  });

  it("never runs SQL from the model", async () => {
    const asSql = await callTool("answer_business_question", { question: "SELECT * FROM customers" }, 1, ayesha.token);
    expect(asSql.isError).toBe(true);
    // An extra field is refused, and nothing runs.
    const extra = await callTool("answer_business_question", { question: "top_products", sql: "DROP TABLE customers" }, 2, ayesha.token);
    expect(extra.isError).toBe(true);
    expect(extra.content[0]!.text).toContain("sql");
    const still = await callTool("describe_schema", {}, 3, ayesha.token);
    expect(JSON.stringify(still.structuredContent)).toContain('"customers"');
  });

  it("explains a from date after the to date", async () => {
    const result = await callTool("answer_business_question", { question: "top_products", from: "2026-06-01", to: "2026-01-01" }, 1, ayesha.token);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("after");
  });

  it("compare_designs finds Indus Traders' two cities and the sales the spreadsheet can't add up", async () => {
    const cities = await callTool("compare_designs", { question: "customer_cities" }, 1, ayesha.token);
    const differences = (cities.structuredContent as { differences: string[] }).differences;
    expect(differences).toEqual(["Indus Traders: the spreadsheet says Islamabad, Lahore; the normalized design says Islamabad."]);

    const revenue = await callTool("compare_designs", { question: "total_revenue" }, 2, ayesha.token);
    expect((revenue.structuredContent as { differences: string[] }).differences[0]).toContain("4 rows hold two prices");
  });
});

describe.skipIf(!env.TEST_OWNER_URL)("tenant isolation: each company sees only its own sales", () => {
  it("shows another company no rows, no counts and no comparison", async () => {
    const ayesha = await signUpAndConnect("Ayesha");
    const bilal = await signUpAndConnect("Bilal"); // his own, empty company
    await seedCompany(ayesha.orgId);

    const mine = await callTool("answer_business_question", { question: "best_customers" }, 1, ayesha.token);
    expect((mine.structuredContent as { rows: Rows }).rows.length).toBeGreaterThan(0);

    for (const question of QUESTION_NAMES) {
      const theirs = await callTool("answer_business_question", { question }, 2, bilal.token);
      const rows = (theirs.structuredContent as { rows: Rows }).rows;
      // average_order_value always returns one summary row; for an empty company it is all zeros.
      if (question === "average_order_value") expect(rows).toEqual([{ orders: 0, revenue: 0, average_order_value: 0, largest_order: 0 }]);
      else expect(rows, question).toEqual([]);
    }

    const schema = await callTool("describe_schema", {}, 3, bilal.token);
    const counts = (schema.structuredContent as { tables: { rowsInYourCompany: number }[] }).tables.map((t) => t.rowsInYourCompany);
    expect(counts).toEqual([0, 0, 0, 0, 0]);

    const compare = await callTool("compare_designs", { question: "customer_cities" }, 4, bilal.token);
    expect(compare.isError).toBe(true);
    expect(compare.content[0]!.text).toContain("no sales data yet");
  });
});
