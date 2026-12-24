import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The live URL of this Worker. Local development and tests use localhost instead (see below).
const LIVE_URL = "https://learn-mcp-step-07.mehreen-builds.workers.dev";

// mode is "production" for cf build and cf deploy, "development" for cf dev and "test" for Vitest.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-07",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-23",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// D1 database for sign-in data only (users, sessions, companies, registered apps).
			// The id of learn-mcp-step-07-auth in your Cloudflare account. Business data is in Neon (HYPERDRIVE).
			AUTH_DB: bindings.d1({
				id: "ec1912b4-1496-4d66-9f69-471043f17496",
			}),
			// This server's public origin: Better Auth builds its URLs and the token audience from it.
			BETTER_AUTH_URL: bindings.text(mode === "production" ? LIVE_URL : "http://localhost:8787"),
			// Signs cookies and OAuth state. Set it with `cf workers secrets update`, run by
			// you in your own terminal, and in .dev.vars for local work. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Copies of each company's settings, so they aren't read from Neon on every call. The key
			// starts with the company (tenantKey in src/tenant.ts). The id of learn-mcp-step-07-cache.
			COMPANY_CACHE: bindings.kv({
				id: "c31d1bc972c34a2b809d6ace7214b7da",
			}),
			// The business database, reached through Hyperdrive: a pool of open connections to the
			// step-07 Neon branch, as the stockroom_connector role. The password is stored in the
			// Hyperdrive config at Cloudflare, so this Worker holds no connection string. Its query
			// caching is off. Locally, cf dev connects straight to the dev branch instead, using the
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE variable in .env.
			HYPERDRIVE: bindings.hyperdrive({
				id: "1dd450c19a8243f89e1ad7c912693535",
			}),
			// The retailer's own database: a separate Neon project, for a company on the enterprise tier.
			// The tenants table says which company uses it (src/tenant-router.ts). Same role, same
			// migrations and caching off, like the shared one. Every binding here must also be in
			// scripts/tenant-databases.ts, so its migrations are never forgotten.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({
				id: "e41f78f53ca442049f7f48147054203b",
			}),
		},
	},
}));
