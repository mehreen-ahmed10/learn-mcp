import type { Db } from "./db";

// The searches themselves, used by the tools (src/search-tools.ts) and by the question set
// (scripts/eval-retrieval.ts), so what is measured is what people get.
//
// Run them inside a transaction with the company set. Each also filters on the company itself, and
// on the model: numbers from two models can't be compared.

/** A question after the embedder has read it. */
export interface AskedQuestion {
  model: string;
  vector: string;
}

export interface FoundPassage {
  document: string;
  documentId: string;
  line: number;
  content: string;
  similarity: number;
}

export interface FoundProduct {
  name: string;
  category: string;
  description: string;
  similarity: number;
}

/** The nearest rules, nearest first, however far they are: the caller applies the threshold. */
export async function nearestPassages(db: Db, orgId: string, asked: AskedQuestion, limit: number): Promise<FoundPassage[]> {
  // The vector index (0010) looks at 40 rules from ANY company, and the company filter comes after. If
  // those 40 were all other companies', we would find nothing and wrongly abstain. With this setting
  // it keeps looking until it has enough. It lasts for this transaction only.
  await db.query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)");
  // Ordered by the distance itself, not by the similarity, or a vector index (0010) could never help.
  const { rows } = await db.query<FoundPassage>(
    `SELECT d.title AS document, p.document_id AS "documentId", p.line, p.content, 1 - (p.embedding <=> $2::vector) AS similarity
       FROM policy_passages p
       JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $1 AND p.embedding_model = $3
      ORDER BY p.embedding <=> $2::vector
      LIMIT $4`,
    [orgId, asked.vector, asked.model, limit],
  );
  return rows;
}

/** The products whose descriptions are nearest in meaning, however far they are. */
export async function productsByMeaning(db: Db, orgId: string, asked: AskedQuestion, limit: number): Promise<FoundProduct[]> {
  const { rows } = await db.query<FoundProduct>(
    `SELECT p.name, c.name AS category, p.description, 1 - (p.description_embedding <=> $2::vector) AS similarity
       FROM products p
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1 AND p.description_embedding_model = $3
      ORDER BY p.description_embedding <=> $2::vector
      LIMIT $4`,
    [orgId, asked.vector, asked.model, limit],
  );
  return rows;
}

/**
 * The products with a word of the question in their NAME, such as "atta" or "475g". A pack size has
 * no meaning to learn from, so search by meaning misses it. Only the name counts: descriptions are
 * full of ordinary words ("bottle", "cooking") that would match almost any question.
 */
export async function productsByWords(db: Db, orgId: string, asked: AskedQuestion, question: string, limit: number): Promise<FoundProduct[]> {
  // plainto_tsquery wants every word (tea & 475g). Turned into "any word", more matches rank higher.
  const { rows } = await db.query<FoundProduct>(
    `SELECT p.name, c.name AS category, p.description, 1 - (p.description_embedding <=> $2::vector) AS similarity
       FROM products p
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      CROSS JOIN (SELECT replace(plainto_tsquery('english', $4)::text, '&', '|')::tsquery AS words) q
      WHERE p.org_id = $1 AND p.description_embedding_model = $3 AND to_tsvector('english', p.name) @@ q.words
      ORDER BY ts_rank(to_tsvector('english', p.name), q.words) DESC, p.description_embedding <=> $2::vector
      LIMIT $5`,
    [orgId, asked.vector, asked.model, question, limit],
  );
  return rows;
}

/**
 * Hybrid search: merges the two lists. Each product gets 1 / (60 + its place) from each list it is
 * in, and the two are added (reciprocal rank fusion, book lesson 19.14). The threshold applies to
 * the list by meaning only: a word in the name is a match however far the meaning is.
 */
export function hybrid(byMeaning: FoundProduct[], byWords: FoundProduct[], minSimilarity: number, limit: number): FoundProduct[] {
  const scores = new Map<string, { product: FoundProduct; score: number }>();
  for (const list of [byMeaning.filter((p) => p.similarity >= minSimilarity), byWords]) {
    list.forEach((product, i) => {
      const score = (scores.get(product.name)?.score ?? 0) + 1 / (60 + i + 1);
      scores.set(product.name, { product, score });
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.product);
}
