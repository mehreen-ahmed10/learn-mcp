import { env, withEnv } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import distributorDiscounts from "../policies/distributor/discounts.md?raw";
import distributorReturns from "../policies/distributor/returns.md?raw";
import retailerDiscounts from "../policies/retailer/discounts.md?raw";
import retailerReturns from "../policies/retailer/returns.md?raw";
import { testEmbedder } from "../src/embeddings";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callTool, callToolHere } from "./mcp-client";
import { asOwner } from "./owner-db";
import { embedProducts, savePolicy } from "./policy-helpers";
import { seedCompany } from "./sales-helpers";

// Search by meaning, through /mcp, with the test embedder. Two companies on the SAME database,
// where only the company filter and row-level security keep their rules apart.

type Policy = { abstained: boolean; message: string; passages: { document: string; documentId: string; line: number; content: string; similarity: number }[] };
type Products = { found: boolean; message: string; products: { name: string; category: string; description: string; similarity: number }[] };

const asInDatabase = (work: Parameters<typeof asOwner>[0]) =>
  asOwner(async (db) => {
    await db.query("BEGIN");
    await work(db);
    await db.query("COMMIT");
  });

describe.skipIf(!env.TEST_OWNER_URL)("search by meaning", () => {
  let dana: Connection; // the distributor: up to 15% off
  let rida: Connection; // the retailer: up to 10% off
  let empty: Connection; // no policies, no products
  beforeAll(async () => {
    [dana, rida, empty] = await Promise.all([signUpAndConnect("Dana"), signUpAndConnect("Rida"), signUpAndConnect("Empty Emad")]);
    await seedCompany(dana.orgId);
    await asInDatabase(async (db) => {
      await savePolicy(db, dana.orgId, "discounts", distributorDiscounts);
      await savePolicy(db, dana.orgId, "returns", distributorReturns);
      await savePolicy(db, rida.orgId, "discounts", retailerDiscounts);
      await savePolicy(db, rida.orgId, "returns", retailerReturns);
      await embedProducts(db, dana.orgId);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const ask = async (who: Connection, question: string) => (await callTool("search_sales_policy", { question }, 1, who.token)).structuredContent as Policy;
  const find = async (who: Connection, looking_for: string) => (await callTool("find_products", { looking_for }, 1, who.token)).structuredContent as Products;

  describe("search_sales_policy", () => {
    it("returns the rule with its document and line, nearest first, three at most", async () => {
      const { abstained, message, passages } = await ask(dana, "What discount can a salesperson give?");
      expect(abstained).toBe(false);
      expect(message).toContain("cite");
      expect(passages[0]).toMatchObject({ document: "Discounts", documentId: "discounts", line: 3, content: "A salesperson may give a discount of up to 15% without asking anyone." });
      expect(passages.length).toBeLessThanOrEqual(3);
      const scores = passages.map((p) => p.similarity);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
      expect(Math.min(...scores)).toBeGreaterThanOrEqual(testEmbedder.minSimilarity);
      // The line is the real line of the file, so a person can look it up.
      expect(distributorDiscounts.split(/\r?\n/)[2]).toContain(passages[0]!.content);
    });

    it("shows the citation in the text too, for a client that reads only that", async () => {
      const { content } = await callTool("search_sales_policy", { question: "What discount can a salesperson give?" }, 1, dana.token);
      expect(content[0]!.text).toContain("(Discounts, line 3) A salesperson may give");
    });

    it("abstains when no rule is close: no passages, and words that say what to tell the user", async () => {
      const { abstained, message, passages } = await ask(dana, "What is the capital of France?");
      expect({ abstained, passages }).toEqual({ abstained: true, passages: [] });
      expect(message).toMatch(/policies don't cover this/);
    });

    it("says so when the company has no policies at all", async () => {
      expect(await ask(empty, "What discount can I give?")).toMatchObject({ abstained: true, passages: [], message: expect.stringContaining("no sales policies loaded") });
    });

    it("gives each company its own rule for the same question", async () => {
      const question = "Up to what discount can I give without asking anyone?";
      expect((await ask(dana, question)).passages[0]!.content).toContain("15%");
      expect((await ask(rida, question)).passages[0]!.content).toContain("10%");
    });

    it("never returns another company's passage, even when it is the exact text searched for", async () => {
      const rules = (text: string) => text.split(/\r?\n/).filter((line) => /^\d+\./.test(line)).map((line) => line.replace(/^\d+\.\s+/, ""));
      const own = new Map([[dana, [...rules(distributorDiscounts), ...rules(distributorReturns)]], [rida, [...rules(retailerDiscounts), ...rules(retailerReturns)]]]);
      for (const [me, them] of [[dana, rida], [rida, dana]] as const) {
        const answers = await Promise.all(own.get(them)!.map((question) => ask(me, question)));
        const shown = answers.flatMap((a) => a.passages.map((p) => p.content));
        expect(shown.length).toBeGreaterThan(5); // it did find things: my own
        expect(shown.filter((content) => !own.get(me)!.includes(content))).toEqual([]);
      }
    });

    it("takes no company as input", async () => {
      const reply = await callTool("search_sales_policy", { question: "What discount can I give?", org_id: rida.orgId }, 1, dana.token);
      expect(reply.isError).toBe(true);
      expect(JSON.stringify(reply)).not.toContain("10%");
    });
  });

  describe("find_products", () => {
    it("finds a product by what it is for, though its name shares no word with the question", async () => {
      const { found, products } = await find(dana, "detergent for clothes");
      expect(found).toBe(true);
      expect(products[0]).toMatchObject({ name: "Laundry Powder 1kg", description: expect.stringContaining("washing clothes") });
      expect(products.length).toBeLessThanOrEqual(5);
    });

    it.each([["Which product comes in the 475g pack?", "Black Tea 475g"], ["Is the 800g one in the catalog?", "Iodised Salt 800g"], ["Do we sell atta?", "Atta Flour 10kg"]])(
      "finds a product by a word in its name, which has no meaning to search by: %s", async (question, name) => {
        const { found, products } = await find(dana, question);
        expect(found).toBe(true);
        expect(products[0]!.name).toBe(name);
      });

    it("reads words with search signs in them as plain words", async () => {
      expect((await find(dana, "475g | 800g & !(tea) 'x':*")).products.map((p) => p.name)).toEqual(expect.arrayContaining(["Black Tea 475g", "Iodised Salt 800g"]));
    });

    it("says so when nothing in the catalog is close, or the catalog is empty", async () => {
      for (const [who, what] of [[dana, "a bicycle helmet"], [empty, "detergent for clothes"]] as const) {
        expect(await find(who, what)).toMatchObject({ found: false, products: [], message: expect.stringContaining("No product") });
      }
    });

    it("never offers another company's product", async () => {
      expect((await find(rida, "detergent for clothes")).products).toEqual([]);
    });
  });

  describe("when something is wrong, it says so and never guesses", () => {
    const calls = [["search_sales_policy", { question: "What discount can I give?" }], ["find_products", { looking_for: "detergent for clothes" }]] as const;

    it.each(calls)("%s: the model doesn't answer", async (tool, args) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const broken = { ...env, EMBEDDER: "workers-ai", AI: { run: async () => { throw new Error("secret inner detail"); } } };
      const reply = (await withEnv(broken, () => callToolHere(tool, args, dana.token))) as Awaited<ReturnType<typeof callToolHere>>;
      expect(reply.isError).toBe(true);
      expect(reply.content[0]!.text).toContain("Try again");
      expect(JSON.stringify([reply, log.mock.calls])).not.toMatch(/secret inner detail|discount can I give|for clothes/);
      expect(log.mock.calls.flat().join()).toContain("EMBEDDING_FAILED");
    });

    it.each(calls)("%s: the stored embeddings came from another model", async (tool, args) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      // The real model's name with the test model's numbers: it must not compare them with the stored ones.
      const other = { ...env, EMBEDDER: "workers-ai", AI: { run: async (_model: string, { text }: { text: string[] }) => ({ data: await testEmbedder.embed(text) }) } };
      const reply = (await withEnv(other, () => callToolHere(tool, args, dana.token))) as Awaited<ReturnType<typeof callToolHere>>;
      expect(reply.isError).toBe(true);
      expect(reply.content[0]!.text).toContain("npm run embed");
      expect(log.mock.calls.flat().join()).toContain("EMBEDDINGS_MISSING");
    });
  });
});
