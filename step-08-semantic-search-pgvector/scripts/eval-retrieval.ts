// Measures the search with a fixed set of questions (evals/retrieval.json), and fails when it got
// worse than the pass marks in that file (book lesson 19.16).
//
//   npm run eval:retrieval      the real model, on your dev database
//
// Found in the top three: of the questions the policies answer, how many get the right rule.
// Abstained: of the questions they don't answer, how many get no rule at all.
// It also runs three questions with a pack size three ways: by meaning, by words, and both.
//
// It loads the policy files into two made-up companies inside one transaction and undoes it at the
// end, so nothing is left behind and it never depends on what is stored there.
//
// GitHub runs it on every push (.github/workflows/step-08-retrieval.yml) with EMBEDDER=test, so it
// needs no token, and EVAL_DATABASE_URL, an empty throwaway database that gets the migrations first.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { chooseEmbedder, toVector } from "../src/embeddings.ts";
import { replaceDocument } from "../src/policy-documents.ts";
import { hybrid, nearestPassages, productsByMeaning, productsByWords, type FoundProduct } from "../src/search.ts";
import { readPolicies, workersAiFromHere } from "./embed-helpers.ts";
import { applyMigrations } from "./migrate.ts";
import { databaseNamed, ownerUrl } from "./tenant-databases.ts";

interface QuestionSet {
  passMarks: Record<string, { found: number; abstained: number; productCodes: number }>;
  /** company is a folder in policies/. expect is "document:line" or "abstain". */
  questions: { company: string; question: string; expect: string }[];
  productCodes: { question: string; expect: string }[];
}

const TOP = 3;
const PRODUCTS_FROM = "demo-company"; // its products come with the migrations
const mark = (ok: boolean) => (ok ? "ok  " : "MISS");

async function run(): Promise<boolean> {
  const set = JSON.parse(await readFile(join(import.meta.dirname, "..", "evals", "retrieval.json"), "utf8")) as QuestionSet;
  const name = process.env.EMBEDDER ?? "workers-ai";
  const real = name === "workers-ai" ? await workersAiFromHere() : null;
  const embedder = chooseEmbedder(name, () => real!);
  const pass = set.passMarks[embedder.model];
  if (!pass) throw new Error(`evals/retrieval.json has no pass marks for ${embedder.model}.`);

  const companies = await Promise.all([...new Set(set.questions.map((q) => q.company))].map(async (folder) => ({ folder, orgId: `eval-${folder}`, documents: await readPolicies(folder) })));
  for (const { company, expect } of set.questions) {
    const rules = companies.find((c) => c.folder === company)!.documents.flatMap((d) => d.passages.map((p) => `${d.documentId}:${p.line}`));
    if (expect !== "abstain" && !rules.includes(expect)) throw new Error(`The question set expects ${expect}, but policies/${company} has no such rule. Did a line move?`);
  }

  // The model first, the database after, as the tools do.
  const ask = async (questions: string[]) => (await embedder.embed(questions)).map((e) => ({ model: embedder.model, vector: toVector(e) }));
  const asked = await ask(set.questions.map((q) => q.question));
  const askedCodes = await ask(set.productCodes.map((q) => q.question));

  const url = process.env.EVAL_DATABASE_URL || ownerUrl(databaseNamed("shared"), "dev");
  if (process.env.EVAL_DATABASE_URL) await applyMigrations(url, () => {});
  const db = new pg.Client({ connectionString: url });
  db.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await db.connect();
  try {
    await db.query("BEGIN");
    const actAs = (orgId: string) => db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const { orgId, documents } of companies) {
      await actAs(orgId);
      for (const document of documents) await replaceDocument(db, orgId, document, await embedder.embed(document.passages.map((p) => p.content)), embedder.model);
    }

    console.log(`The question set, by ${embedder.model}, with a threshold of ${embedder.minSimilarity}\n`);
    const results: { expect: string; nearest: { id: string; similarity: number }[] }[] = [];
    for (const [i, { company, question, expect }] of set.questions.entries()) {
      const { orgId } = companies.find((c) => c.folder === company)!;
      await actAs(orgId);
      const nearest = (await nearestPassages(db, orgId, asked[i]!, TOP)).map((p) => ({ id: `${p.documentId}:${p.line}`, similarity: p.similarity }));
      results.push({ expect, nearest });
      const shown = nearest.map((p) => `${p.id} ${p.similarity.toFixed(3)}${p.similarity < embedder.minSimilarity ? " (dropped)" : ""}`).join(", ");
      console.log(`${mark(right({ expect, nearest }, embedder.minSimilarity))} ${company}: ${question}\n       expected ${expect}, got ${shown}`);
    }

    const score = (threshold: number) => {
      const good = results.filter((r) => right(r, threshold));
      return { found: good.filter((r) => r.expect !== "abstain").length, abstained: good.filter((r) => r.expect === "abstain").length };
    };
    const abstentions = results.filter((r) => r.expect === "abstain").length;
    const answerable = results.length - abstentions;
    console.log("\nthreshold   found in the top three   abstained rightly");
    const steps = [-0.1, -0.05, 0, 0.05, 0.1].map((step) => Number((embedder.minSimilarity + step).toFixed(2)));
    for (const threshold of steps) {
      const { found, abstained } = score(threshold);
      console.log(`${threshold.toFixed(2)}        ${`${found} of ${answerable}`.padEnd(25)}${abstained} of ${abstentions}${threshold === embedder.minSimilarity ? "   <- in use" : ""}`);
    }

    // The product codes. The descriptions are embedded for this run only, like the policies.
    await actAs(PRODUCTS_FROM);
    const products = (await db.query<{ product_id: number; description: string }>("SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL", [PRODUCTS_FROM])).rows;
    if (products.length === 0) throw new Error(`${PRODUCTS_FROM} has no products in this database.`);
    await db.query(
      `UPDATE products AS p SET description_embedding = made.embedding::vector, description_embedding_model = $4
         FROM unnest($2::int[], $3::text[]) AS made (product_id, embedding) WHERE p.org_id = $1 AND p.product_id = made.product_id`,
      [PRODUCTS_FROM, products.map((p) => p.product_id), (await embedder.embed(products.map((p) => p.description))).map(toVector), embedder.model],
    );
    const codes = { meaning: 0, words: 0, both: 0 };
    console.log("\nProduct codes, in the top three:                 by meaning   by words   both (what find_products does)");
    for (const [i, { question, expect }] of set.productCodes.entries()) {
      const byMeaning = await productsByMeaning(db, PRODUCTS_FROM, askedCodes[i]!, 5);
      const byWords = await productsByWords(db, PRODUCTS_FROM, askedCodes[i]!, question, 5);
      const has = (list: FoundProduct[]) => list.slice(0, TOP).some((p) => p.name === expect);
      const found = {
        meaning: has(byMeaning.filter((p) => p.similarity >= embedder.minSimilarity)),
        words: has(byWords),
        both: has(hybrid(byMeaning, byWords, embedder.minSimilarity, 5)),
      };
      for (const way of ["meaning", "words", "both"] as const) codes[way] += Number(found[way]);
      console.log(`${question.padEnd(49)}${mark(found.meaning).padEnd(13)}${mark(found.words).padEnd(11)}${mark(found.both)}`);
    }

    const { found, abstained } = score(embedder.minSimilarity);
    console.log(`\nFound in the top three: ${found} of ${answerable} (pass mark ${pass.found})`);
    console.log(`Abstained rightly: ${abstained} of ${abstentions} (pass mark ${pass.abstained})`);
    console.log(`Product codes: ${codes.meaning} by meaning, ${codes.words} by words, ${codes.both} by both, of ${set.productCodes.length} (pass mark ${pass.productCodes})`);
    return found >= pass.found && abstained >= pass.abstained && codes.both >= pass.productCodes;
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    await db.end().catch(() => {});
  }
}

/** The right answer at this threshold: the expected rule is shown, or nothing is when it should abstain. */
function right({ expect, nearest }: { expect: string; nearest: { id: string; similarity: number }[] }, threshold: number): boolean {
  const shown = nearest.filter((p) => p.similarity >= threshold);
  return expect === "abstain" ? shown.length === 0 : shown.some((p) => p.id === expect);
}

try {
  if (!(await run())) {
    console.error("\nFAILED: the search got worse than the pass marks in evals/retrieval.json.");
    process.exit(1);
  }
  console.log("\nPassed.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
