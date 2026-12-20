import { describe, expect, it } from "vitest";
import { callMcp, callTool, noteIdFrom } from "./mcp-client";

type ResourceList = { result: { resources: { uri: string; title?: string; description?: string; mimeType?: string }[] } };
type ResourceRead = { result?: { contents: { uri: string; mimeType?: string; text: string }[] }; error?: { code: number; message: string; data?: unknown } };
type TemplateList = { result: { resourceTemplates: { uriTemplate: string }[] } };

describe("notes as resources", () => {
  it("offers the note://{id} template", async () => {
    const reply = (await callMcp(1, "resources/templates/list", {})) as TemplateList;
    expect(reply.result.resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("lists a new note and reads its text, then drops it once deleted", async () => {
    const created = await callTool("create_note", {
      title: "Meeting with Sara at Lahore Traders",
      body: "Agreed a trial order of 20 cartons.",
      kind: "meeting",
      account: "Lahore Traders",
    });
    const id = noteIdFrom(created.content[0]?.text ?? "");
    const uri = `note://${id}`;

    const list = (await callMcp(2, "resources/list", {})) as ResourceList;
    const listed = list.result.resources.find((r) => r.uri === uri);
    expect(listed).toMatchObject({ title: "Meeting with Sara at Lahore Traders", mimeType: "text/markdown" });
    expect(listed?.description).toContain("Lahore Traders");

    const read = (await callMcp(3, "resources/read", { uri })) as ResourceRead;
    const text = read.result?.contents[0]?.text ?? "";
    expect(text).toContain("# Meeting with Sara at Lahore Traders");
    expect(text).toContain("Agreed a trial order of 20 cartons.");
    expect(text).toContain("Account: Lahore Traders");

    await callTool("delete_note", { id });
    const after = (await callMcp(4, "resources/list", {})) as ResourceList;
    expect(after.result.resources.some((r) => r.uri === uri)).toBe(false);
  });

  it("answers a missing or made-up note with a not-found error", async () => {
    const missing = (await callMcp(5, "resources/read", { uri: "note://note_8234012345678_1a2b3c4d" })) as ResourceRead;
    // The 2026-07-28 spec answers a missing resource with -32602 and the URI in error.data
    // (older servers used -32002), so a client can tell "not found" from other bad input.
    expect(missing.error?.code).toBe(-32602);
    expect(missing.error?.message).toContain("list_notes");
    expect(missing.error?.data).toEqual({ uri: "note://note_8234012345678_1a2b3c4d" });

    const madeUp = (await callMcp(6, "resources/read", { uri: "note://../../secrets" })) as ResourceRead;
    expect(madeUp.result).toBeUndefined();
    expect(madeUp.error).toBeDefined();
  });
});
