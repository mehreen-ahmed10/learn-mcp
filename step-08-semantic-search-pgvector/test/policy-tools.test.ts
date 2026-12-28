import { env, withEnv } from "cloudflare:workers";
import pg from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import retailerDiscounts from "../policies/retailer/discounts.md?raw";
import { LIMITS } from "../src/policy-tools";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callMcp, callTool, callToolHere } from "./mcp-client";
import { asOwner } from "./owner-db";

// add_policy_document, through /mcp: what an admin saves is what the search answers from.

const RETURNS = "# Returns\n\n1. Unopened goods may be returned within 14 days.\n2. Broken goods are refunded in full.\n";

const add = (who: Connection, document_id: string, text: string) => callTool("add_policy_document", { document_id, text }, 1, who.token);
const ask = async (who: Connection, question: string) => (await callTool("search_sales_policy", { question }, 1, who.token)).structuredContent as { abstained: boolean; passages: { documentId: string; line: number; content: string }[] };
/** Every rule a company has, as "document:line content". */
const rulesOf = (who: Connection) =>
  asOwner(async (db) => (await db.query<{ rule: string }>("SELECT document_id || ':' || line || ' ' || content AS rule FROM policy_passages WHERE org_id = $1 ORDER BY document_id, line", [who.orgId])).rows.map((r) => r.rule));

describe.skipIf(!env.TEST_OWNER_URL)("add_policy_document", () => {
  let admin: Connection;
  let member: Connection;
  let rival: Connection;
  beforeAll(async () => {
    [admin, member, rival] = await Promise.all([signUpAndConnect("Admin Asma"), signUpAndConnect("Member Moiz"), signUpAndConnect("Rival Raza")]);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(member.userId, member.orgId).run();
  });
  afterEach(() => vi.restoreAllMocks());

  it("saves one passage for each rule, and the search finds it at once", async () => {
    expect((await ask(admin, "Are broken goods refunded?")).abstained).toBe(true);
    const saved = await add(admin, "returns", RETURNS);
    expect(saved.structuredContent).toEqual({ documentId: "returns", title: "Returns", rules: 2, replaced: false });
    expect((await ask(admin, "Are broken goods refunded?")).passages[0]).toMatchObject({ documentId: "returns", line: 4, content: "Broken goods are refunded in full." });
  });

  it("replaces the whole older version, and leaves other documents and other companies alone", async () => {
    await add(admin, "returns", RETURNS);
    await add(admin, "discounts", "# Discounts\n1. Up to 15% off.");
    await add(rival, "returns", RETURNS);
    const again = await add(admin, "returns", "# Returns\n1. Nothing may be returned.");
    expect(again.structuredContent).toMatchObject({ rules: 1, replaced: true });
    expect(await rulesOf(admin)).toEqual(["discounts:2 Up to 15% off.", "returns:2 Nothing may be returned."]);
    expect(await rulesOf(rival)).toEqual(["returns:3 Unopened goods may be returned within 14 days.", "returns:4 Broken goods are refunded in full."]);
  });

  it("refuses a member with a clear error, before anything is embedded or saved", async () => {
    const reply = await add(member, "returns", RETURNS);
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(/^Forbidden \(403\): only company admins can add policy documents.*Nothing was saved/);
    expect(await rulesOf(member)).toEqual([]);
  });

  it.each([
    ["too many characters", `# Big\n1. ${"word ".repeat(LIMITS.characters / 5)}`, /too large: 20,\d+ characters, and the most is 20,000/],
    ["too many rules", `# Big\n${Array.from({ length: LIMITS.rules + 1 }, (_, i) => `${i + 1}. Rule.`).join("\n")}`, /has 101 rules, and the most is 100/],
    ["one rule that is too long", `# Big\n1. Short.\n2. ${"a".repeat(LIMITS.charactersPerRule + 1)}`, /rule on line 3 has 1001 characters, and the most is 1000/],
    ["no title", "1. A rule.", /needs a title/],
    ["text that isn't a rule", "# Big\n\nDear all,", /Line 3 is not a rule/],
  ])("refuses a document with %s, says how to fix it, and saves nothing", async (_what, text, message) => {
    const reply = await add(admin, "big", text);
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(message);
    expect(reply.content[0]!.text).toContain("Nothing was saved.");
    expect((await rulesOf(admin)).filter((rule) => rule.startsWith("big:"))).toEqual([]);
  });

  it("accepts a document of exactly the most rules", async () => {
    const text = `# Full\n${Array.from({ length: LIMITS.rules }, (_, i) => `${i + 1}. Rule ${i + 1}.`).join("\n")}`;
    expect((await add(rival, "full", text)).structuredContent).toMatchObject({ rules: LIMITS.rules });
  });

  it.each(["Credit Terms", "../returns", "returns-", ""])("refuses %j as a document's name", async (name) => {
    expect((await add(admin, name, RETURNS)).isError).toBe(true);
  });

  it("takes no company as input", async () => {
    const before = await rulesOf(rival);
    expect((await callTool("add_policy_document", { document_id: "returns", text: retailerDiscounts, org_id: rival.orgId }, 1, admin.token)).isError).toBe(true);
    expect(await rulesOf(rival)).toEqual(before);
  });

  it("keeps the old version when the model doesn't answer", async () => {
    await add(admin, "returns", RETURNS);
    const before = await rulesOf(admin);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, EMBEDDER: "workers-ai", AI: { run: async () => { throw new Error("busy"); } } };
    const reply = (await withEnv(broken, () => callToolHere("add_policy_document", { document_id: "returns", text: "# New\n1. New rule." }, admin.token))) as Awaited<ReturnType<typeof callToolHere>>;
    expect(reply.content[0]!.text).toMatch(/not saved.*old version/);
    expect(log.mock.calls.flat().join()).toContain("EMBEDDING_FAILED");
    expect(await rulesOf(admin)).toEqual(before);
  });

  it("keeps the old version when saving fails halfway, because it is one transaction", async () => {
    await add(admin, "returns", RETURNS);
    const before = await rulesOf(admin);
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The old version is deleted and the new title saved by the time the rules fail.
    const send = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      if (String(args[0]).includes("INSERT INTO policy_passages")) return Promise.reject(new Error("the connection dropped"));
      return send.call(this, ...args);
    } as never);
    const reply = await callToolHere("add_policy_document", { document_id: "returns", text: "# New\n1. New rule." }, admin.token);
    vi.restoreAllMocks();
    expect(reply.isError).toBe(true);
    expect(await rulesOf(admin)).toEqual(before);
  });

  it("is marked as a write that can replace things, so an app asks first", async () => {
    const { result } = (await callMcp(1, "tools/list", {}, admin.token)) as { result: { tools: { name: string; annotations: object }[] } };
    expect(result.tools.find((t) => t.name === "add_policy_document")!.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
  });
});
