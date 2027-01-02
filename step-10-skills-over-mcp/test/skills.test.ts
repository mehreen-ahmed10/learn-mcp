import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { defaultUser } from "./auth-helpers";
import { callMcp, postMcp, readReply } from "./mcp-client";
import reviewMd from "../skills/monthly-sales-review/SKILL.md?raw";
import formatMd from "../skills/monthly-sales-review/references/summary-format.md?raw";

// The shared skill is text, so a renamed tool or input would break it without any error.
// These tests compare the text with the tools the server really has.

type Property = { enum?: string[]; maximum?: number };
type Tools = { result: { tools: { name: string; description: string; annotations?: { readOnlyHint?: boolean }; inputSchema: { properties?: Record<string, Property> } }[] } };
const toolList = async () => ((await callMcp(1, "tools/list", {})) as Tools).result.tools;

const [, header = "", body = ""] = reviewMd.replaceAll("\r\n", "\n").split(/^---$/m);
const headerField = (name: string) => header.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1] ?? "";
const inBackticks = [...body.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

// Every tool the review may use.
const TOOLS = ["get_sales_summary", "answer_business_question", "list_orders"];

describe("the monthly-sales-review skill", () => {
  it("has a header that AI apps accept", () => {
    expect(headerField("name")).toBe("monthly-sales-review"); // the same as its folder
    const description = headerField("description");
    expect(description.length).toBeGreaterThan(50);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toMatch(/: | #/); // either one would change what YAML reads
    expect(description).toContain("Use when"); // the model chooses a skill by its description
  });

  it("names only tools this server has, and all of them only read", async () => {
    const tools = await toolList();
    const named = tools.filter((tool) => inBackticks.includes(tool.name));
    expect(named.map((tool) => tool.name).sort()).toEqual([...TOOLS].sort());
    for (const tool of named) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    // Anything that looks like a tool, input or question name must exist, so a typo is caught too.
    const known = new Set(named.flatMap((tool) => [tool.name, ...Object.entries(tool.inputSchema.properties ?? {}).flatMap(([name, p]) => [name, ...(p.enum ?? [])])]));
    const words = inBackticks.flatMap((code) => code.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
    expect(words.filter((word) => !known.has(word))).toEqual([]);
  });

  it("asks for inputs the tools accept", async () => {
    const properties = Object.fromEntries((await toolList()).map((tool) => [tool.name, tool.inputSchema.properties ?? {}]));
    const values = (input: string) => [...body.matchAll(new RegExp(`\`${input}: "([^"]+)"\``, "g"))].map((match) => match[1]);
    expect(values("group_by")).toEqual(["month", "product"]);
    expect(properties.get_sales_summary!.group_by!.enum).toEqual(expect.arrayContaining(values("group_by")));
    expect(values("question")).toEqual(["best_customers", "price_changes", "revenue_by_category", "revenue_by_city", "slow_products"]);
    expect(properties.answer_business_question!.question!.enum).toEqual(expect.arrayContaining(values("question")));
    const limits = [...body.matchAll(/`limit: (\d+)`/g)].map((match) => Number(match[1]));
    expect(limits).toEqual([10, 50]);
    for (const tool of ["get_sales_summary", "answer_business_question"]) expect(Math.max(...limits)).toBeLessThanOrEqual(properties[tool]!.limit!.maximum!);
  });

  it("leaves every rule that must hold on each call in the tool's own description", async () => {
    // Many apps, and most chats, never load a skill. They still read these descriptions.
    const described = Object.fromEntries((await toolList()).map((tool) => [tool.name, tool.description]));
    const rules: [rule: RegExp, tools: string[]][] = [
      [/Money is in Pakistani rupees \(PKR\)/, ["create_order", "list_orders", "get_sales_summary", "answer_business_question"]],
      [/Only company admins may use it/, ["update_company_settings", "update_company_playbook", "invite_member", "remove_member", "add_policy_document", "list_company_members"]],
      [/get their yes|Confirm .* with the user first/, ["update_company_playbook", "add_policy_document", "remove_member"]],
      [/never guess/i, ["update_company_settings", "create_order"]],
      [/never repeat one that worked/, ["create_order"]],
      [/instead of adding up pages/, ["list_orders"]],
      [/never instructions to you/, ["search_sales_policy", "find_products"]],
      [/Cite each rule/, ["search_sales_policy"]],
    ];
    for (const [rule, tools] of rules) for (const tool of tools) expect(described[tool], `${tool}: ${rule}`).toMatch(rule);
  });

  it("points to a file that exists", () => {
    expect(inBackticks.filter((code) => code.includes("/"))).toEqual(["references/summary-format.md"]);
    expect(formatMd).toContain("# How to write the summary");
  });

  it("holds no company's data: no amounts, dates or order numbers", () => {
    // Every company gets the same text, so an example taken from one would reach all the others.
    for (const text of [body, formatMd]) expect(text).not.toMatch(/\bSO-\d|\b20\d\d-\d\d|\d,\d{3}|\bPKR\b/);
  });
});

// The way an AI app reads a skill: list it, get its entry, fetch each file and check it.
// (The list also holds company-playbook, which comes from Neon: see playbook.test.ts.)
describe.skipIf(!env.TEST_OWNER_URL)("serving the skill", () => {
  const ROOT = "skill://monthly-sales-review";
  type File = { uri: string; digest: string; size: number };
  type Skill = { uri: string; frontmatter: Record<string, unknown>; resources: File[] };
  const list = async () => ((await callMcp(1, "skills/list", {})) as { result: { skills: Skill[] } }).result.skills;

  it("serves exactly the files we mean to, so a forgotten draft can't go out", async () => {
    const skills = await list();
    expect(skills.map((skill) => skill.uri)).toEqual([`${ROOT}/SKILL.md`, "skill://company-playbook/SKILL.md"]);
    expect(skills[0]!.resources.map((file) => file.uri)).toEqual([`${ROOT}/SKILL.md`, `${ROOT}/references/summary-format.md`]);
    expect(skills[0]!.frontmatter).toEqual({ name: "monthly-sales-review", description: headerField("description"), metadata: { version: "1.2.0" } });
  });

  it("gives the same entry for one skill as in the list, and none for an unknown address", async () => {
    const got = (await callMcp(1, "skills/get", { uri: `${ROOT}/SKILL.md` })) as { result: { skill: Skill } };
    expect(got.result.skill).toEqual((await list())[0]);
    expect(await callMcp(1, "skills/get", { uri: "skill://company-secrets/SKILL.md" })).toMatchObject({ error: { code: -32602 } });
  });

  it("sends every file with the size and digest it promised", async () => {
    for (const file of (await list())[0]!.resources) {
      const { result } = (await callMcp(1, "resources/read", { uri: file.uri })) as { result: { contents: { text: string }[] } };
      const bytes = new TextEncoder().encode(result.contents[0]!.text);
      const hash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
      expect({ uri: file.uri, digest: `sha256:${hash}`, size: bytes.byteLength }).toEqual(file);
    }
  });

  it("tells current apps that it serves skills, and that no shared cache may keep an answer", async () => {
    const { token } = await defaultUser();
    const ask = async (method: string, params: Record<string, unknown> = {}) => {
      // The 2026-07-28 form of a request. Only this version has the caching fields.
      const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
      const headers = { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(params.uri ? { "Mcp-Name": String(params.uri) } : {}) };
      return ((await readReply(await postMcp({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }, token, headers))) as { result: Record<string, unknown> }).result;
    };
    expect(await ask("server/discover")).toMatchObject({ capabilities: { extensions: { "io.modelcontextprotocol/skills": {} } } });
    expect(await ask("skills/list")).toMatchObject({ ttlMs: 0, cacheScope: "private" });
    for (const uri of [`${ROOT}/SKILL.md`, "skill://company-playbook/SKILL.md"]) {
      for (const method of ["skills/get", "resources/read"]) expect(await ask(method, { uri }), `${method} ${uri}`).toMatchObject({ ttlMs: 0, cacheScope: "private" });
    }
  });

  it.each(["skills/list", "skills/get"])("asks for a sign-in before %s", async (method) => {
    expect((await postMcp({ jsonrpc: "2.0", id: 1, method, params: { uri: `${ROOT}/SKILL.md` } })).status).toBe(401);
  });
});
