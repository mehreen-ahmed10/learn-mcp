// Runs one statement on the live sign-in database (D1), for the operator's scripts.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function signInDatabase(sql: string, params: string[]): { results: Record<string, unknown>[] } {
  const id = /bindings\.d1\(\{\s*id: "([0-9a-f-]{36})"/.exec(readFileSync("cloudflare.config.ts", "utf8"))?.[1];
  if (!id) throw new Error("No D1 database ID in cloudflare.config.ts.");
  // No shell, and the values are parameters, so nothing typed here can become a command or SQL.
  const output = execFileSync(process.execPath, ["node_modules/cf/bin/cf", "d1", "query", id, "--body", JSON.stringify({ sql, params })], { encoding: "utf8" });
  return (JSON.parse(output.slice(output.search(/^\[/m))) as { results: Record<string, unknown>[] }[])[0]!;
}
