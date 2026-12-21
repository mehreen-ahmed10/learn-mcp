import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using this step's cloudflare.config.ts.
export default defineConfig(async () => {
  // The same SQL files that build the real auth database, read here in Node.js and applied
  // to the test database by test/apply-migrations.ts before the tests run.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // A fixed value for tests only. The real secret is never in the repo.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The first test in each file loads the whole Worker, Better Auth included, unbundled,
      // and signs a user in. That takes 5 to 10 seconds, more than Vitest's default 5.
      testTimeout: 30_000,
    },
  };
});
