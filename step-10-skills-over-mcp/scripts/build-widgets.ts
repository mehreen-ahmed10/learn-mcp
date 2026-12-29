// Builds the widgets: each widgets/<name>.html, with its React code, styles and libraries, becomes
// ONE file in widgets/dist/. The app that shows a widget keeps it in a locked box (a sandboxed
// iframe) that may not download anything, so the file has to bring everything with it.
//
//   npm run build:widgets
//
// It also runs by itself before npm run dev, npm test and npm run deploy (the "pre" scripts in
// package.json). Running cf deploy directly skips it: use npm run deploy, and add options after --.

import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const WIDGETS = join(import.meta.dirname, "..", "widgets");
const OUT = join(WIDGETS, "dist");

const pages = readdirSync(WIDGETS).filter((file) => file.endsWith(".html"));
if (pages.length === 0) throw new Error("No .html file in widgets/, so there is nothing to build.");

// Start empty, so a widget that was renamed or removed doesn't stay behind.
rmSync(OUT, { recursive: true, force: true });

// One build for each widget: a single file can't share code with another one.
for (const page of pages) {
  await build({
    configFile: false, // vite.config.ts is for the Worker
    root: WIDGETS,
    logLevel: "warn",
    plugins: [viteSingleFile()],
    build: { outDir: OUT, emptyOutDir: false, rollupOptions: { input: join(WIDGETS, page) } },
  });

  const html = readFileSync(join(OUT, page), "utf8");
  // Anything still loaded from outside would be blocked in the chat, and the widget would stay blank.
  const outside = html.match(/<script\b[^>]*\ssrc=[^>]*>|<link\b[^>]*\shref=[^>]*>/i);
  if (outside) throw new Error(`${page} still loads a file from outside: ${outside[0]}`);
  console.log(`Built widgets/dist/${page}: ${kb(Buffer.byteLength(html))} KB (${kb(gzipSync(html).length)} KB compressed)`);
}

function kb(bytes: number): number {
  return Math.round(bytes / 1000);
}
