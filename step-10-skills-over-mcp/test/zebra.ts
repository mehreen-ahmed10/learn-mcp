import type { Connection } from "./auth-helpers";
import { asOwner } from "./owner-db";
import { embedProducts, savePolicy } from "./policy-helpers";

// Zebra Stationery: a tiny company for the isolation tests. Its IDs and order numbers are the
// same as the demo company's on purpose (customer 1, product 1, SO-10001), so a query that
// matches on an ID and forgets the company gets caught. Its names appear nowhere else, and it
// is small enough to add up by hand:
//   SO-10001  5 March   10 pens at 50, 2 pads at 100    700
//   SO-10002  20 March  5 pads at 120                   600
//   SO-10003  2 April   20 pens at 50                 1,000
export const ZEBRA_TOTALS = { orders: 3, revenue: 2300 };
export const ZEBRA_ROWS = { categories: 1, products: 2, customers: 4, orders: 3, order_items: 4, company_settings: 1, company_playbook: 1, policy_documents: 1, policy_passages: 2 };
export const ZEBRA_SETTINGS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 900 };

export async function loadZebra(orgId: string, url?: string): Promise<void> {
  await asOwner(async (db) => {
    const run = (sql: string) => db.query(sql, [orgId]);
    await db.query("BEGIN");
    await run("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Stationery')");
    await run("INSERT INTO products (org_id, product_id, name, category_id, list_price, description) VALUES ($1, 1, 'Zebra Pen', 1, 50, 'A striped pen for writing.'), ($1, 2, 'Zebra Pad', 1, 120, 'A striped pad of paper for writing notes.')");
    await run(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
      ($1, 1, 'Quill House', 'quill@zebra.example', 'Gwadar'), ($1, 2, 'Paper Barn', 'barn@zebra.example', 'Skardu'),
      ($1, 3, 'Twin Shop', 'one@zebra.example', 'Gwadar'), ($1, 4, 'Twin Shop', 'two@zebra.example', 'Skardu')`);
    await run("INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'SO-10001', 1, '2026-03-05'), ($1, 'SO-10002', 2, '2026-03-20'), ($1, 'SO-10003', 1, '2026-04-02')");
    await run(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES
      ($1, 'SO-10001', 1, 10, 50), ($1, 'SO-10001', 2, 2, 100), ($1, 'SO-10002', 2, 5, 120), ($1, 'SO-10003', 1, 20, 50)`);
    await run("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'PKR', 7, 900)");
    await run("INSERT INTO company_playbook (org_id, sales_targets) VALUES ($1, '{\"March 2026: 1,500 PKR\"}')");
    await savePolicy(db, orgId, "returns", "# Zebra returns\n1. Zebra pens may be returned within 9 days.\n2. Zebra pads may not be returned.");
    await embedProducts(db, orgId);
    await db.query("COMMIT");
  }, url);
}

/** Names and emails that belong to the demo company, and so to every company seeded from it. Zebra must never see one. */
export const demoNames = () =>
  asOwner(async (db) =>
    (await db.query<{ name: string }>(
      `SELECT name FROM customers WHERE org_id = 'demo-company' UNION SELECT email FROM customers WHERE org_id = 'demo-company'
       UNION SELECT name FROM products WHERE org_id = 'demo-company' UNION SELECT name FROM categories WHERE org_id = 'demo-company'`,
    )).rows.map((r) => r.name),
  );

type Answer = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
export type Call = (tool: string, args: Record<string, unknown>) => Promise<Answer>;

const QUESTIONS = ["monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city", "average_order_value", "repeat_customers", "inactive_customers", "slow_products", "price_changes"];
const COMPARISONS = ["customer_count", "customer_cities", "customer_emails", "total_revenue", "revenue_by_category"];

/** Every tool that reads or writes business rows (update_company_settings is in company-tools.test.ts, update_company_playbook in playbook.test.ts), called in every way that runs a different query. A new tool or question needs a line here. */
export const SALES_CALLS: Record<string, Record<string, unknown>[]> = {
  describe_schema: [{}],
  get_company_settings: [{}],
  answer_business_question: QUESTIONS.flatMap((question) => [{ question, limit: 50 }, { question, from: "2026-03-01", to: "2026-03-31", limit: 50 }]),
  compare_designs: COMPARISONS.map((question) => ({ question })),
  list_orders: [{ limit: 50 }, { limit: 1 }, { from: "2026-03-10", to: "2026-04-30" }, { customer: "quill" }, { product: "pad" }, { customer: "indus" }, { product: "oil" }],
  get_sales_summary: ["month", "product", "customer"].map((group_by) => ({ group_by, limit: 50 })),
  search_sales_policy: [{ question: "Can a pen be returned?" }, { question: "What is the capital of France?" }, { question: "Can an opened cooking oil be refunded?" }],
  find_products: [{ looking_for: "something striped for writing" }, { looking_for: "washing dishes" }, { looking_for: "cooking oil for frying" }],
  open_order_form: [{}, { customer: "Quill House", items: [{ product: "Zebra Pen" }] }],
  create_order: [
    { customer: "Nobody", items: [{ product: "Nothing", quantity: 1 }] }, // suggests names
    { customer: "Indus Traders", items: [{ product: "Cooking Oil 1L", quantity: 1 }] }, // exist, but in another company
    { customer: "Twin Shop", items: [{ product: "Zebra Pen", quantity: 1 }] }, // two customers share the name
    { customer: "Quill House", items: [{ product: "Zebra Pen", quantity: 1 }, { product: "Zebra Pad", quantity: 2 }], order_date: "2026-05-01" }, // saves SO-10004
  ],
};

/**
 * Makes every call, and returns "tool {arguments}" with its answer. The caller's own IDs become
 * labels, so two companies' answers can be compared. Calls that only read run ten at a time;
 * create_order runs last and in order, because each new order changes what the others would see.
 */
export async function answersOf(who: Connection, call: Call): Promise<[label: string, answer: Answer][]> {
  const ask = async (tool: string, args: Record<string, unknown>): Promise<[string, Answer]> => {
    const reply = await call(tool, args);
    // A page cursor holds the caller's IDs in base64. Decode it, so they become labels too.
    const cursor = reply.structuredContent?.nextCursor;
    const readable = (json: string) => (typeof cursor === "string" ? json.replaceAll(cursor, Buffer.from(cursor, "base64url").toString("utf8").replaceAll('"', "'")) : json);
    const answer = readable(JSON.stringify(reply)).replaceAll(who.orgId, "<company>").replaceAll(who.userId, "<user>");
    return [`${tool} ${JSON.stringify(args)}`, JSON.parse(answer) as Answer];
  };
  const { create_order, ...reads } = SALES_CALLS;
  const reading = Object.entries(reads).flatMap(([tool, calls]) => calls.map((args) => [tool, args] as const));
  const answers: [string, Answer][] = [];
  for (let i = 0; i < reading.length; i += 10) answers.push(...(await Promise.all(reading.slice(i, i + 10).map(([tool, args]) => ask(tool, args)))));
  for (const args of create_order!) answers.push(await ask("create_order", args));
  return answers;
}
