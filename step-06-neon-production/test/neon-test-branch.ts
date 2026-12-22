// Runs in Node.js, from vitest.config.ts, not inside the Worker. It gives each test run its own
// Neon branch: a real Postgres the run owns, because a mock can't catch a wrong SQL statement.
// The branch is made from your step-06 branch, migrated, used, and deleted when the run ends.
//
// It reads .env.test (git-ignored; see .env.example):
//   NEON_API_KEY, NEON_PROJECT_ID, and optionally NEON_PARENT_BRANCH (default step-06),
//   NEON_DATABASE (default neondb) and NEON_ROLE (default neondb_owner).

import { existsSync } from "node:fs";

const API = "https://console.neon.tech/api/v2";
const PREFIX = "test-run-";

export interface TestBranch {
  id: string;
  name: string;
  connectionString: string;
}

interface Settings {
  apiKey: string;
  projectId: string;
  parent: string;
  database: string;
  role: string;
}

/** Reads .env.test, or returns null when it isn't set up yet (the database tests then explain what to do). */
export function readSettings(file = ".env.test"): Settings | null {
  if (existsSync(file)) process.loadEnvFile(file);
  const apiKey = process.env.NEON_API_KEY;
  const projectId = process.env.NEON_PROJECT_ID;
  if (!apiKey || !projectId) return null;
  return {
    apiKey,
    projectId,
    parent: process.env.NEON_PARENT_BRANCH ?? "step-06",
    database: process.env.NEON_DATABASE ?? "neondb",
    role: process.env.NEON_ROLE ?? "neondb_owner",
  };
}

async function neon<T>(settings: Settings, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}/projects/${settings.projectId}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${settings.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
  });
  if (!response.ok) {
    // The status and Neon's message, never the key.
    throw new Error(`Neon API ${init.method ?? "GET"} ${path} failed with ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

interface Branch {
  id: string;
  name: string;
}

/** Waits until Neon has finished creating the branch and starting its compute. */
async function waitForOperations(settings: Settings, operationIds: string[]): Promise<void> {
  for (const id of operationIds) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const { operation } = await neon<{ operation: { status: string } }>(settings, `/operations/${id}`);
      if (operation.status === "finished" || operation.status === "skipped") break;
      if (operation.status === "failed" || operation.status === "error") throw new Error(`Neon operation ${id} failed.`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export async function createTestBranch(settings: Settings): Promise<TestBranch> {
  const { branches } = await neon<{ branches: Branch[] }>(settings, "/branches");

  // A run that crashed may have left its branch behind. Delete those first, so the free
  // plan's 10-branch limit is never used up by old test runs.
  for (const old of branches.filter((branch) => branch.name.startsWith(PREFIX))) {
    await deleteTestBranch(settings, old.id);
  }

  const parent = branches.find((branch) => branch.name === settings.parent);
  if (!parent) throw new Error(`No Neon branch named ${settings.parent}. Check NEON_PARENT_BRANCH in .env.test.`);

  const name = `${PREFIX}${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const created = await neon<{ branch: Branch; operations: { id: string }[] }>(settings, "/branches", {
    method: "POST",
    body: JSON.stringify({ branch: { name, parent_id: parent.id }, endpoints: [{ type: "read_write" }] }),
  });
  await waitForOperations(settings, created.operations.map((operation) => operation.id));

  const query = new URLSearchParams({ branch_id: created.branch.id, database_name: settings.database, role_name: settings.role, pooled: "false" });
  const { uri } = await neon<{ uri: string }>(settings, `/connection_uri?${query}`);
  // pooled=false: a direct connection, because Neon's own pooler breaks the migration runner's lock.
  // verify-full: check the server's certificate and name, which is what pg already does for
  // "require" today, said explicitly so the next pg version can't weaken it.
  return { id: created.branch.id, name, connectionString: uri.replace("sslmode=require", "sslmode=verify-full") };
}

export async function deleteTestBranch(settings: Settings, branchId: string): Promise<void> {
  await neon(settings, `/branches/${branchId}`, { method: "DELETE" });
}
