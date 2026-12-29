import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The live URL of this Worker. Local development and tests use localhost instead (see below).
const LIVE_URL = "https://learn-mcp-step-09.mehreen-builds.workers.dev";

// mode is "production" for cf build and cf deploy, "development" for cf dev and "test" for Vitest.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-09",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-29",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// D1 database for sign-in data only (users, sessions, companies, registered apps).
			// The id of learn-mcp-step-09-auth in your Cloudflare account. Business data is in Neon (HYPERDRIVE).
			AUTH_DB: bindings.d1({
				id: "13aeb83b-28e3-43ed-9b1d-3d895790e706",
			}),
			// This server's public origin: Better Auth builds its URLs and the token audience from it.
			BETTER_AUTH_URL: bindings.text(mode === "production" ? LIVE_URL : "http://localhost:8787"),
			// Signs cookies and OAuth state. Set it with `cf workers secrets update`, run by
			// you in your own terminal, and in .dev.vars for local work. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Copies of each company's settings, so they aren't read from Neon on every call. The key
			// starts with the company (tenantKey in src/tenant.ts). The id of learn-mcp-step-09-cache.
			COMPANY_CACHE: bindings.kv({
				id: "c33fbf6a931b4cc2a5a60f3867ab07ec",
			}),
			// The business database, reached through Hyperdrive: a pool of open connections to the
			// step-09 Neon branch, as the stockroom_connector role. The password is stored in the
			// Hyperdrive config at Cloudflare, so this Worker holds no connection string. Its query
			// caching is off. Locally, cf dev connects straight to the dev branch instead, using the
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE variable in .env.
			HYPERDRIVE: bindings.hyperdrive({
				id: "ba53b1be187a425aa734ce8a29f6931c",
			}),
			// The retailer's own database: a separate Neon project, for a company on the enterprise tier.
			// The tenants table says which company uses it (src/tenant-router.ts). Same role, same
			// migrations and caching off, like the shared one. Every binding here must also be in
			// scripts/tenant-databases.ts, so its migrations are never forgotten.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({
				id: "1149aed5141e487fbe809b24da3a568d",
			}),
			// Workers AI, which runs the embeddings model (src/embed.ts). It has no local version, so
			// cf dev calls the real one, with your Cloudflare login. The tests never call it.
			AI: bindings.ai(),
			// Which embedder makes the numbers: the real model, or the one for tests (src/embeddings.ts).
			EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
		},
	},
}));
