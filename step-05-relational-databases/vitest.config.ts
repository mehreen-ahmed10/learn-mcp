import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { applyMigrations } from "./scripts/migrate.ts";
import { createTestBranch, readSettings } from "./test/neon-test-branch.ts";

// Runs the tests inside the real Workers runtime (workerd), using this step's cloudflare.config.ts.
export default defineConfig(async () => {
  // The same SQL files that build the real auth database, read here in Node.js and applied
  // to the test database by test/apply-migrations.ts before the tests run.
  const migrations = await readD1Migrations("./migrations");

  // The business database: a fresh Neon branch for this run, with every migration in
  // db/migrations/ applied, so the tests run real SQL against real Postgres.
  // test/global-setup.ts deletes the branch when the run ends.
  const settings = readSettings();
  let databaseUrl = "";
  if (settings) {
    const branch = await createTestBranch(settings);
    process.env.TEST_NEON_BRANCH_ID = branch.id; // for the clean-up in test/global-setup.ts
    console.log(`Test database: Neon branch ${branch.name}`);
    await applyMigrations(branch.connectionString, () => {});
    databaseUrl = branch.connectionString;
  }

  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // A fixed value for tests only. The real secret is never in the repo.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
            // Empty when .env.test isn't set up; test/db.test.ts then says what to do.
            DATABASE_URL: databaseUrl,
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      // The first test in each file loads the whole Worker, Better Auth included, unbundled,
      // and signs a user in. That takes 5 to 10 seconds, more than Vitest's default 5.
      testTimeout: 30_000,
    },
  };
});
