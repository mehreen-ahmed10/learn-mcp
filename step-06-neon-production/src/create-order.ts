import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { identityFrom } from "./auth/identity";
import { CommitUnknownError, inTransaction, type Db } from "./db";
import { isoDate, toolError } from "./tool-helpers";

// The server's one tool that writes. The model says who is buying what and how many. The
// company comes from the token, the price from the catalog, and the order number from the
// database, so the model can't get any of those wrong.

// Stockroom's customers sell in Pakistan, so "today" is their date, not UTC's.
const TIME_ZONE = "Asia/Karachi";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());

// strictObject refuses any field that isn't listed. If the model sends a unit_price or an
// org_id, it is told so, instead of believing it was used.
const createOrderInput = z.strictObject({
  customer: z
    .string()
    .trim()
    .min(1, "Say which customer the order is for.")
    .max(200)
    .describe("The customer's full name, or their email if two customers share a name. Capitals don't matter."),
  items: z
    .array(
      z.strictObject({
        product: z.string().trim().min(1, "Each item needs a product name.").max(200).describe('The product\'s full name, like "Cooking Oil 1L". Capitals don\'t matter.'),
        quantity: z
          .number()
          .int("quantity must be a whole number.")
          .min(1, "quantity must be at least 1.")
          .max(10_000, "quantity can be at most 10,000. Check the number with the user.")
          .describe("How many units, a whole number from 1 to 10,000."),
      }),
    )
    .min(1, "An order needs at least one item.")
    .max(50, "An order can have at most 50 items. Split it into two orders.")
    .describe("What was ordered, each product once. Prices are filled in from the catalog, so don't send any."),
  order_date: isoDate.optional().describe("The day the order was placed, like 2026-03-31. Leave it out for today. It can't be in the future."),
});

const createOrderOutput = z.object({
  orderId: z.string().describe("The new order's number."),
  date: z.string(),
  customer: z.string(),
  customerEmail: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: z.number(), lineTotal: z.number() })),
  total: z.number().describe("In PKR."),
});

type NewOrder = z.infer<typeof createOrderInput>;
type SavedOrder = z.infer<typeof createOrderOutput>;

/** Something the user can put right. Its message is written for the model, and thrown so the transaction is undone. */
class OrderProblem extends Error {}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const words = (name: string) => name.toLowerCase().split(/\s+/).filter((word) => word.length > 2);

// Up to ten names from the caller's own company, the ones sharing a word with what was typed
// first. A name that exists only in another company gets exactly the same reply as one that
// exists nowhere, so the reply gives nothing away.
const suggestSql = (table: "customers" | "products") => `
  SELECT name FROM ${table} WHERE org_id = $1
   ORDER BY EXISTS (SELECT 1 FROM unnest($2::text[]) AS w(word) WHERE strpos(lower(name), w.word) > 0) DESC, name
   LIMIT 10`;

async function notFound(db: Db, orgId: string, table: "customers" | "products", typed: string): Promise<string> {
  const { rows } = await db.query<{ name: string }>(suggestSql(table), [orgId, words(typed)]);
  const known = rows.length ? `Names in your company include: ${rows.map((r) => r.name).join(", ")}.` : `Your company has no ${table} yet.`;
  return `No ${table === "customers" ? "customer" : "product"} called "${typed}". ${known}`;
}

async function findCustomer(db: Db, orgId: string, typed: string): Promise<{ id: number; name: string; email: string } | string> {
  const { rows } = await db.query<{ id: number; name: string; email: string }>(
    "SELECT customer_id AS id, name, email FROM customers WHERE org_id = $1 AND (lower(name) = lower($2) OR lower(email) = lower($2)) ORDER BY email LIMIT 10",
    [orgId, typed],
  );
  if (rows.length > 1) return `${rows.length} customers match "${typed}". Ask the user which one, then send the email: ${rows.map((r) => r.email).join(", ")}.`;
  return rows[0] ?? notFound(db, orgId, "customers", typed);
}

async function saveOrder(db: Db, orgId: string, order: NewOrder, date: string): Promise<SavedOrder> {
  // Look everything up first and report every problem at once, so the model can fix them in one go.
  const problems: string[] = [];
  const customer = await findCustomer(db, orgId, order.customer);
  if (typeof customer === "string") problems.push(customer);

  const catalog = await db.query<{ id: number; name: string }>(
    "SELECT product_id AS id, name FROM products WHERE org_id = $1 AND lower(name) = ANY(SELECT lower(n) FROM unnest($2::text[]) AS n)",
    [orgId, order.items.map((item) => item.product)],
  );
  const lines: { productId: number; quantity: number }[] = [];
  for (const { product, quantity } of order.items) {
    const matches = catalog.rows.filter((p) => same(p.name, product));
    // Two products may differ only in capitals. Then only the exact spelling will do.
    const match = matches.find((p) => p.name === product) ?? (matches.length === 1 ? matches[0] : undefined);
    if (match) lines.push({ productId: match.id, quantity });
    else if (matches.length) problems.push(`Several products are called "${product}". Use the exact spelling: ${matches.map((p) => p.name).join(", ")}.`);
    else problems.push(await notFound(db, orgId, "products", product));
  }
  if (typeof customer === "string" || problems.length) throw new OrderProblem(problems.join("\n"));

  // One order at a time per company from here to COMMIT. Without this lock, two orders created
  // at the same moment would both read the same highest number. Other companies don't wait.
  // It is a transaction lock, the only kind that works through Hyperdrive's pool.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('order-number:' || $1, 0))", [orgId]);
  const next = await db.query<{ order_id: string }>(
    "SELECT 'SO-' || (coalesce(max(substring(order_id FROM '^SO-([0-9]{1,15})$')::bigint), 10000) + 1) AS order_id FROM orders WHERE org_id = $1",
    [orgId],
  );
  const orderId = next.rows[0]!.order_id;

  await db.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)", [orgId, orderId, customer.id, date]);

  // unit_price is a copy of today's list price, on purpose (migration 0004): when the catalog
  // price changes later, this order must keep the price it was sold at.
  const saved = await db.query<{ product: string; quantity: number; unitPrice: number; lineTotal: number }>(
    `WITH added AS (
       INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT p.org_id, $2, p.product_id, line.quantity, p.list_price
         FROM unnest($3::int[], $4::int[]) AS line(product_id, quantity)
         JOIN products p ON p.org_id = $1 AND p.product_id = line.product_id
       RETURNING org_id, product_id, quantity, unit_price)
     SELECT p.name AS product, a.quantity, a.unit_price::float8 AS "unitPrice", (a.quantity * a.unit_price)::float8 AS "lineTotal"
       FROM added a JOIN products p ON p.org_id = a.org_id AND p.product_id = a.product_id
      ORDER BY p.name`,
    [orgId, orderId, lines.map((l) => l.productId), lines.map((l) => l.quantity)],
  );
  // A product deleted a moment ago would silently drop its line. Better to undo everything.
  if (saved.rows.length !== lines.length) throw new OrderProblem("A product in this order was just removed from the catalog. Check the products with the user, then try again.");

  const total = Math.round(100 * saved.rows.reduce((sum, item) => sum + item.lineTotal, 0)) / 100;
  return { orderId, date, customer: customer.name, customerEmail: customer.email, items: saved.rows, total };
}

export function registerCreateOrder(server: McpServer): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for one of the user's company's existing customers. Use this only when the user asks to add, place or record an order, and you know the customer, each product and each quantity; if any is missing or unclear, ask first. The order number and today's catalog prices are filled in for you. Every call that succeeds creates another order, so never repeat one that worked. If it returns an error, nothing was saved unless the error says otherwise: fix what it names and try again. It can't change or delete orders, or add customers or products. Money is in Pakistani rupees (PKR).",
      inputSchema: createOrderInput,
      outputSchema: createOrderOutput,
      // It writes (not read-only), only ever adds (not destructive), adds again if repeated
      // (not idempotent), and touches nothing outside this database (closed world).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (order, ctx) => {
      const { orgId } = identityFrom(ctx);

      const names = order.items.map((item) => item.product.toLowerCase());
      const repeated = order.items.find((item, i) => names.indexOf(item.product.toLowerCase()) !== i);
      if (repeated) return toolError(`The order was not saved. "${repeated.product}" is listed more than once. List each product once, with the full quantity.`);

      const date = order.order_date ?? today();
      if (date > today()) return toolError(`The order was not saved. order_date (${date}) is in the future; today is ${today()}. Check the date with the user.`);
      if (date < "2000-01-01") return toolError(`The order was not saved. order_date (${date}) is too long ago to be right. Check the year with the user.`);

      try {
        const saved = await inTransaction((db) => saveOrder(db, orgId, order, date));
        const lines = saved.items.map((i) => `- ${i.quantity} x ${i.product} at ${i.unitPrice} = ${i.lineTotal}`);
        const text = `Created order ${saved.orderId} for ${saved.customer} (${saved.customerEmail}), dated ${saved.date} (PKR):\n${lines.join("\n")}\nTotal ${saved.total}`;
        return { content: [{ type: "text" as const, text }], structuredContent: saved };
      } catch (error) {
        if (error instanceof OrderProblem) return toolError(`The order was not saved.\n${error.message}`);
        // As in safelyQuery, the details go to the logs only.
        console.error(JSON.stringify({ event: "tool_failed", tool: "create_order", message: error instanceof Error ? error.message : String(error) }));
        if (error instanceof CommitUnknownError) {
          return toolError("The connection dropped while saving, so the order may or may not exist. Don't try again yet: use list_orders to look for it, and create it only if it isn't there.");
        }
        return toolError("The order was not saved, because the sales database had a problem. Try again in a moment; if it keeps failing, tell the user the sales database is having trouble.");
      }
    },
  );
}
