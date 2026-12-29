import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf dev, cf build and cf deploy hand the build to Vite. The Cloudflare plugin (2.x)
// reads the Worker's settings and bindings from cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflare()],
  // Port 8787, as in earlier steps, so BETTER_AUTH_URL in .dev.vars matches.
  server: { port: 8787, strictPort: true },
});
