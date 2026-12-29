import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addTool } from "./add-tool";
import { listOrdersOutput, type Order } from "./results";
import { BUSINESS_QUESTIONS } from "./sales-queries";
import { forTenant, tenantObjectName, type TenantContext } from "./tenant";
import { isoDate, safelyQuery, toolError, wrongWayRound } from "./tool-helpers";
import { ORDERS_TABLE_URI } from "./widgets";

// Tools a company's staff use every day: page through orders, and total up sales.
// A model has limited room to read, so both return a small page or summary, never a whole table.

const PKR = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

// ---------- list_orders ----------

const nameFilter = z.string().trim().min(1, "Leave the filter out instead of sending empty text.").max(100);

const listOrdersInput = z.object({
  from: isoDate.optional().describe("Only orders on or after this date, like 2026-01-01."),
  to: isoDate.optional().describe("Only orders on or before this date, like 2026-03-31."),
  customer: nameFilter.optional().describe("Only orders from customers whose name contains this text. Capitals don't matter."),
  product: nameFilter.optional().describe("Only orders that include a product whose name contains this text. Capitals don't matter."),
  limit: z
    .number()
    .int()
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50. Use the cursor to get more.")
    .default(20)
    .describe("Orders per page, 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(2000)
    .optional()
    .describe("To get the next page, send the nextCursor of the page before, unchanged, with the same filters. Leave it out for the first page."),
});

type Filters = Pick<z.infer<typeof listOrdersInput>, "from" | "to" | "customer" | "product">;

// A cursor is a bookmark: the last order shown, plus the person, company and filters it belongs
// to. The next page starts after that order, so an order added meanwhile can't push rows onto a
// second page, as it would with "skip 20 rows". Someone else's cursor is refused, even inside one
// company (book lesson 18.12). But it is not a secret and proves nothing about the caller: the
// company always comes from the token, so an edited cursor only moves inside the caller's own orders.
const cursorSchema = z.object({
  owner: z.string(),
  date: z.iso.date(),
  orderId: z.string().min(1).max(200),
  filters: z.array(z.string().nullable()).length(4),
});

const filterList = (f: Filters) => [f.from ?? null, f.to ?? null, f.customer ?? null, f.product ?? null];

function encodeCursor(tenant: TenantContext, last: Order, filters: Filters): string {
  const json = JSON.stringify({ owner: tenantObjectName(tenant), date: last.date, orderId: last.orderId, filters: filterList(filters) });
  return Buffer.from(json, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): z.infer<typeof cursorSchema> | null {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    return null; // not one of ours
  }
}

// $1 company, $2 from, $3 to, $4 customer text, $5 product text, $6 and $7 the cursor's date
// and order, $8 how many. It picks the page first, then reads lines for those orders only.
// LEFT JOIN keeps an order that has no lines: dropping it would make the page look like the last one.
// strpos looks for plain text, so a % or _ typed by the user has no special meaning.
export const LIST_ORDERS_SQL = `
  WITH page AS (
    SELECT o.org_id, o.order_id, o.order_date, cu.name AS customer
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
       AND ($4::text IS NULL OR strpos(lower(cu.name), lower($4::text)) > 0)
       AND ($5::text IS NULL OR EXISTS (
             SELECT 1 FROM order_items i
               JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
              WHERE i.org_id = o.org_id AND i.order_id = o.order_id
                AND strpos(lower(p.name), lower($5::text)) > 0))
       AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $8)
  SELECT page.order_id AS "orderId", page.order_date::text AS date, page.customer,
         coalesce(array_agg(i.quantity || ' x ' || p.name ORDER BY p.name) FILTER (WHERE i.order_id IS NOT NULL), '{}') AS items,
         round(coalesce(sum(i.quantity * i.unit_price), 0), 2)::float8 AS total
    FROM page
    LEFT JOIN order_items i ON i.org_id = page.org_id AND i.order_id = page.order_id
    LEFT JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
   GROUP BY page.order_id, page.order_date, page.customer
   ORDER BY page.order_date DESC, page.order_id DESC`;

// Apps cut off a long result (Claude at about 150,000 characters), and a table made from half a
// result breaks. Each order goes out twice, as text for the model and as data for the table, so
// this keeps a page well below that.
const MAX_PAGE_CHARACTERS = 50_000;

/** The orders that fit on one page, always at least one. The rest aren't lost: they come on the next page. */
export function fitPage(orders: Order[]): Order[] {
  let size = 0;
  const tooFar = orders.findIndex((order, i) => (size += JSON.stringify(order).length) > MAX_PAGE_CHARACTERS && i > 0);
  return tooFar === -1 ? orders : orders.slice(0, tooFar);
}

// ---------- get_sales_summary ----------

// Each grouping reuses a query answer_business_question already runs, so the two tools can't
// disagree. "label" is the column that names the group.
const GROUPINGS = {
  month: { question: "monthly_revenue", label: "month" },
  product: { question: "top_products", label: "product" },
  customer: { question: "best_customers", label: "customer" },
} as const;

const summaryInput = z.object({
  group_by: z
    .enum(["month", "product", "customer"], { error: "group_by must be month, product or customer." })
    .describe("month lists months oldest first; product and customer list the highest revenue first."),
  from: isoDate.optional().describe("Only count orders on or after this date, like 2026-01-01."),
  to: isoDate.optional().describe("Only count orders on or before this date, like 2026-03-31."),
  limit: z
    .number()
    .int()
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50.")
    .default(20)
    .describe("The most groups to return, 1 to 50. Defaults to 20. The totals always cover every order in the period."),
});

const summaryOutput = z.object({
  groupBy: z.enum(["month", "product", "customer"]),
  from: z.string().nullable(),
  to: z.string().nullable(),
  totals: z
    .object({ orders: z.number(), revenue: z.number(), averageOrderValue: z.number() })
    .describe("Every order in the period, including groups not shown. Money is in PKR."),
  groups: z.array(
    z.object({
      name: z.string().describe("The month (like 2026-03), product or customer."),
      revenue: z.number().describe("In PKR."),
      percentOfRevenue: z.number().describe("This group's share of the period's revenue."),
      orders: z.number().optional().describe("Number of orders, for months and customers."),
      units: z.number().optional().describe("Units sold, for products."),
    }),
  ),
  moreGroups: z.boolean().describe("True when there are more groups than limit allowed."),
});

type Summary = z.infer<typeof summaryOutput>;

// ---------- registration ----------

export function registerOrderTools(server: McpServer): void {
  addTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "List the user's company's orders, newest first, one page at a time, with each order's date, customer, items and total. Filter by date range, customer name or product name. Use this when the user wants to see, find or check individual orders. For totals, use get_sales_summary instead of adding up pages. If nextCursor isn't null there are more orders: show this page first, and fetch the next one only if the user wants it. Many apps also show the result as a table on the screen; there, don't repeat every order in your answer. Money is in Pakistani rupees (PKR).",
      inputSchema: listOrdersInput,
      outputSchema: listOrdersOutput,
      widget: ORDERS_TABLE_URI,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, ...filters }, tenant) => {
      if (filters.from && filters.to && filters.from > filters.to) return wrongWayRound(filters.from, filters.to);

      const after = cursor === undefined ? null : decodeCursor(cursor);
      if (cursor !== undefined && !after) {
        return toolError("That cursor isn't valid. Send nextCursor exactly as the last page gave it, or leave cursor out to start from the first page.");
      }
      if (after && after.owner !== tenantObjectName(tenant)) {
        return toolError("That cursor was made for another person or company. Leave cursor out to start from the first page.");
      }
      if (after && JSON.stringify(after.filters) !== JSON.stringify(filterList(filters))) {
        return toolError("That cursor belongs to a list with different filters. Send the same from, to, customer and product as the page before, or leave cursor out to start a new list.");
      }

      return safelyQuery("list_orders", tenant, async () => {
        // One more than the page: if it comes back, there is a next page.
        const values = [...filterList(filters), after?.date ?? null, after?.orderId ?? null, limit + 1];
        const { rows } = await forTenant(tenant, (db, orgId) => db.query<Order>(LIST_ORDERS_SQL, [orgId, ...values]));
        const orders = fitPage(rows.slice(0, limit));
        const last = orders.at(-1);
        const nextCursor = rows.length > orders.length && last ? encodeCursor(tenant, last, filters) : null;

        const lines = orders.map((o) => `- ${o.orderId}, ${o.date}, ${o.customer}: ${o.items.join(", ")}. Total ${PKR.format(o.total)}`);
        const text = orders.length
          ? `${orders.length} order(s), newest first (PKR):\n${lines.join("\n")}\n${nextCursor ? `There are more orders. For the next page, send the same filters with cursor: ${nextCursor}` : "That is the last page."}`
          : cursor
            ? "There are no more orders."
            : "No orders match in your company. Try a wider date range or a shorter part of the name.";
        return { content: [{ type: "text" as const, text }], structuredContent: { orders, nextCursor } };
      });
    },
  );

  addTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Total the user's company's sales by month, product or customer, optionally for a date range: revenue, share of revenue, and orders or units for each group, plus totals for the whole period. Use this for questions like \"how were sales by month?\", \"what sells best?\" or \"who are our biggest customers?\". For individual orders, use list_orders. For cities, categories, quiet customers, slow products or price changes, use answer_business_question. Money is in Pakistani rupees (PKR).",
      inputSchema: summaryInput,
      outputSchema: summaryOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ group_by, from, to, limit }, tenant) => {
      if (from && to && from > to) return wrongWayRound(from, to);

      return safelyQuery("get_sales_summary", tenant, async () => {
        const { question, label } = GROUPINGS[group_by];
        const { all, grouped } = await forTenant(tenant, async (db, orgId) => ({
          all: (await db.query<{ orders: number; revenue: number; average_order_value: number }>(BUSINESS_QUESTIONS.average_order_value.sql, [orgId, from ?? null, to ?? null, 1])).rows[0],
          grouped: (await db.query<Record<string, string | number>>(BUSINESS_QUESTIONS[question].sql, [orgId, from ?? null, to ?? null, limit + 1])).rows,
        }));

        const totals = { orders: all?.orders ?? 0, revenue: all?.revenue ?? 0, averageOrderValue: all?.average_order_value ?? 0 };
        const groups: Summary["groups"] = grouped.slice(0, limit).map((r) => ({
          name: String(r[label]),
          revenue: Number(r.revenue),
          percentOfRevenue: totals.revenue ? Math.round((1000 * Number(r.revenue)) / totals.revenue) / 10 : 0,
          ...(r.orders === undefined ? {} : { orders: Number(r.orders) }),
          ...(r.units === undefined ? {} : { units: Number(r.units) }),
        }));
        const moreGroups = grouped.length > limit;
        const summary: Summary = { groupBy: group_by, from: from ?? null, to: to ?? null, totals, groups, moreGroups };

        const when = from || to ? ` from ${from ?? "the first order"} to ${to ?? "the latest order"}` : "";
        const lines = groups.map((g) => {
          const count = g.orders === undefined ? `${g.units} units` : `${g.orders} orders`;
          return `- ${g.name}: ${PKR.format(g.revenue)} (${g.percentOfRevenue}%), ${count}`;
        });
        const text = groups.length
          ? [
              `Sales by ${group_by}${when} (PKR): ${totals.orders} orders, revenue ${PKR.format(totals.revenue)}, average order ${PKR.format(totals.averageOrderValue)}.`,
              ...lines,
              ...(moreGroups ? [`Only the first ${limit} are shown. Raise limit (up to 50) or narrow the dates to see others.`] : []),
            ].join("\n")
          : `No sales${when} in your company. Try a wider date range, or check that sales data is loaded.`;
        return { content: [{ type: "text" as const, text }], structuredContent: summary };
      });
    },
  );
}
