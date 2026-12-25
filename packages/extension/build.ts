import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";

/**
 * Builds the unpacked extension into `dist/`: the bundled service worker, the
 * pages a Hard Block and a Soft Block redirect to, the side panel, and the manifest and the
 * notification icon beside them. Load `packages/extension/dist` with "Load
 * unpacked" in Chrome or Edge; the manifest's fixed `key` gives it the same ID
 * in both.
 */

const root = import.meta.dirname;
const dist = path.join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
const result = await Bun.build({
  entrypoints: [
    path.join(root, "src", "background.ts"),
    path.join(root, "src", "blocked.ts"),
    path.join(root, "src", "challenge.ts"),
    path.join(root, "src", "panel.ts"),
  ],
  outdir: dist,
  target: "browser",
  format: "esm",
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await copyFile(path.join(root, "manifest.json"), path.join(dist, "manifest.json"));
for (const size of [16, 48, 128]) {
  await copyFile(path.join(root, `icon-${size}.png`), path.join(dist, `icon-${size}.png`));
}
await copyFile(path.join(root, "blocked.html"), path.join(dist, "blocked.html"));
await copyFile(path.join(root, "challenge.html"), path.join(dist, "challenge.html"));
await copyFile(path.join(root, "panel.html"), path.join(dist, "panel.html"));
console.log(`Extension built into ${dist}`);
