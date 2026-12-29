import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { testEmbedder, toVector } from "../src/embeddings";
import { nearestPassages } from "../src/search";
import { asOwner, type OwnerDb } from "./owner-db";

// The vector index (migration 0010) holds every company's rules, and the company filter comes after
// it. Here another company has 100 rules that are nearer to the question than any of ours, and
// Postgres is pushed to use the index. Our three must still come back.

const QUESTION = "discount for a new customer";
// Each one different: the index keeps equal vectors together, as one candidate.
const nearer = (i: number) => `A new customer may get a discount of ${i} rupees.`;
const OURS = ["New orders are packed on Monday.", "A customer signs for each box.", "Every discount ends in June."];

async function load(db: OwnerDb, orgId: string, rules: string[]) {
  await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'rules', 'Rules')", [orgId]);
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, 'rules', rule.line, rule.content, rule.embedding::vector, $4 FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS rule (content, embedding, line)`,
    [orgId, rules, (await testEmbedder.embed(rules)).map(toVector), testEmbedder.model],
  );
}

describe.skipIf(!env.TEST_OWNER_URL)("the vector index", () => {
  it("still finds a company's own three rules when 100 rules of another company are nearer", async () => {
    await asOwner(async (db) => {
      await db.query("BEGIN");
      await load(db, "index-theirs", Array.from({ length: 100 }, (_, i) => nearer(i)));
      await load(db, "index-ours", OURS);
      for (const other of ["enable_seqscan", "enable_bitmapscan", "enable_sort"]) await db.query(`SET LOCAL ${other} = off`);

      const vector = toVector((await testEmbedder.embed([QUESTION]))[0]!);
      const plain = `SELECT content FROM policy_passages WHERE org_id = $1 ORDER BY embedding <=> $2::vector LIMIT 3`;
      const plan = JSON.stringify((await db.query(`EXPLAIN ${plain}`, ["index-ours", vector])).rows);
      expect(plan).toContain("policy_passages_embedding_hnsw");
      // The trap is real: the index alone comes back short.
      expect((await db.query(plain, ["index-ours", vector])).rows.length).toBeLessThan(3);

      const found = await nearestPassages(db, "index-ours", { model: testEmbedder.model, vector }, 3);
      expect(found.map((p) => p.content).sort()).toEqual([...OURS].sort());
      await db.query("ROLLBACK");
    });
  });
});
