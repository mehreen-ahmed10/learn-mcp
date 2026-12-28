import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { signUpAndConnect } from "./auth-helpers";
import { callTool } from "./mcp-client";

// Sales isolation between companies is tested in sales-tools.test.ts.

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
