// Loads a company's sales policies, one passage for each rule, and makes the embeddings that
// search by meaning needs, for the policies and for the product descriptions.
//
//   npm run embed                                               the demo company on each dev database
//   npm run embed -- <org-id> <database> <policies-folder>      one company, on the dev copy
//   npm run embed:live -- <org-id> <database> <policies-folder> one company, on the live copy
//
// <database> is shared or retailer. <policies-folder> is a folder in policies/: distributor or
// retailer. Safe to run again: each document replaces its old version. Documents that aren't in the
// folder stay, and get new embeddings if another model made theirs.
//
// It runs on your computer, so it reaches Workers AI over the internet with the token in
// .env.workers-ai (see .env.example). With EMBEDDER=test it uses the test embedder and no token.

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import pg from "pg";
import { chooseEmbedder, toVector, workersAiEmbedder, type Embedder } from "../src/embeddings.ts";
import { replaceDocument, splitPolicy, type PolicyDocument } from "../src/policy-documents.ts";
import { copyNamed, databaseNamed, ownerUrl, type Copy } from "./tenant-databases.ts";

const POLICIES = join(import.meta.dirname, "..", "policies");
const TOKEN_FILE = ".env.workers-ai";

/** Workers AI over its REST API. Errors show the status and Cloudflare's message, never the token. */
async function workersAiFromHere(): Promise<Embedder> {
  const settings = existsSync(TOKEN_FILE) ? parseEnv(await readFile(TOKEN_FILE, "utf8")) : {};
  const { WORKERS_AI_ACCOUNT_ID: account, WORKERS_AI_API_TOKEN: token } = settings;
  if (!account || !token || token.startsWith("paste-")) throw new Error(`Put your Workers AI token in ${TOKEN_FILE} first. See .env.example.`);
  return workersAiEmbedder(async (model, input) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await response.json().catch(() => ({}))) as { result?: unknown; errors?: { message?: string }[] };
    if (!response.ok) throw new Error(`Workers AI answered ${response.status}: ${body.errors?.map((e) => e.message).join("; ") || "no reason given"}`);
    return body.result;
  });
}

async function readPolicies(folder: string | undefined): Promise<PolicyDocument[]> {
  const folders = await readdir(POLICIES);
  if (!folder || !folders.includes(folder)) throw new Error(`Say which policies: ${folders.join(" or ")}.`);
  const files = (await readdir(join(POLICIES, folder))).filter((name) => name.endsWith(".md"));
  return Promise.all(files.map(async (name) => {
    try {
      return splitPolicy(name.replace(/\.md$/, ""), await readFile(join(POLICIES, folder, name), "utf8"));
    } catch (error) {
      throw new Error(`policies/${folder}/${name}: ${error instanceof Error ? error.message : error}`);
    }
  }));
}

/** Loads one company in one transaction: all of it, or none. */
async function embedCompany(url: string, orgId: string, documents: PolicyDocument[], embedder: Embedder): Promise<string> {
  // The model first, the database after, so no transaction waits for the network.
  const embeddings = await embedder.embed(documents.flatMap((d) => d.passages.map((p) => p.content)));
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    const products = (await client.query<{ product_id: number; description: string }>("SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id", [orgId])).rows;
    const names = documents.map((d) => d.documentId);
    const others = (await client.query<{ document_id: string; line: number; content: string }>("SELECT document_id, line, content FROM policy_passages WHERE org_id = $1 AND embedding_model <> $2 AND document_id <> ALL($3) ORDER BY 1, 2", [orgId, embedder.model, names])).rows;
    // A mistyped ID would otherwise load policies for a company that doesn't exist.
    if (products.length === 0) throw new Error(`Company ${orgId} has no products in this database. Check the ID and the database, and run npm run db:seed first.`);
    const productEmbeddings = await embedder.embed(products.map((p) => p.description));
    const otherEmbeddings = await embedder.embed(others.map((p) => p.content));

    await client.query("BEGIN");
    // Row-level security doesn't bind the owner on Neon, but we follow the same rule as everyone (0007).
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    let next = 0;
    for (const document of documents) await replaceDocument(client, orgId, document, embeddings.slice(next, (next += document.passages.length)), embedder.model);
    for (const [i, { document_id, line }] of others.entries()) {
      await client.query("UPDATE policy_passages SET embedding = $4::vector, embedding_model = $5 WHERE org_id = $1 AND document_id = $2 AND line = $3", [orgId, document_id, line, toVector(otherEmbeddings[i]!), embedder.model]);
    }
    await client.query(
      `UPDATE products AS p SET description_embedding = made.embedding::vector, description_embedding_model = $4
         FROM unnest($2::int[], $3::text[]) AS made (product_id, embedding)
        WHERE p.org_id = $1 AND p.product_id = made.product_id`,
      [orgId, products.map((p) => p.product_id), productEmbeddings.map(toVector), embedder.model],
    );
    await client.query("COMMIT");
    return `${documents.length} documents, ${embeddings.length} rules, ${products.length} products${others.length ? `, and ${others.length} older rules embedded again` : ""}`;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

const DEMO = [
  { orgId: "demo-company", database: "shared", folder: "distributor" },
  { orgId: "demo-company", database: "retailer", folder: "retailer" },
];

try {
  const copy: Copy = copyNamed(process.argv[2]);
  const [orgId, database, folder] = process.argv.slice(3);
  if (!orgId && copy === "live") throw new Error("Say which company: npm run embed:live -- <org-id> <database> <policies-folder>. The who_am_i tool shows the org ID.");
  const companies = orgId ? [{ orgId, database, folder }] : DEMO;

  const name = process.env.EMBEDDER ?? "workers-ai";
  if (copy === "live" && name !== "workers-ai") throw new Error("The live server uses the real model, so its embeddings must come from it too. Remove EMBEDDER.");
  // Everything that can be wrong here is checked before any database changes.
  const work = await Promise.all(companies.map(async (c) => ({ ...c, name: databaseNamed(c.database).name, url: ownerUrl(databaseNamed(c.database), copy), documents: await readPolicies(c.folder) })));
  const real = name === "workers-ai" ? await workersAiFromHere() : null;
  const embedder = chooseEmbedder(name, () => real!);

  for (const { orgId, name, url, documents } of work) {
    console.log(`${orgId} on the ${name} database (${copy}), by ${embedder.model}: ${await embedCompany(url, orgId, documents, embedder)}.`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
