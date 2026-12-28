import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addTool } from "./add-tool";
import { CommitUnknownError } from "./db";
import { embedder } from "./embed";
import { PolicyFormatError, replaceDocument, splitPolicy, type PolicyDocument } from "./policy-documents";
import { forTenant } from "./tenant";
import { adminsOnly, logFailure, toolError } from "./tool-helpers";

// Adding a policy document. What an admin saves here is what search_sales_policy answers from, for
// everyone in the company, so only admins may do it.

// Far more than a policy needs. The limits keep a pasted book from filling the database and
// spending the embeddings model's daily allowance, and keep each rule short enough to cite.
export const LIMITS = { characters: 20_000, rules: 100, charactersPerRule: 1_000 };

/** Says what is too large and what to do about it, or null if the document fits. */
function tooLarge(document: PolicyDocument): string | null {
  const { passages } = document;
  if (passages.length > LIMITS.rules) return `The document has ${passages.length} rules, and the most is ${LIMITS.rules}. Split it into smaller documents, each with its own document_id.`;
  const long = passages.find((p) => p.content.length > LIMITS.charactersPerRule);
  if (long) return `The rule on line ${long.line} has ${long.content.length} characters, and the most is ${LIMITS.charactersPerRule}. Split it into shorter rules, one idea each.`;
  return null;
}

export function registerPolicyTools(server: McpServer): void {
  addTool(
    server,
    "add_policy_document",
    {
      title: "Add a policy document (admins only)",
      description:
        "Add one of the user's company's sales policies, such as discounts or returns, so that search_sales_policy can find its rules. If the company already has a document with this document_id, the new text replaces all of it: rules left out are gone. So before you replace one, show the user the full new text and get their yes. Only company admins may use it. Use the user's own rules, word for word, and never write or change a rule yourself.",
      inputSchema: z.object({
        document_id: z.string().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens, such as credit-terms.").describe("A short name for the document, such as returns or credit-terms. To replace a document, use the documentId that search_sales_policy shows."),
        // No maximum here, because the tool's own error says what to do about a long document.
        text: z.string().min(1).describe(`The whole document: a title line such as "# Returns", then one rule on each line, numbered "1. ...", "2. ...". At most ${LIMITS.rules} rules and ${LIMITS.characters.toLocaleString("en-US")} characters.`),
      }),
      outputSchema: z.object({
        documentId: z.string(),
        title: z.string(),
        rules: z.int().describe("How many rules were saved."),
        replaced: z.boolean().describe("True if an older version was there and is now gone."),
      }),
      // It can replace a whole document, so an app should ask the user first. Saving the same text twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document_id, text }, tenant) => {
      const refused = adminsOnly(tenant, "add policy documents", "Nothing was saved.");
      if (refused) return refused;

      if (text.length > LIMITS.characters) {
        return toolError(`The document is too large: ${text.length.toLocaleString("en-US")} characters, and the most is ${LIMITS.characters.toLocaleString("en-US")}. Split it into smaller documents, each with its own document_id. Nothing was saved.`);
      }
      let document: PolicyDocument;
      try {
        document = splitPolicy(document_id, text);
      } catch (error) {
        if (error instanceof PolicyFormatError) return toolError(`${error.message} Nothing was saved.`);
        throw error;
      }
      const problem = tooLarge(document);
      if (problem) return toolError(`The document is too large. ${problem} Nothing was saved.`);

      // The model first, the database after, so no transaction waits for the network.
      const { model, embed } = embedder();
      let embeddings: number[][];
      try {
        embeddings = await embed(document.passages.map((p) => p.content));
      } catch {
        logFailure("add_policy_document", tenant, { code: "EMBEDDING_FAILED" });
        return toolError("The document was not saved, because the model that prepares it for the search didn't answer. The old version, if there is one, is still in use. Try again in a moment.");
      }

      try {
        // One transaction: everyone sees the whole old version or the whole new one, never a mix.
        const replaced = await forTenant(tenant, (db, orgId) => replaceDocument(db, orgId, document, embeddings, model));
        const { documentId, title, passages } = document;
        const rules = passages.length;
        return {
          content: [{ type: "text" as const, text: `Saved ${title} (${documentId}) with ${rules} ${rules === 1 ? "rule" : "rules"}${replaced ? ", in place of the older version" : ""}. search_sales_policy can find ${rules === 1 ? "it" : "them"} now.` }],
          structuredContent: { documentId, title, rules, replaced },
        };
      } catch (error) {
        logFailure("add_policy_document", tenant, error);
        if (error instanceof CommitUnknownError) {
          return toolError("The connection dropped while saving, so the document may or may not be saved. It is safe to send exactly the same document again.");
        }
        return toolError("The document was not saved, because the database had a problem. The old version, if there is one, is still in use. Try again in a moment; if it keeps failing, tell the user the database is having trouble.");
      }
    },
  );
}
