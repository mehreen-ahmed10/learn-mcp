import { describe, expect, it } from "vitest";
import { safely } from "../src/tools";
import { callMcp, callTool, noteIdFrom } from "./mcp-client";

describe("the notes tools", () => {
  it("creates, lists, reads and deletes a note", async () => {
    const created = await callTool("create_note", {
      title: "Call with Ali at Karachi Foods",
      body: "Wants a price list on Friday.",
      kind: "call",
      account: "Karachi Foods",
    });
    const id = noteIdFrom(created.content[0]?.text ?? "");
    expect(created.structuredContent).toMatchObject({ id, kind: "call", account: "Karachi Foods" });

    const list = await callTool("list_notes", {});
    expect(list.content[0]?.text).toContain(id);
    const listed = list.structuredContent as { notes: { id: string; body?: string }[] };
    const summary = listed.notes.find((n) => n.id === id);
    expect(summary).toBeDefined();
    expect(summary?.body).toBeUndefined(); // list_notes leaves out the full text

    const note = await callTool("get_note", { id });
    expect(note.content[0]?.text).toContain("Wants a price list on Friday.");
    expect(note.content[0]?.text).toContain("Account: Karachi Foods");
    expect(note.structuredContent).toMatchObject({ id, body: "Wants a price list on Friday." });

    const deleted = await callTool("delete_note", { id });
    expect(deleted.isError).toBeFalsy();
    expect(deleted.structuredContent).toEqual({ deletedId: id });

    const gone = await callTool("get_note", { id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toContain("list_notes");
  });

  it("lists the newest note first and pages with a cursor", async () => {
    const first = noteIdFrom((await callTool("create_note", { title: "Older", body: "a" })).content[0]?.text ?? "");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = noteIdFrom((await callTool("create_note", { title: "Newer", body: "b" })).content[0]?.text ?? "");

    const page = (await callTool("list_notes", { limit: 1 })).content[0]?.text ?? "";
    expect(page).toContain(second);
    expect(page).not.toContain(first);
    expect(page).toContain("cursor");
  });

  it("labels each tool with the right annotations and an output schema", async () => {
    type Tool = { name: string; outputSchema?: unknown; annotations?: Record<string, boolean> };
    const reply = (await callMcp(1, "tools/list", {})) as { result: { tools: Tool[] } };
    const byName = new Map(reply.result.tools.map((t) => [t.name, t]));

    expect(byName.get("list_notes")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("get_note")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("create_note")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.get("delete_note")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const tool of byName.values()) expect(tool.outputSchema).toBeDefined();
  });

  it("refuses a delete of a note that does not exist", async () => {
    const result = await callTool("delete_note", { id: "note_8000000000000_deadbeef" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("nothing was deleted");
  });

  it("rejects input that breaks the schema with a message that says what to do", async () => {
    const badId = await callTool("get_note", { id: "42" });
    expect(badId.isError).toBe(true);
    expect(badId.content[0]?.text).toContain("Call list_notes");

    const badKind = await callTool("create_note", { title: "x", body: "y", kind: "gossip" });
    expect(badKind.isError).toBe(true);
    expect(badKind.content[0]?.text).toContain("Use general if none of them fits");

    const emptyTitle = await callTool("create_note", { title: "   ", body: "y" });
    expect(emptyTitle.isError).toBe(true);
    expect(emptyTitle.content[0]?.text).toContain("The title is empty");

    const longTitle = await callTool("create_note", { title: "x".repeat(121), body: "y" });
    expect(longTitle.content[0]?.text).toContain("Shorten it");

    const bigLimit = await callTool("list_notes", { limit: 500 });
    expect(bigLimit.isError).toBe(true);
    expect(bigLimit.content[0]?.text).toContain("nextCursor");
  });

  it("says a stale cursor may be out of date instead of claiming there are no notes", async () => {
    await callTool("create_note", { title: "Keep me", body: "z" });
    const result = await callTool("list_notes", { cursor: "not-a-real-cursor" });
    expect(result.content[0]?.text).not.toContain("There are no notes yet");
  });

  it("turns a notes-store failure into a recoverable error instead of throwing", async () => {
    const result = await safely("get_note", () => Promise.reject(new Error("KV is down")));
    expect(result).toMatchObject({ isError: true });
    const text = JSON.stringify(result);
    expect(text).toContain("Try again in a moment");
    expect(text).not.toContain("KV is down"); // internal details stay in the logs
  });
});
