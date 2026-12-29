import { z } from "zod";

// The shape of the results that a widget shows. The tools check their results against these, and
// the widgets (widgets/src/) import the same types, so a column can't be renamed on one side only.
// Keep this file free of server code: the widgets' build reads it too.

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
