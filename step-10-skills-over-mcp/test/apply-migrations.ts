import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Each test file starts with an empty D1 database. Give it Better Auth's tables first.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
