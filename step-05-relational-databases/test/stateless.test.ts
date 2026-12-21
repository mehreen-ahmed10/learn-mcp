import { describe, expect, it } from "vitest";
import { callTool, noteIdFrom } from "./mcp-client";

describe("the server keeps no state between requests", () => {
  it("saves 20 concurrent create_note calls, each as its own note in KV", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Call ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const created = await Promise.all(
      titles.map((title, i) => callTool("create_note", { title, body: `Notes from call ${i + 1}.` }, i + 1)),
    );
    const ids = created.map((result) => noteIdFrom(result.content[0]?.text ?? ""));
    expect(new Set(ids).size).toBe(20);

    // Each note reads back from KV with its own title: nothing came from the Worker's memory.
    for (const [i, id] of ids.entries()) {
      const note = await callTool("get_note", { id });
      expect(note.isError).toBeFalsy();
      expect(note.content[0]?.text).toContain(`Call ${i + 1} (general`);
    }
  });
});
