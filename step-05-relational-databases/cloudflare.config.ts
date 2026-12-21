import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The live URL of this Worker. Local development and tests use localhost instead (see below).
const LIVE_URL = "https://learn-mcp-step-05.mehreen-builds.workers.dev";

// mode is "production" for cf build and cf deploy, "development" for cf dev and "test" for Vitest.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-05",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-21",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// Workers KV namespace for the notes: the id of learn-mcp-step-05-notes in your Cloudflare account.
			NOTES: bindings.kv({
				id: "c746e3d8c8484844be0bf3e640f02a28",
			}),
			// D1 database for sign-in data only (users, sessions, companies, registered apps).
			// The id of learn-mcp-step-05-auth in your Cloudflare account. Notes stay in KV.
			AUTH_DB: bindings.d1({
				id: "4c985423-796e-4b4f-92c2-3bd970e7a1d8",
			}),
			// This server's public origin: Better Auth builds its URLs and the token audience from it.
			BETTER_AUTH_URL: bindings.text(mode === "production" ? LIVE_URL : "http://localhost:8787"),
			// Signs cookies and OAuth state. Set it with `cf workers secrets update`, run by
			// you in your own terminal, and in .dev.vars for local work. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The business database: the connection string of a Neon branch (step-05 when deployed,
			// your dev branch in .dev.vars, a throwaway branch in tests). It holds a password, so it is
			// a secret: set it with `cf workers secrets update DATABASE_URL` in your own terminal.
			// Step 6 replaces it with Hyperdrive, so only src/db.ts reads it.
			DATABASE_URL: bindings.secret(),
		},
	},
}));
