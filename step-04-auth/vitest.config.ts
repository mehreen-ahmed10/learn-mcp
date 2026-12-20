import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using this step's cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});
