import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The live URL of this Worker. Local development and tests use localhost instead (see below).
const LIVE_URL = "https://learn-mcp-step-04.mehreen-builds.workers.dev";

// mode is "production" for cf build and cf deploy, "development" for cf dev and "test" for Vitest.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-04",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-19",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// Workers KV namespace for the notes: the id of learn-mcp-step-04-notes in your Cloudflare account.
			NOTES: bindings.kv({
				id: "2050dc7d165c43fabc9d95e445f22893",
			}),
			// D1 database for sign-in data only (users, sessions, companies, registered apps).
			// The id of learn-mcp-step-04-auth in your Cloudflare account. Notes stay in KV.
			AUTH_DB: bindings.d1({
				id: "76fa7623-7e9d-45ba-8a46-230a39cdae22",
			}),
			// This server's public origin: Better Auth builds its URLs and the token audience from it.
			BETTER_AUTH_URL: bindings.text(mode === "production" ? LIVE_URL : "http://localhost:8787"),
			// Signs cookies and OAuth state. Set it with `cf workers secrets update`, run by
			// you in your own terminal, and in .dev.vars for local work. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
