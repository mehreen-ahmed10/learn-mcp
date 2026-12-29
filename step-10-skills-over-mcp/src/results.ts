import { z } from "zod";

// The shape of the results that a widget shows. The tools check their results against these, and
// the widgets (widgets/src/) import the same types, so a column can't be renamed on one side only.
// Keep this file free of server code: the widgets' build reads it too.

// ---------- list_orders ----------

export const listOrdersOutput = z.object({
  orders: z.array(
    z.object({
      orderId: z.string(),
      date: z.string().describe("The order date, like 2026-03-31."),
      customer: z.string(),
      items: z.array(z.string()).describe('Every line of the order, like "10 x Cooking Oil 1L".'),
      total: z.number().describe("The whole order's total in PKR, at the prices on the day of the sale."),
    }),
  ),
  nextCursor: z.string().nullable().describe("Send this as cursor to get the next page. Null on the last page."),
});

export type OrdersPage = z.infer<typeof listOrdersOutput>;
export type Order = OrdersPage["orders"][number];

// ---------- get_sales_summary ----------

export const salesSummaryOutput = z.object({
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

export type SalesSummary = z.infer<typeof salesSummaryOutput>;

// ---------- open_order_form ----------

export const orderFormOutput = z.object({
  customers: z.array(z.object({ name: z.string(), email: z.string().nullable().describe("Only when two customers share the name.") })),
  products: z.array(z.object({ name: z.string(), price: z.number().describe("Today's catalog price in PKR.") })),
  moreChoices: z.boolean().describe("True when the company has more customers or products than the form offers."),
  today: z.string().describe("Today's date where the company is."),
  draft: z
    .object({
      customer: z.string(),
      items: z.array(z.object({ product: z.string(), quantity: z.number().nullable() })),
      date: z.string(),
    })
    .describe("What the form starts with."),
});

export type OrderFormData = z.infer<typeof orderFormOutput>;

// ---------- create_order ----------

export const createOrderOutput = z.object({
  orderId: z.string().describe("The new order's number."),
  date: z.string(),
  customer: z.string(),
  customerEmail: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: z.number(), lineTotal: z.number() })),
  total: z.number().describe("In PKR."),
});

export type SavedOrder = z.infer<typeof createOrderOutput>;
