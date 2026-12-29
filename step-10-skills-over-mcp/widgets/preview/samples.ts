import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Order, OrderFormData, OrdersPage, SalesSummary, SavedOrder } from "../../src/results";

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

const summary = (groupBy: SalesSummary["groupBy"], rows: [name: string, revenue: number, count: number][], moreGroups = false): Result => {
  const revenue = rows.reduce((sum, row) => sum + row[1], 0);
  const groups = rows.map(([name, amount, count]) => ({ name, revenue: amount, percentOfRevenue: Math.round((1000 * amount) / revenue) / 10, ...(groupBy === "product" ? { units: count } : { orders: count }) }));
  const structuredContent: SalesSummary = { groupBy, from: groupBy === "month" ? null : "2026-10-01", to: null, totals: { orders: 152, revenue, averageOrderValue: Math.round(revenue / 152) }, groups, moreGroups };
  return { content: [{ type: "text", text: "Sales" }], structuredContent };
};
const months = summary("month", [["2026-07", 412_300, 21], ["2026-08", 388_150.5, 19], ["2026-09", 455_900, 24], ["2026-10", 610_420, 29], ["2026-11", 571_080, 27], ["2026-12", 732_110, 32]]);
const products = summary("product", [["Cooking Oil 1L", 942_000, 1_519], ["Basmati Rice 5kg", 610_500, 330], ["<img src=x onerror=alert(1)>", 220_100, 410], ["The Extra Long Named Family Size Premium Black Tea Pack 950g", 90_000, 75], ["Salt 800g", 1_200, 20]], true);

const catalog = [["Basmati Rice 5kg", 1_850], ["Cooking Oil 1L", 620], ["Ghee 1kg", 1_210.5], ["Tea 500g", 890]] as const;
const orderForm = (draft: Partial<OrderFormData["draft"]> = {}): Result => {
  const form: OrderFormData = {
    customers: [{ name: "Al-Madina Traders", email: null }, { name: "Indus Traders", email: "karachi@indus.example" }, { name: "Indus Traders", email: "multan@indus.example" }, { name: "Karachi Corner Store", email: null }],
    products: catalog.map(([name, price]) => ({ name, price })),
    moreChoices: false,
    today: "2026-12-29",
    draft: { customer: "", items: [], date: "2026-12-29", ...draft },
  };
  return { content: [{ type: "text", text: "The order form is ready." }], structuredContent: form };
};
const filledIn = orderForm({ customer: "Karachi Corner Store", items: [{ product: "Cooking Oil 1L", quantity: 10 }, { product: "ghee 1kg", quantity: 2 }] });
const saved = (sent: Record<string, unknown>): Result => {
  const { customer, order_date, items } = sent as { customer: string; order_date: string; items: { product: string; quantity: number }[] };
  const lines = items.map(({ product, quantity }) => {
    const unitPrice = catalog.find(([name]) => name.toLowerCase() === product.toLowerCase())?.[1] ?? 100;
    return { product, quantity, unitPrice, lineTotal: quantity * unitPrice };
  });
  const order: SavedOrder = { orderId: "SO-10153", date: order_date, customer, customerEmail: "shop@example.com", items: lines, total: lines.reduce((sum, line) => sum + line.lineTotal, 0) };
  return { content: [{ type: "text", text: "Created order SO-10153" }], structuredContent: order };
};

export const SAMPLES: Record<string, Record<string, Sample>> = {
  "orders-table": {
    full: { input: { limit: 4 }, result: first, onCall: () => second },
    "next page fails": { input: { limit: 4 }, result: first, onCall: () => trouble },
    empty: { input: { customer: "nobody" }, result: ordersPage([], null) },
    error: { input: {}, result: trouble },
    loading: { input: {} },
  },
  "sales-chart": {
    months: { input: { group_by: "month" }, result: months },
    products: { input: { group_by: "product" }, result: products },
    empty: { input: { group_by: "month" }, result: summary("month", []) },
    error: { input: {}, result: trouble },
  },
  "order-form": {
    "filled in": { input: {}, result: filledIn, onCall: saved },
    "empty form": { input: {}, result: orderForm(), onCall: saved },
    "server says no": { input: {}, result: filledIn, onCall: () => failed('The order was not saved.\nNo customer called "Karachi Corner Store". Names in your company include: Indus Traders.') },
    "answer gets lost": { input: {}, result: filledIn, onCall: () => { throw new Error("The connection dropped"); } },
  },
};
