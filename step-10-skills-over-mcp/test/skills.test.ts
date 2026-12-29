import { describe, expect, it } from "vitest";
import { callMcp } from "./mcp-client";
import reviewMd from "../skills/monthly-sales-review/SKILL.md?raw";
import formatMd from "../skills/monthly-sales-review/references/summary-format.md?raw";

// The shared skill is text, so a renamed tool or input would break it without any error.
// These tests compare the text with the tools the server really has.

type Property = { enum?: string[]; maximum?: number };
type Tools = { result: { tools: { name: string; annotations?: { readOnlyHint?: boolean }; inputSchema: { properties?: Record<string, Property> } }[] } };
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
    expect(values("question")).toEqual(["best_customers"]);
    expect(properties.answer_business_question!.question!.enum).toEqual(expect.arrayContaining(values("question")));
    const limits = [...body.matchAll(/`limit: (\d+)`/g)].map((match) => Number(match[1]));
    expect(limits).toEqual([10, 50]);
    for (const tool of ["get_sales_summary", "answer_business_question"]) expect(Math.max(...limits)).toBeLessThanOrEqual(properties[tool]!.limit!.maximum!);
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
