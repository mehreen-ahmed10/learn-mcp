// Shared by scripts/embed.ts and scripts/eval-retrieval.ts: reading the policy files, and calling
// the real embeddings model from your computer, where there is no AI binding.

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { workersAiEmbedder, type Embedder } from "../src/embeddings.ts";
import { splitPolicy, type PolicyDocument } from "../src/policy-documents.ts";

const POLICIES = join(import.meta.dirname, "..", "policies");
const TOKEN_FILE = ".env.workers-ai";

/** Workers AI over its REST API. Errors show the status and Cloudflare's message, never the token. */
export async function workersAiFromHere(): Promise<Embedder> {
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

/** The policy files of one folder in policies/, split into rules. */
export async function readPolicies(folder: string | undefined): Promise<PolicyDocument[]> {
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
