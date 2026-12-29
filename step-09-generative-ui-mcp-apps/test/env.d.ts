// The extra binding vitest.config.ts adds for tests only.
import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** The owner role on this run's Neon branch. Empty when .env.test isn't set up. */
      TEST_OWNER_URL: string;
      /** The same role on the retailer's own database. */
      TEST_RETAILER_OWNER_URL: string;
    }
  }
}

