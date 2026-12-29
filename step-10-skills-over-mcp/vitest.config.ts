import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import pg from "pg";
import { defineConfig } from "vitest/config";
import { applyMigrations } from "./scripts/migrate.ts";
import { setConnectorPassword } from "./scripts/set-connector-password.ts";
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
  let ownerUrl = "";
  // Never your dev or production branch: with no test branch, this address answers nothing.
  let connectorUrl = "postgresql://nobody:nothing@localhost:1/none";
  // The retailer's own database. Live, it is a separate Neon project. Here it is a second, empty
  // database on the same branch, so a run needs only one. Neither can see the other's rows.
  let retailerOwnerUrl = "";
  let retailerConnectorUrl = connectorUrl;
  if (settings) {
    const branch = await createTestBranch(settings);
    process.env.TEST_NEON_BRANCH_ID = branch.id; // for the clean-up in test/global-setup.ts
    console.log(`Test database: Neon branch ${branch.name}`);
    await applyMigrations(branch.connectionString, () => {});
    ownerUrl = branch.connectionString;
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query("CREATE DATABASE retailer");
    await owner.end();
    const onRetailer = (url: string) => Object.assign(new URL(url), { pathname: "/retailer" }).href;
    retailerOwnerUrl = onRetailer(ownerUrl);
    await applyMigrations(retailerOwnerUrl, () => {});

    connectorUrl = await setConnectorPassword(ownerUrl);
    retailerConnectorUrl = onRetailer(connectorUrl);
  }
  // The server's HYPERDRIVE binding connects as the connector role, as it does when deployed.
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = connectorUrl;
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_RETAILER = retailerConnectorUrl;

  return {
    plugins: [
      cloudflareTest({
        config: true,
        // Nothing in a test may reach Cloudflare, so CI needs no login. The AI binding is the only
        // one that could, and the test embedder (EMBEDDER in cloudflare.config.ts) replaces it.
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // A fixed value for tests only. The real secret is never in the repo.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
            // Empty when .env.test isn't set up; test/db.test.ts then says what to do.
            TEST_OWNER_URL: ownerUrl,
            TEST_RETAILER_OWNER_URL: retailerOwnerUrl,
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
      hookTimeout: 30_000, // beforeAll signs people in and loads data over the internet
    },
  };
});
