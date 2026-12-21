import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { identityFrom } from "./auth/identity";
import { withDb } from "./db";
import { BUSINESS_QUESTIONS, QUESTION_NAMES } from "./sales-queries";

// The three sales tools. All of them only read, all of them run SQL written here (never
// SQL from the model), and every query is limited to the caller's company: org_id comes
// from the verified token, never from the tool's input.

// The tables the tools describe, with a plain-English line each for the model.
const TABLES = {
  customers: "The shops that buy from the company: one row per customer, with their email and city.",
  categories: "Product categories, such as Staples or Spices.",
  products: "The catalog: one row per product, its category and today's list price.",
  orders: "One row per order: which customer placed it and on what date.",
  order_items: "The lines of each order: which product, how many, and the unit price on the day of the sale.",
} as const;
const TABLE_NAMES = Object.keys(TABLES);

// A cell in a result: Postgres numbers, text and dates arrive as number, string or null.
const cell = z.union([z.string(), z.number(), z.null()]);
const row = z.record(z.string(), cell);

// ---------- describe_schema ----------

const describeSchemaOutput = z.object({
  tables: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      rowsInYourCompany: z.number().describe("How many rows of this table belong to the caller's company."),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(z.object({ columns: z.array(z.string()), referencesTable: z.string(), referencesColumns: z.array(z.string()) })),
      unique: z.array(z.array(z.string())).describe("Each list of columns whose values must be unique together."),
      checks: z.array(z.string()).describe("The CHECK rules, as Postgres writes them."),
    }),
  ),
});

type SchemaTable = z.infer<typeof describeSchemaOutput>["tables"][number];

async function describeSchema(orgId: string): Promise<SchemaTable[]> {
  return withDb(async (db) => {
    const columns = await db.query<{ table_name: string; column_name: string; data_type: string; nullable: boolean }>(
      `SELECT table_name::text, column_name::text, data_type::text, is_nullable = 'YES' AS nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1)
        ORDER BY table_name, ordinal_position`,
      [TABLE_NAMES],
    );
    // pg_constraint holds every key and rule. unnest ... WITH ORDINALITY keeps the key's columns in order.
    const constraints = await db.query<{
      table_name: string;
      kind: "p" | "f" | "u" | "c";
      columns: string[];
      ref_table: string | null;
      ref_columns: string[];
      definition: string;
    }>(
      `SELECT con.conrelid::regclass::text AS table_name,
              con.contype::text AS kind,
              ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY AS k(num, pos)
                      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num ORDER BY k.pos) AS columns,
              CASE WHEN con.contype = 'f' THEN con.confrelid::regclass::text END AS ref_table,
              ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY AS k(num, pos)
                      JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num ORDER BY k.pos) AS ref_columns,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
        WHERE con.connamespace = 'public'::regnamespace
          AND con.conrelid::regclass::text = ANY($1)
          AND con.contype IN ('p', 'f', 'u', 'c')
        ORDER BY 1, con.conname`,
      [TABLE_NAMES],
    );
    const counts = await db.query<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM customers   WHERE org_id = $1) AS customers,
              (SELECT count(*)::int FROM categories  WHERE org_id = $1) AS categories,
              (SELECT count(*)::int FROM products    WHERE org_id = $1) AS products,
              (SELECT count(*)::int FROM orders      WHERE org_id = $1) AS orders,
              (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_items`,
      [orgId],
    );

    return Object.entries(TABLES).map(([name, description]) => {
      const mine = constraints.rows.filter((c) => c.table_name === name);
      return {
        name,
        description,
        rowsInYourCompany: counts.rows[0]?.[name] ?? 0,
        columns: columns.rows.filter((c) => c.table_name === name).map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
        primaryKey: mine.find((c) => c.kind === "p")?.columns ?? [],
        foreignKeys: mine
          .filter((c) => c.kind === "f")
          .map((c) => ({ columns: c.columns, referencesTable: c.ref_table ?? "", referencesColumns: c.ref_columns })),
        unique: mine.filter((c) => c.kind === "u").map((c) => c.columns),
        checks: mine.filter((c) => c.kind === "c").map((c) => c.definition),
      };
    });
  });
}

function schemaText(tables: SchemaTable[]): string {
  return tables
    .map((t) => {
      const fks = t.foreignKeys.map((fk) => `(${fk.columns.join(", ")}) -> ${fk.referencesTable}(${fk.referencesColumns.join(", ")})`);
      return [
        `${t.name} (${t.rowsInYourCompany} rows in your company): ${t.description}`,
        `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}`,
        `  primary key: (${t.primaryKey.join(", ")})`,
        fks.length ? `  foreign keys: ${fks.join("; ")}` : "",
        t.unique.length ? `  unique: ${t.unique.map((u) => `(${u.join(", ")})`).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

// ---------- answer_business_question ----------

const isoDate = z.iso.date("Use a date like 2026-03-31 (year-month-day).");

const answerInput = z.object({
  question: z
    .enum(QUESTION_NAMES, {
      error: `question must be one of: ${QUESTION_NAMES.join(", ")}. This tool only answers these named questions; it never runs SQL.`,
    })
    .describe(
      "Which question to answer:\n" + QUESTION_NAMES.map((name) => `- ${name}: ${BUSINESS_QUESTIONS[name].summary}`).join("\n"),
    ),
  from: isoDate.optional().describe("Only count orders on or after this date, like 2026-01-01. Leave it out to start from the first order."),
  to: isoDate.optional().describe("Only count orders on or before this date, like 2026-03-31. Leave it out to go up to the latest order."),
  limit: z
    .number()
    .int()
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50.")
    .default(12)
    .describe("The most rows to return, 1 to 50. Defaults to 12 (a year of months)."),
});

const answerOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  from: z.string().nullable(),
  to: z.string().nullable(),
  rows: z.array(row).describe("The answer, one object per row. Money is in PKR."),
});

function rowsText(rows: Record<string, unknown>[]): string {
  return rows.map((r) => "- " + Object.entries(r).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", ")).join("\n");
}

// ---------- compare_designs ----------

// Turns spreadsheet text like "160" into a number, and leaves crammed cells like "160, 1250"
// out: in the flat design those can't be added up at all.
const ADDABLE = "unit_price ~ '^[0-9]+(\\.[0-9]+)?$' AND quantity ~ '^[0-9]+$'";
const FLAT_LINE_REVENUE = `CASE WHEN ${ADDABLE} THEN unit_price::numeric * quantity::int END`;

type Rows = Record<string, string | number | null>[];

interface Comparison {
  summary: string;
  flatSql: string;
  normalizedSql: string; // $1 is the caller's company
  differences: (flat: Rows, normalized: Rows) => string[];
  explanation: string;
}

const byKey = (rows: Rows, key: string) => new Map(rows.map((r) => [String(r[key]), r]));

const COMPARISONS = {
  customer_count: {
    summary: "how many customers there are",
    flatSql: `SELECT count(DISTINCT customer_name)::int AS customer_names,
                     count(DISTINCT (customer_name, customer_email, customer_city))::int AS different_customer_records
                FROM staging.flat_sales`,
    normalizedSql: "SELECT count(*)::int AS customers FROM customers WHERE org_id = $1",
    differences: (flat, normalized) => {
      const records = Number(flat[0]?.different_customer_records);
      const customers = Number(normalized[0]?.customers);
      return records === customers
        ? []
        : [`The spreadsheet has ${records} different name, email and city combinations, but only ${customers} real customers.`];
    },
    explanation:
      "Update anomaly: the spreadsheet repeats each customer's details on every row, so when a detail changes on some rows and not others, one customer looks like several. The normalized design stores each customer once.",
  },
  customer_cities: {
    summary: "which city each customer is in",
    flatSql: `SELECT customer_name AS customer, string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities
                FROM staging.flat_sales GROUP BY customer_name ORDER BY customer_name`,
    normalizedSql: "SELECT name AS customer, city AS cities FROM customers WHERE org_id = $1 ORDER BY name",
    differences: (flat, normalized) => {
      const one = byKey(normalized, "customer");
      return flat
        .filter((r) => String(r.cities).includes(", "))
        .map((r) => `${r.customer}: the spreadsheet says ${r.cities}; the normalized design says ${one.get(String(r.customer))?.cities ?? "(not in your company)"}.`);
    },
    explanation:
      "Update anomaly: the city is copied onto every order, and one copy was never updated when the customer moved. In 3NF the city is stored once, on the customer, so it can't disagree with itself.",
  },
  customer_emails: {
    summary: "which email each customer uses",
    flatSql: `SELECT customer_name AS customer, string_agg(DISTINCT customer_email, ', ' ORDER BY customer_email) AS emails
                FROM staging.flat_sales GROUP BY customer_name ORDER BY customer_name`,
    normalizedSql: "SELECT name AS customer, email AS emails FROM customers WHERE org_id = $1 ORDER BY name",
    differences: (flat, normalized) => {
      const one = byKey(normalized, "customer");
      return flat
        .filter((r) => String(r.emails).includes(", "))
        .map((r) => `${r.customer}: the spreadsheet says ${r.emails}; the normalized design says ${one.get(String(r.customer))?.emails ?? "(not in your company)"}.`);
    },
    explanation:
      "Update anomaly: a typo on one row gives the customer a second email. The normalized design keeps one email per customer, and a UNIQUE rule stops two customers sharing one.",
  },
  total_revenue: {
    summary: "the total revenue for the year",
    flatSql: `SELECT round(sum(${FLAT_LINE_REVENUE}), 2)::float8 AS revenue,
                     count(*) FILTER (WHERE NOT (${ADDABLE}))::int AS rows_that_cannot_be_added_up
                FROM staging.flat_sales`,
    normalizedSql: "SELECT round(sum(quantity * unit_price), 2)::float8 AS revenue FROM order_items WHERE org_id = $1",
    differences: (flat, normalized) => {
      const gap = Number(normalized[0]?.revenue) - Number(flat[0]?.revenue);
      return gap === 0
        ? []
        : [`The spreadsheet total is ${gap.toFixed(2)} PKR short, because ${flat[0]?.rows_that_cannot_be_added_up} rows hold two prices in one cell and can't be added up.`];
    },
    explanation:
      "A first normal form problem: cells like \"160, 1250\" hold two values, so SQL can't treat them as numbers and those sales drop out of the total. In 1NF every cell holds one value.",
  },
  revenue_by_category: {
    summary: "revenue for each product category",
    flatSql: `SELECT product_category AS category, round(sum(${FLAT_LINE_REVENUE}), 2)::float8 AS revenue
                FROM staging.flat_sales GROUP BY product_category ORDER BY product_category`,
    normalizedSql: `SELECT c.name AS category, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
                      FROM order_items i
                      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
                      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
                     WHERE i.org_id = $1 GROUP BY c.name ORDER BY c.name`,
    differences: (flat, normalized) => {
      const proper = byKey(normalized, "category");
      return flat.flatMap((r) => {
        const match = proper.get(String(r.category));
        if (!match) return [`The spreadsheet has a category "${r.category}" that isn't a real category (revenue: ${r.revenue ?? "can't be added up"}).`];
        return match.revenue === r.revenue ? [] : [`${r.category}: ${r.revenue} PKR in the spreadsheet, ${match.revenue} PKR normalized.`];
      });
    },
    explanation:
      "A first normal form problem: crammed rows invent a category like \"Staples, Beverages\" and their sales are missing from both real categories. The normalized design gives each product one category, by foreign key.",
  },
} as const satisfies Record<string, Comparison>;

type ComparisonName = keyof typeof COMPARISONS;
const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

const compareInput = z.object({
  question: z
    .enum(COMPARISON_NAMES, { error: `question must be one of: ${COMPARISON_NAMES.join(", ")}.` })
    .describe("Which question to ask both designs:\n" + COMPARISON_NAMES.map((name) => `- ${name}: ${COMPARISONS[name].summary}`).join("\n")),
});

const compareOutput = z.object({
  question: z.enum(COMPARISON_NAMES),
  flat: z.array(row).describe("The answer from staging.flat_sales, the original spreadsheet."),
  normalized: z.array(row).describe("The answer from the normalized tables, for the caller's company."),
  differences: z.array(z.string()).describe("Where the two answers disagree. Empty when they agree."),
  explanation: z.string().describe("Which anomaly or normal form explains the difference."),
});

// ---------- registration ----------

type ToolError = { isError: true; content: { type: "text"; text: string }[] };
const toolError = (text: string): ToolError => ({ isError: true, content: [{ type: "text", text }] });

// A database failure becomes a clear, recoverable message for the model. The details go to
// the Worker's logs only: Postgres error text can reveal table and column internals.
async function safelyQuery<T>(tool: string, work: () => Promise<T>): Promise<T | ToolError> {
  try {
    return await work();
  } catch (error) {
    console.error(JSON.stringify({ event: "tool_failed", tool, message: error instanceof Error ? error.message : String(error) }));
    return toolError(`${tool} couldn't reach the sales database just now. Nothing was changed. Try again in a moment; if it keeps failing, tell the user the sales database is having trouble.`);
  }
}

const NO_SALES = "Your company has no sales data yet, so there is nothing to answer from. Ask your company's admin to load the sample data (npm run db:seed).";

export function registerSalesTools(server: McpServer): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its tables (customers, categories, products, orders, order_items), each table's columns, primary key, foreign keys, unique and check rules, and how many rows belong to the user's company. Use this when the user asks how the data is organised, what a table or key is, or how tables relate. To answer a question about the sales themselves, use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: describeSchemaOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      const { orgId } = identityFrom(ctx);
      return safelyQuery("describe_schema", async () => {
        const tables = await describeSchema(orgId);
        return { content: [{ type: "text" as const, text: schemaText(tables) }], structuredContent: { tables } };
      });
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed business questions about the user's company's sales, such as monthly revenue, top products or best customers, optionally for a date range. Use this whenever the user asks about sales, revenue, customers or products; pick the closest question and set from and to for a period like \"last quarter\". It never runs SQL: if no question fits, tell the user which questions it can answer. Money is in Pakistani rupees (PKR).",
      inputSchema: answerInput,
      outputSchema: answerOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }, ctx) => {
      const { orgId } = identityFrom(ctx);
      if (from && to && from > to) return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);
      return safelyQuery("answer_business_question", async () => {
        // Fixed SQL, picked by name. The four values are bound parameters, never pasted into the SQL.
        const { rows } = await withDb((db) => db.query<Record<string, string | number | null>>(BUSINESS_QUESTIONS[question].sql, [orgId, from ?? null, to ?? null, limit]));
        const period = from || to ? ` from ${from ?? "the first order"} to ${to ?? "the latest order"}` : "";
        const text = rows.length
          ? `${question}${period} (PKR):\n${rowsText(rows)}`
          : `No sales match ${question}${period} in your company. Try a wider date range, or check that sales data is loaded.`;
        return { content: [{ type: "text" as const, text }], structuredContent: { question, from: from ?? null, to: to ?? null, rows } };
      });
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized design",
      description:
        "Ask the same question of the old flat sales spreadsheet (staging.flat_sales) and of the user's company's normalized tables, and report where the answers disagree and which anomaly or normal form explains it. Use this when the user asks why the old spreadsheet was wrong, why normalization matters, or why a customer had two cities or emails. For ordinary sales questions, use answer_business_question.",
      inputSchema: compareInput,
      outputSchema: compareOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }, ctx) => {
      const { orgId } = identityFrom(ctx);
      const comparison: Comparison = COMPARISONS[question];
      return safelyQuery("compare_designs", async () => {
        const result = await withDb(async (db) => {
          const own = await db.query<{ customers: number }>("SELECT count(*)::int AS customers FROM customers WHERE org_id = $1", [orgId]);
          if (!own.rows[0]?.customers) return null;
          const flat = (await db.query<Record<string, string | number | null>>(comparison.flatSql)).rows;
          const normalized = (await db.query<Record<string, string | number | null>>(comparison.normalizedSql, [orgId])).rows;
          return { flat, normalized };
        });
        if (!result) return toolError(NO_SALES);
        const differences = comparison.differences(result.flat, result.normalized);
        const text = [
          `${question}: the spreadsheet versus your normalized tables.`,
          differences.length ? `Differences:\n${differences.map((d) => `- ${d}`).join("\n")}` : "The two designs agree on this question.",
          `Why: ${comparison.explanation}`,
        ].join("\n\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { question, flat: result.flat, normalized: result.normalized, differences, explanation: comparison.explanation },
        };
      });
    },
  );
}
