// Copies the pdf.js web worker out of the installed `pdfjs-dist` package into
// `public/` so it can be served as a plain static file. We point pdf.js at this
// path (GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs") instead of letting
// the bundler try to emit the worker — that keeps the worker version locked to
// the installed package, works identically under Turbopack in dev and prod, and
// stays fully offline (same-origin file, no CDN).
//
// Runs automatically via the `predev` / `prebuild` npm scripts. The copied file
// is git-ignored and regenerated from node_modules on every install/build, so it
// can never drift from the pdfjs-dist version in package.json.
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Resolve the worker from the installed package (not a hard-coded path), so the
// version always matches whatever pdfjs-dist is installed.
const src = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
const destDir = join(root, "public");
const dest = join(destDir, "pdf.worker.min.mjs");

await mkdir(destDir, { recursive: true });
await copyFile(src, dest);
console.log(`[copy-pdf-worker] ${src} -> ${dest}`);
