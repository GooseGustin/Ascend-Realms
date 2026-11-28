import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";

/**
 * Builds the unpacked extension into `dist/`: the bundled service worker, with
 * the manifest and the notification icon beside it. Load
 * `packages/extension/dist` with "Load unpacked" in Chrome or Edge; the
 * manifest's fixed `key` gives it the same ID in both.
 */

const root = import.meta.dirname;
const dist = path.join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
const result = await Bun.build({
  entrypoints: [path.join(root, "src", "background.ts")],
  outdir: dist,
  target: "browser",
  format: "esm",
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await copyFile(path.join(root, "manifest.json"), path.join(dist, "manifest.json"));
await copyFile(path.join(root, "icon-128.png"), path.join(dist, "icon-128.png"));
console.log(`Extension built into ${dist}`);
