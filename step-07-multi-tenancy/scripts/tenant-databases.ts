// Every database that holds companies' business rows. The scripts go through this list, so none
// is forgotten. test/tenant-router.test.ts fails if a Hyperdrive binding in cloudflare.config.ts
// is missing from it.
//
// Each database has a live copy and a dev copy (a Neon branch each). The env files hold the OWNER
// role's connection string as DATABASE_URL. They are git-ignored: see .env.example.
//
// A new enterprise customer needs: a Neon project, a line here, its env files, npm run db:migrate:all,
// a Hyperdrive config, a binding in cloudflare.config.ts, a deploy, and npm run tenant:move.

import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const TENANT_DATABASES = [
  { name: "shared", tier: "shared", binding: "HYPERDRIVE", live: ".env.step-07", dev: ".env.step-07-dev" },
  { name: "retailer", tier: "enterprise", binding: "HYPERDRIVE_RETAILER", live: ".env.step-07-retailer", dev: ".env.step-07-retailer-dev" },
] as const;

export type TenantDatabase = (typeof TENANT_DATABASES)[number];
export type Copy = "live" | "dev";

/** The database with this name, or an error that lists the names. */
export function databaseNamed(name: string | undefined): TenantDatabase {
  const found = TENANT_DATABASES.find((database) => database.name === name);
  if (!found) throw new Error(`Say which database: ${TENANT_DATABASES.map((database) => database.name).join(" or ")}.`);
  return found;
}

export function copyNamed(copy: string | undefined): Copy {
  if (copy !== "live" && copy !== "dev") throw new Error("Run this with npm run, so it knows whether you mean live or dev (see package.json).");
  return copy;
}

/** The owner's connection string for one copy of one database. */
export function ownerUrl(database: TenantDatabase, copy: Copy): string {
  const file = database[copy];
  const url = existsSync(file) ? parseEnv(readFileSync(file, "utf8")).DATABASE_URL : undefined;
  if (!url?.startsWith("postgres")) throw new Error(`${file} has no DATABASE_URL for the ${database.name} database. See .env.example.`);
  return url;
}
