import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Order, OrdersPage } from "../../src/results";

// Made-up results for the preview, one for each state a widget can be in.

type Result = Parameters<AppBridge["sendToolResult"]>[0];

export interface Sample {
  /** What the model sent to the tool. */
  input: Record<string, unknown>;
  /** What the tool answered. Left out: the answer is still on its way. */
  result?: Result;
  /** Plays the server when the widget calls a tool. */
  onCall?: (input: Record<string, unknown>) => Result;
}

const failed = (text: string): Result => ({ isError: true, content: [{ type: "text", text }] });
const trouble = failed("The sales database is having trouble. Try again in a few seconds.");

const order = (n: number, customer: string, date: string, items: string[], total: number): Order => ({ orderId: `SO-${n}`, customer, date, items, total });
const ordersPage = (orders: Order[], nextCursor: string | null): Result => {
  const page: OrdersPage = { orders, nextCursor };
  return { content: [{ type: "text", text: `${orders.length} order(s)` }], structuredContent: page };
};

const first = ordersPage(
  [
    order(10152, "Karachi Corner Store", "2026-12-28", ["10 x Cooking Oil 1L", "4 x Basmati Rice 5kg"], 12_340),
    order(10151, "Al-Madina Traders", "2026-12-27", ["2 x Tea 500g", "6 x Sugar 1kg", "1 x Flour 10kg", "12 x Milk Pack 1L", "3 x Lentils 1kg"], 9_875.5),
    // A nasty name. It must show up as plain text, and no message box may open.
    order(10150, "<img src=x onerror=alert(1)>", "2026-12-26", ["1 x Salt 800g"], 60),
    order(10149, "The Very Long Named Wholesale and Retail Grocery Company of Hyderabad", "2026-12-24", ["10000 x Basmati Rice 5kg"], 18_500_000),
  ],
  "page-2",
);
const second = ordersPage([order(10148, "Lahore Mart", "2026-12-23", ["5 x Sugar 1kg"], 750)], null);

export const SAMPLES: Record<string, Record<string, Sample>> = {
  "orders-table": {
    full: { input: { limit: 4 }, result: first, onCall: () => second },
    "next page fails": { input: { limit: 4 }, result: first, onCall: () => trouble },
    empty: { input: { customer: "nobody" }, result: ordersPage([], null) },
    error: { input: {}, result: trouble },
    loading: { input: {} },
  },
};
