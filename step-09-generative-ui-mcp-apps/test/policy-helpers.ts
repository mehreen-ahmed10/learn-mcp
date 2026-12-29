import { testEmbedder, toVector } from "../src/embeddings";
import { replaceDocument, splitPolicy } from "../src/policy-documents";
import type { OwnerDb } from "./owner-db";

// What npm run embed does, for the tests: the test embedder, and the caller's own transaction.

/** Saves a policy document for a company, from its text. */
export async function savePolicy(db: OwnerDb, orgId: string, documentId: string, text: string): Promise<void> {
  const document = splitPolicy(documentId, text);
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await replaceDocument(db, orgId, document, await testEmbedder.embed(document.passages.map((p) => p.content)), testEmbedder.model);
}

/** Embeds a company's product descriptions. */
export async function embedProducts(db: OwnerDb, orgId: string): Promise<void> {
  const { rows } = await db.query<{ product_id: number; description: string }>("SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL", [orgId]);
  const embeddings = await testEmbedder.embed(rows.map((p) => p.description));
  await db.query(
    `UPDATE products AS p SET description_embedding = made.embedding::vector, description_embedding_model = $4
       FROM unnest($2::int[], $3::text[]) AS made (product_id, embedding) WHERE p.org_id = $1 AND p.product_id = made.product_id`,
    [orgId, rows.map((p) => p.product_id), embeddings.map(toVector), testEmbedder.model],
  );
}
