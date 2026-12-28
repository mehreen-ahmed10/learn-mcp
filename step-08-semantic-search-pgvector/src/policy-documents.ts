import type { Db } from "./db";
import { toVector } from "./embeddings.ts";

// A POLICY DOCUMENT is a title and numbered rules, one passage for each rule:
//
//   # Discounts
//
//   1. A salesperson may give a discount of up to 15% without asking anyone.
//   2. A larger discount needs the sales manager's approval.
//
// A rule is what an answer cites, so a passage is one rule, with its line in the document.

export interface Passage {
  line: number;
  content: string;
}
export interface PolicyDocument {
  /** A short name for the citation, such as credit-terms. */
  documentId: string;
  title: string;
  passages: Passage[];
}

/** What is wrong with a document's text, in words its author can act on. */
export class PolicyFormatError extends Error {}

/** Splits a document into its title and rules. It refuses text it doesn't understand, so no rule is lost without a word. */
export function splitPolicy(documentId: string, text: string): PolicyDocument {
  let title: string | undefined;
  const passages: Passage[] = [];
  let open = false; // the line above belongs to a rule, so this one may continue it

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1; // people count lines from 1, blank ones included
    const words = raw.trim();
    const rule = /^\d+[.)]\s+(.+)$/.exec(words);
    const heading = /^#\s+(.+)$/.exec(words);
    if (words === "") {
      open = false;
    } else if (heading && title === undefined && passages.length === 0) {
      title = heading[1]!;
    } else if (rule) {
      passages.push({ line, content: rule[1]! });
      open = true;
    } else if (open) {
      passages.at(-1)!.content += ` ${words}`;
    } else {
      throw new PolicyFormatError(`Line ${line} is not a rule. After the title (# Discounts), write each rule on a line of its own, starting with its number: 1. ...`);
    }
  });

  if (title === undefined) throw new PolicyFormatError("The document needs a title on its first line, such as: # Discounts");
  if (passages.length === 0) throw new PolicyFormatError("The document has no rules. Write each on a line of its own, starting with its number: 1. ...");
  return { documentId, title, passages };
}

/**
 * Saves a document and its rules for one company, in place of the version that was there. Run it
 * inside a transaction with the company set, so nobody ever sees half a document. The embeddings
 * are made before that, one for each passage, in the same order. Returns whether there was an
 * older version.
 */
export async function replaceDocument(db: Db, orgId: string, document: PolicyDocument, embeddings: number[][], model: string): Promise<boolean> {
  const { documentId, title, passages } = document;
  if (embeddings.length !== passages.length) throw new Error(`${documentId} has ${passages.length} rules but ${embeddings.length} embeddings.`);
  // Deleting the document deletes its rules too (0009).
  const deleted = await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, documentId]);
  await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)", [orgId, documentId, title]);
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, rule.line, rule.content, rule.embedding::vector, $6
       FROM unnest($3::int[], $4::text[], $5::text[]) AS rule (line, content, embedding)`,
    [orgId, documentId, passages.map((p) => p.line), passages.map((p) => p.content), embeddings.map(toVector), model],
  );
  return deleted.rowCount === 1;
}
