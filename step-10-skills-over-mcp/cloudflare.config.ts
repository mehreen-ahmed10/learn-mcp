import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The live URL of this Worker. Local development and tests use localhost instead (see below).
const LIVE_URL = "https://learn-mcp-step-10.mehreen-builds.workers.dev";

// mode is "production" for cf build and cf deploy, "development" for cf dev and "test" for Vitest.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-10",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-29",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// D1 database for sign-in data only (users, sessions, companies, registered apps).
			// The id of learn-mcp-step-10-auth in your Cloudflare account. Business data is in Neon (HYPERDRIVE).
			AUTH_DB: bindings.d1({
				id: "81e78c3c-e095-442e-b2ff-0a0a25aae027",
			}),
			// This server's public origin: Better Auth builds its URLs and the token audience from it.
			BETTER_AUTH_URL: bindings.text(mode === "production" ? LIVE_URL : "http://localhost:8787"),
			// Signs cookies and OAuth state. Set it with `cf workers secrets update`, run by
			// you in your own terminal, and in .dev.vars for local work. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Copies of each company's settings, so they aren't read from Neon on every call. The key
			// starts with the company (tenantKey in src/tenant.ts). The id of learn-mcp-step-10-cache.
			COMPANY_CACHE: bindings.kv({
				id: "86395bedacf944afabe076b94f0457c5",
			}),
			// The business database, reached through Hyperdrive: a pool of open connections to the
			// step-10 Neon branch, as the stockroom_connector role. The password is stored in the
			// Hyperdrive config at Cloudflare, so this Worker holds no connection string. Its query
			// caching is off. Locally, cf dev connects straight to the dev branch instead, using the
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE variable in .env.
			HYPERDRIVE: bindings.hyperdrive({
				id: "74620f61324346d1a139717065f6f979",
			}),
			// The retailer's own database: a separate Neon project, for a company on the enterprise tier.
			// The tenants table says which company uses it (src/tenant-router.ts). Same role, same
			// migrations and caching off, like the shared one. Every binding here must also be in
			// scripts/tenant-databases.ts, so its migrations are never forgotten.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({
				id: "1109a91694544a2f96a9064795d3c19d",
			}),
			// Workers AI, which runs the embeddings model (src/embed.ts). It has no local version, so
			// cf dev calls the real one, with your Cloudflare login. The tests never call it.
			AI: bindings.ai(),
			// Which embedder makes the numbers: the real model, or the one for tests (src/embeddings.ts).
			EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
		},
	},
}));
