import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The live URL of this Worker. Local development and tests use localhost instead (see below).
const LIVE_URL = "https://learn-mcp-step-06.mehreen-builds.workers.dev";

// mode is "production" for cf build and cf deploy, "development" for cf dev and "test" for Vitest.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-06",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-22",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// D1 database for sign-in data only (users, sessions, companies, registered apps).
			// The id of learn-mcp-step-06-auth in your Cloudflare account. Business data is in Neon (DATABASE_URL).
			AUTH_DB: bindings.d1({
				id: "6016c29e-d498-4394-9a32-e6d1abddc17e",
			}),
			// This server's public origin: Better Auth builds its URLs and the token audience from it.
			BETTER_AUTH_URL: bindings.text(mode === "production" ? LIVE_URL : "http://localhost:8787"),
			// Signs cookies and OAuth state. Set it with `cf workers secrets update`, run by
			// you in your own terminal, and in .dev.vars for local work. Never commit it.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The business database: the connection string of a Neon branch (step-06 when deployed,
			// your dev branch in .dev.vars, a throwaway branch in tests). It holds a password, so it is
			// a secret: set it with `cf workers secrets update DATABASE_URL` in your own terminal.
			// Hyperdrive replaces it later in this step, so only src/db.ts reads it.
			DATABASE_URL: bindings.secret(),
		},
	},
}));
