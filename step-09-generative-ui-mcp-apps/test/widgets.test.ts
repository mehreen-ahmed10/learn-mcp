import { describe, expect, it } from "vitest";
import { ORDERS_TABLE_URI } from "../src/widgets";
import { callMcp, postMcp } from "./mcp-client";

type Listed = { result: { resources: { uri: string; mimeType?: string }[] } };
type Read = { result: { contents: { uri: string; mimeType: string; text: string }[] } };

const WIDGETS = [ORDERS_TABLE_URI];

describe("the widgets", () => {
  it("lists exactly these ui:// pages", async () => {
    const { result } = (await callMcp(1, "resources/list", {})) as Listed;
    expect(result.resources.map((r) => r.uri).sort()).toEqual([...WIDGETS].sort());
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

  it("asks for a sign-in before it serves a page", async () => {
    const response = await postMcp({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: ORDERS_TABLE_URI } });
    expect(response.status).toBe(401);
  });
});
