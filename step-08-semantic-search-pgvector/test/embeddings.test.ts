import { env, withEnv } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import distributorCredit from "../policies/distributor/credit-terms.md?raw";
import distributorDiscounts from "../policies/distributor/discounts.md?raw";
import distributorReturns from "../policies/distributor/returns.md?raw";
import retailerCredit from "../policies/retailer/credit-terms.md?raw";
import retailerDiscounts from "../policies/retailer/discounts.md?raw";
import retailerReturns from "../policies/retailer/returns.md?raw";
import { embed, embedder } from "../src/embed";
import { chooseEmbedder, testEmbedder, toVector, workersAiEmbedder } from "../src/embeddings";
import { PolicyFormatError, replaceDocument, splitPolicy } from "../src/policy-documents";
import { asCompany } from "./company-db";

const vector = (length = 1024, value = 0.5) => new Array<number>(length).fill(value);

/** How close two texts are: 1 is the same direction, 0 is nothing in common. What 1 - (a <=> b) is in SQL. */
async function similarity(a: string, b: string): Promise<number> {
  const [x, y] = (await testEmbedder.embed([a, b])) as [number[], number[]];
  const dot = (p: number[], q: number[]) => p.reduce((sum, n, i) => sum + n * q[i]!, 0);
  return dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));
}

describe("the real model's answer is checked before anyone uses it", () => {
  const answering = (answer: unknown) => workersAiEmbedder(async () => answer).embed(["one", "two"]);

  it("passes on embeddings of 1,024 numbers, in order", async () => {
    expect(await answering({ data: [vector(1024, 1), vector(1024, 2)] })).toEqual([vector(1024, 1), vector(1024, 2)]);
  });

  it.each([
    ["too few numbers", { data: [vector(), vector(768)] }, /768 numbers, not 1024/],
    ["too many numbers", { data: [vector(), vector(1536)] }, /1536 numbers, not 1024/],
    ["one embedding missing", { data: [vector()] }, /1 embeddings for 2 texts/],
    ["only zeros", { data: [vector(), vector(1024, 0)] }, /only zeros/],
    ["no embeddings", { error: "busy" }, /isn't a list of embeddings/],
    ["words for numbers", { data: [["a"], ["b"]] }, /isn't a list of embeddings/],
  ])("stops at %s", async (_what, answer, message) => {
    await expect(answering(answer)).rejects.toThrow(message);
  });

  it("sends a long list in parts, and keeps the order", async () => {
    const sizes: number[] = [];
    const model = workersAiEmbedder(async (_model, { text }) => (sizes.push(text.length), { data: text.map((t) => vector(1024, Number(t))) }));
    const made = await model.embed(Array.from({ length: 120 }, (_, i) => String(i + 1)));
    expect(sizes).toEqual([50, 50, 20]);
    expect(made.map((v) => v[0])).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  });
});

describe("the embedder is chosen by EMBEDDER", () => {
  it("is the test one here, so no test calls Workers AI", async () => {
    expect(env.EMBEDDER).toBe("test");
    expect(embedder().model).toBe(testEmbedder.model);
    expect((await embed(["hello"]))[0]).toHaveLength(1024);
  });

  it("is the AI binding when it says workers-ai", async () => {
    const calls: unknown[] = [];
    const AI = { run: async (...call: unknown[]) => (calls.push(call), { data: [vector()] }) };
    await withEnv({ ...env, EMBEDDER: "workers-ai", AI }, () => embed(["hello"]));
    expect(calls).toEqual([["@cf/baai/bge-m3", { text: ["hello"] }]]);
  });

  it.each([undefined, "", "tset"])("is an error for %j, never a guess", (name) => {
    expect(() => chooseEmbedder(name, () => testEmbedder)).toThrow(/EMBEDDER/);
  });
});

describe("the test embedder", () => {
  it("gives the same text the same numbers", async () => {
    expect(await testEmbedder.embed(["Can I get a refund?"])).toEqual(await testEmbedder.embed(["Can I get a refund?"]));
  });

  it("knows a few words that mean the same, and puts other subjects far apart", async () => {
    expect(await similarity("Is a rebate allowed?", "Discounts allowed")).toBeGreaterThan(0.9);
    expect(await similarity("What is the capital of France?", "A salesperson may give a discount of up to 15% without asking anyone.")).toBe(0);
  });

  it("gives even an empty text a direction", async () => {
    expect((await testEmbedder.embed(["", "to the"])).every((v) => v.some((n) => n !== 0))).toBe(true);
  });
});

describe("splitting a policy into rules", () => {
  it("makes one passage for each rule, with its line in the document", () => {
    expect(splitPolicy("returns", "# Returns\r\n\r\n1. First rule,\r\n   on two lines.\r\n\r\n2) Second rule.\r\n")).toEqual({
      documentId: "returns",
      title: "Returns",
      passages: [{ line: 3, content: "First rule, on two lines." }, { line: 6, content: "Second rule." }],
    });
  });

  it.each([
    ["no title", "1. A rule.", /title/],
    ["no rules", "# Returns", /no rules/],
    ["text that isn't a rule", "# Returns\n\nPlease read this.\n\n1. A rule.", /Line 3/],
    ["a second title", "# Returns\n1. A rule.\n\n# More", /Line 4/],
  ])("refuses a document with %s, and says why", (_what, text, message) => {
    expect(() => splitPolicy("returns", text)).toThrow(PolicyFormatError);
    expect(() => splitPolicy("returns", text)).toThrow(message);
  });

  it("reads all six sample policies, five rules each, and the retailer's discount limit is lower", () => {
    const all = [distributorDiscounts, distributorReturns, distributorCredit, retailerDiscounts, retailerReturns, retailerCredit].map((text) => splitPolicy("p", text));
    expect(all.map((d) => d.passages.length)).toEqual([5, 5, 5, 5, 5, 5]);
    expect(all.map((d) => d.title)).toEqual(["Discounts", "Returns", "Credit terms", "Discounts", "Returns", "Credit terms"]);
    const limit = (text: string) => Number(/up to (\d+)%/.exec(splitPolicy("p", text).passages[0]!.content)![1]);
    expect([limit(distributorDiscounts), limit(retailerDiscounts)]).toEqual([15, 10]);
  });
});

describe.skipIf(!env.TEST_OWNER_URL)("saving a document", () => {
  it("replaces the old version, and leaves other documents and companies alone", async () => {
    const save = async (db: Parameters<typeof replaceDocument>[0], orgId: string, id: string, text: string) => {
      const document = splitPolicy(id, text);
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      await replaceDocument(db, orgId, document, await testEmbedder.embed(document.passages.map((p) => p.content)), testEmbedder.model);
    };
    const [mine, theirs, nearest] = await asCompany("saver", async (db) => {
      await save(db, "saver", "returns", "# Returns\n1. Old rule one.\n2. Old rule two.");
      await save(db, "saver", "discounts", "# Discounts\n1. Any rebate needs approval.");
      await save(db, "neighbour", "returns", "# Returns\n1. Their rule.");
      await save(db, "saver", "returns", "# Returns, 2027\n1. Broken goods are refunded.");
      const rows = async () => (await db.query("SELECT d.title, p.line, p.content, p.embedding_model AS model FROM policy_passages p JOIN policy_documents d USING (org_id, document_id) ORDER BY 1, 2")).rows;
      const mine = await rows();
      const question = toVector((await testEmbedder.embed(["Can a buyer get money back for faulty goods?"]))[0]!);
      const nearest = (await db.query("SELECT content FROM policy_passages ORDER BY embedding <=> $1::vector LIMIT 1", [question])).rows[0].content;
      await db.query("SELECT set_config('app.tenant_id', 'neighbour', true)");
      return [mine, await rows(), nearest];
    });
    expect(mine).toEqual([
      { title: "Discounts", line: 2, content: "Any rebate needs approval.", model: "test-words-v1" },
      { title: "Returns, 2027", line: 2, content: "Broken goods are refunded.", model: "test-words-v1" },
    ]);
    expect(theirs).toEqual([{ title: "Returns", line: 2, content: "Their rule.", model: "test-words-v1" }]);
    expect(nearest).toBe("Broken goods are refunded.");
  });
});
