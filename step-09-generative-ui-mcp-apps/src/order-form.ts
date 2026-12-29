import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addTool } from "./add-tool";
import { today } from "./create-order";
import { orderFormOutput, type OrderFormData } from "./results";
import { forTenant } from "./tenant";
import { isoDate, safelyQuery } from "./tool-helpers";
import { ORDER_FORM_URI } from "./widgets";

// Opens the order form. It only reads: it gives the form the names and prices to choose from.
// The order is saved when the user presses Save. Then the form itself calls create_order, which
// checks everything again, so nothing here has to be trusted.

/** The most customers, and the most products, that the form offers. Any other name can still be typed. */
const MAX_CHOICES = 100;

const orderFormInput = z.object({
  customer: z.string().trim().min(1).max(200).optional().describe("The customer, if the user named one."),
  items: z
    .array(
      z.strictObject({
        product: z.string().trim().min(1).max(200).describe("The product's name, as the user said it."),
        quantity: z.number().int().min(1).max(10_000).optional().describe("How many units. Leave it out if the user didn't say."),
      }),
    )
    .max(50, "An order can have at most 50 items.")
    .optional()
    .describe("What the user already said they want to order."),
  order_date: isoDate.optional().describe("The day the order was placed, like 2026-03-31. Leave it out for today."),
});

// The email comes along only when two customers share a name, because the form needs it there to
// tell them apart. Nobody else's email leaves the database for this.
const CUSTOMERS_SQL = `
  SELECT name, CASE WHEN count(*) OVER (PARTITION BY lower(name)) > 1 THEN email END AS email
    FROM customers WHERE org_id = $1 ORDER BY name, customers.email LIMIT $2`;
const PRODUCTS_SQL = "SELECT name, list_price::float8 AS price FROM products WHERE org_id = $1 ORDER BY name LIMIT $2";

export function registerOrderForm(server: McpServer): void {
  addTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Open an order form on the screen, where the user fills in a new order and saves it themselves. Use this when the user wants to add an order but the customer, a product or a quantity is missing or unclear, such as \"I need to add an order\" or \"new order for Indus Traders\", or when they ask for a form or want to check the order before it is saved. Pass on whatever they already said, and the form starts with it. This saves nothing: the user presses Save in the form, so don't call create_order for the same order. If they have already given the customer, every product and every quantity, use create_order. To look at orders that exist, use list_orders.",
      inputSchema: orderFormInput,
      outputSchema: orderFormOutput,
      widget: ORDER_FORM_URI,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ customer, items, order_date }, tenant) =>
      safelyQuery("open_order_form", tenant, async () => {
        // One more than the form offers: if it comes back, there are more.
        const { customers, products } = await forTenant(tenant, async (db, orgId) => ({
          customers: (await db.query<OrderFormData["customers"][number]>(CUSTOMERS_SQL, [orgId, MAX_CHOICES + 1])).rows,
          products: (await db.query<OrderFormData["products"][number]>(PRODUCTS_SQL, [orgId, MAX_CHOICES + 1])).rows,
        }));
        const form: OrderFormData = {
          customers: customers.slice(0, MAX_CHOICES),
          products: products.slice(0, MAX_CHOICES),
          moreChoices: customers.length > MAX_CHOICES || products.length > MAX_CHOICES,
          today: today(),
          draft: {
            customer: customer ?? "",
            items: (items ?? []).map(({ product, quantity }) => ({ product, quantity: quantity ?? null })),
            date: order_date ?? today(),
          },
        };
        const text =
          "The order form is ready. Nothing is saved yet: the user fills it in and presses Save. If this app can't show forms, ask the user for the customer, the products and the quantities, and then use create_order.";
        return { content: [{ type: "text" as const, text }], structuredContent: form };
      }),
  );
}
