import { describe, expect, it } from "vitest";
import { callMcp } from "./mcp-client";

type PromptList = { result: { prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] } };
type PromptGet = {
  result?: { messages: { role: string; content: { type: string; text: string } }[] };
  error?: { code: number; message: string };
};

describe("the summarize_notes prompt", () => {
  it("is listed with one optional tag argument", async () => {
    const reply = (await callMcp(1, "prompts/list", {})) as PromptList;
    const prompt = reply.result.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag" })]);
    expect(prompt?.arguments?.[0]?.required).toBeFalsy();
  });

  it("asks for all notes when no tag is given, and points the model at the tools", async () => {
    const reply = (await callMcp(2, "prompts/get", { name: "summarize_notes" })) as PromptGet;
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(reply.result?.messages[0]?.role).toBe("user");
    expect(text).toContain("Summarise all of my notes");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://");
  });

  it("narrows to one kind or account when a tag is given", async () => {
    const reply = (await callMcp(3, "prompts/get", { name: "summarize_notes", arguments: { tag: "Karachi Foods" } })) as PromptGet;
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(text).toContain('only my notes for the account "Karachi Foods"');
    expect(text).not.toContain("kind");

    const byKind = (await callMcp(5, "prompts/get", { name: "summarize_notes", arguments: { tag: "Follow_Up" } })) as PromptGet;
    expect(byKind.result?.messages[0]?.content.text).toContain('only my follow_up notes (the notes whose kind is "follow_up")');
  });

  it("refuses a tag that is too long", async () => {
    const reply = (await callMcp(4, "prompts/get", { name: "summarize_notes", arguments: { tag: "x".repeat(101) } })) as PromptGet;
    expect(reply.result).toBeUndefined();
    expect(reply.error).toBeDefined();
  });
});
