import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint with the cf-worker attribute lets TypeScript infer the Worker's
// exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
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
		},
	},
});
