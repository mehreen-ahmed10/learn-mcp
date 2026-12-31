import { describe, expect, it } from "vitest";
import { fitPage } from "../src/order-tools";
import { ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI } from "../src/widgets";
import { callMcp, postMcp } from "./mcp-client";

type Listed = { result: { resources: { uri: string; mimeType?: string }[] } };
type Read = { result: { contents: { uri: string; mimeType: string; text: string }[] } };

const WIDGETS = [ORDERS_TABLE_URI, SALES_CHART_URI, ORDER_FORM_URI];

describe("the widgets", () => {
  it("lists exactly these ui:// pages", async () => {
    const { result } = (await callMcp(1, "resources/list", {})) as Listed;
    expect(result.resources.map((r) => r.uri).filter((uri) => uri.startsWith("ui://")).sort()).toEqual([...WIDGETS].sort());
  });

  it.each(WIDGETS)("serves %s as one page that needs nothing from outside", async (uri) => {
    const { result } = (await callMcp(2, "resources/read", { uri })) as Read;
    const [page] = result.contents;
    expect(page!.uri).toBe(uri);
    // The exact type tells the app to show the page instead of its code.
    expect(page!.mimeType).toBe("text/html;profile=mcp-app");
    expect(page!.text).toContain('<div id="root">');
    expect(page!.text).not.toMatch(/<script\b[^>]*\ssrc=|<link\b[^>]*\shref=/i);
    // Only the standard API: nothing that ChatGPT alone understands.
    expect(page!.text).not.toContain("window.openai");
  });

  it("links each tool to its own widget, and no other tool to any", async () => {
    type Tools = { result: { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] } };
    const { result } = (await callMcp(3, "tools/list", {})) as Tools;
    const linked = Object.fromEntries(result.tools.flatMap((t) => (t._meta?.ui?.resourceUri ? [[t.name, t._meta.ui.resourceUri]] : [])));
    expect(linked).toEqual({ list_orders: ORDERS_TABLE_URI, get_sales_summary: SALES_CHART_URI, open_order_form: ORDER_FORM_URI });
  });

  it("asks for a sign-in before it serves a page", async () => {
    const response = await postMcp({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: ORDERS_TABLE_URI } });
    expect(response.status).toBe(401);
  });
});

describe("fitPage", () => {
  const order = (n: number, letters: number) => ({ orderId: `SO-${n}`, date: "2026-01-01", customer: "x".repeat(letters), items: [], total: 1 });

  it("keeps a normal page whole", () => {
    const page = Array.from({ length: 50 }, (_, n) => order(n, 100));
    expect(fitPage(page)).toEqual(page);
  });

  it("moves what doesn't fit to the next page, in order, and always keeps at least one", () => {
    const page = [order(1, 30_000), order(2, 15_000), order(3, 10_000), order(4, 1)];
    expect(fitPage(page).map((o) => o.orderId)).toEqual(["SO-1", "SO-2"]);
    expect(fitPage([order(1, 90_000), order(2, 1)]).map((o) => o.orderId)).toEqual(["SO-1"]);
    expect(fitPage([])).toEqual([]);
  });
});
