import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { asCompany, attempt } from "./company-db";
import { asOwner } from "./owner-db";
import { seedCompany } from "./sales-helpers";

// Migration 0009: the tables that search by meaning reads. Everything here runs as the server's
// own role, on both databases. test/data-matrix.test.ts covers the new tables' row-level security.

const WRONG_LENGTH = "22000"; // pgvector: "expected 1024 dimensions, not 3"
const NOT_NULL = "23502";
const FOREIGN_KEY = "23503";
const CHECK = "23514";

/** An easy embedding to reason about: 1 in one place, 0 everywhere else. Two different ones are at right angles, distance 1. */
const pointing = (place: number) => JSON.stringify(Array.from({ length: 1024 }, (_, i) => (i === place ? 1 : 0)));

const addDocument = "INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'returns', 'Returns')";
const addPassage = "INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'returns', $2, 'A rule', $3::vector, 'test')";

describe.skipIf(!env.TEST_OWNER_URL).each([["shared", "HYPERDRIVE"], ["retailer", "HYPERDRIVE_RETAILER"]] as const)("policy tables on the %s database", (_name, binding) => {
  const as = <T>(company: string, work: Parameters<typeof asCompany<T>>[1]) => asCompany(company, work, env[binding]);

  it("finds the nearest rules first, and only the company's own, with no WHERE clause", async () => {
    const found = await as("policy-a", async (db) => {
      for (const [company, line, place] of [["policy-a", 1, 7], ["policy-a", 2, 8], ["policy-b", 3, 7]] as const) {
        await db.query("SELECT set_config('app.tenant_id', $1, true)", [company]);
        if (line !== 2) await db.query(addDocument, [company]);
        await db.query(addPassage, [company, line, pointing(place)]);
      }
      await db.query("SELECT set_config('app.tenant_id', 'policy-a', true)");
      return (await db.query("SELECT line, 1 - (embedding <=> $1::vector) AS similarity FROM policy_passages ORDER BY embedding <=> $1::vector", [pointing(8)])).rows;
    });
    expect(found).toEqual([{ line: 2, similarity: 1 }, { line: 1, similarity: 0 }]);
  });

  it("refuses an embedding of any other length, a rule without one, and a rule without a document", async () => {
    const codes = await as("policy-a", async (db) => {
      const orphan = await attempt(db, addPassage, ["policy-a", 1, pointing(1)]);
      await db.query(addDocument, ["policy-a"]);
      return [orphan, await attempt(db, addPassage, ["policy-a", 1, "[1,2,3]"]), await attempt(db, addPassage, ["policy-a", 1, null]), await attempt(db, addPassage, ["policy-a", 0, pointing(1)])];
    });
    expect(codes).toEqual([FOREIGN_KEY, WRONG_LENGTH, NOT_NULL, CHECK]);
  });

  it("deletes a document's rules with it", async () => {
    const left = await as("policy-a", async (db) => {
      await db.query(addDocument, ["policy-a"]);
      await db.query(addPassage, ["policy-a", 1, pointing(1)]);
      await db.query("DELETE FROM policy_documents WHERE org_id = 'policy-a'");
      return (await db.query("SELECT count(*)::int AS n FROM policy_passages")).rows[0].n;
    });
    expect(left).toBe(0);
  });

  it("describes every sample product, and never keeps an embedding without its model's name", async () => {
    const [products, code] = await as("demo-company", async (db) => [
      (await db.query("SELECT count(*)::int AS n, count(DISTINCT description)::int AS described FROM products")).rows[0],
      await attempt(db, "UPDATE products SET description_embedding = $1::vector", [pointing(1)]),
    ]);
    expect(products).toEqual({ n: 17, described: 17 });
    expect(code).toBe(CHECK);
  });
});

describe.skipIf(!env.TEST_OWNER_URL)("the seed script", () => {
  it("copies the descriptions too", async () => {
    await seedCompany("described-company");
    const { rows } = await asOwner((db) => db.query("SELECT count(description)::int AS described FROM products WHERE org_id = 'described-company'"));
    expect(rows).toEqual([{ described: 17 }]);
  });
});
