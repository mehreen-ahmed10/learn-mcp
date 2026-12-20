import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { signUpAndConnect } from "./auth-helpers";
import { callTool, noteIdFrom } from "./mcp-client";

describe("each user sees only their own notes", () => {
  it("stores notes under org:<orgId>:user:<userId>:note:<noteId>", async () => {
    const ayesha = await signUpAndConnect("Ayesha");
    const created = await callTool("create_note", { title: "Ayesha's note", body: "Private." }, 1, ayesha.token);
    const id = noteIdFrom(created.content[0]!.text);
    const keys = await env.NOTES.list({ prefix: `org:${ayesha.orgId}:user:${ayesha.userId}:note:` });
    expect(keys.keys.map((key) => key.name)).toContain(`org:${ayesha.orgId}:user:${ayesha.userId}:note:${id}`);
  });

  it("doesn't let one user read, list or delete another user's note", async () => {
    const ayesha = await signUpAndConnect("Ayesha");
    const bilal = await signUpAndConnect("Bilal");
    const created = await callTool("create_note", { title: "Ayesha's secret", body: "Only for Ayesha." }, 1, ayesha.token);
    const id = noteIdFrom(created.content[0]!.text);

    // Bilal knows the exact ID, and still gets "not found".
    const read = await callTool("get_note", { id }, 2, bilal.token);
    expect(read.isError).toBe(true);
    expect(read.content[0]!.text).not.toContain("Only for Ayesha");

    const list = await callTool("list_notes", {}, 3, bilal.token);
    expect(JSON.stringify(list)).not.toContain(id);

    const deleted = await callTool("delete_note", { id }, 4, bilal.token);
    expect(deleted.isError).toBe(true);

    // Ayesha still has it.
    const stillThere = await callTool("get_note", { id }, 5, ayesha.token);
    expect(stillThere.isError).toBeFalsy();
    expect(stillThere.structuredContent).toMatchObject({ id, title: "Ayesha's secret" });
  });
});

describe("list_company_members is for admins only", () => {
  it("shows an admin their own company's members, and no one else's", async () => {
    const sara = await signUpAndConnect("Sara");
    await signUpAndConnect("Someone Else"); // another company, which must not appear
    const result = await callTool("list_company_members", {}, 1, sara.token);
    expect(result.isError).toBeFalsy();
    const members = (result.structuredContent as { members: { name: string; role: string }[] }).members;
    expect(members).toEqual([expect.objectContaining({ name: "Sara", role: "admin" })]);
  });

  it("gives a member a clear 403-style error", async () => {
    const usman = await signUpAndConnect("Usman");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(usman.userId).run();
    const result = await callTool("list_company_members", {}, 1, usman.token);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^Forbidden \(403\): only company admins/);
    expect(result.structuredContent).toBeUndefined();
  });
});
