import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ALWAYS_BLOCKED_CATEGORIES } from "@ascend/shared";
import { CATEGORY_RULESETS } from "./src/categories.js";
import { buildCategory } from "./scripts/rulesets.js";

/**
 * Builds the unpacked extension into `dist/`: the bundled service worker, the
 * pages a Hard Block and a Soft Block redirect to, the manifest and the
 * notification icon beside them, and one static ruleset per Always-Blocked
 * category (issue #17), compiled from its vendored list with no network, with
 * the notices crediting those lists. Load `packages/extension/dist` with "Load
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
await copyFile(path.join(root, "icon-128.png"), path.join(dist, "icon-128.png"));
await copyFile(path.join(root, "blocked.html"), path.join(dist, "blocked.html"));
await copyFile(path.join(root, "challenge.html"), path.join(dist, "challenge.html"));
await copyFile(path.join(root, "THIRD_PARTY_NOTICES.md"), path.join(dist, "THIRD_PARTY_NOTICES.md"));
await mkdir(path.join(dist, "rulesets"), { recursive: true });
for (const category of ALWAYS_BLOCKED_CATEGORIES) {
  const id = CATEGORY_RULESETS[category];
  const compiled = await buildCategory(root, category);
  await writeFile(path.join(dist, "rulesets", `${id}.json`), JSON.stringify(compiled.rules), "utf8");
  console.log(`Ruleset ${id}: ${compiled.rulesetHostnames} hostnames in ${compiled.rules.length} rules`);
}
console.log(`Extension built into ${dist}`);
