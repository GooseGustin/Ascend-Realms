import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";

/**
 * Packages the built extension for the Chrome Web Store and Edge Add-ons
 * (issue #165): one zip of `dist/` named for the manifest's version, in
 * `dist-store/`.
 *
 *   bun run package:extension      builds, then zips, with `key` removed
 *   bun run package:extension --keep-key   zips the manifest exactly as it is
 *
 * The manifest's `key` pins the ID of an unpacked build. A store assigns its own
 * key to the listing it creates, so the default removes ours from the zip; see
 * `docs/install.md` ("The extension's ID") for what to do with the ID the store
 * then reports. `--keep-key` is for trying whether a store honours ours.
 */
const root = path.resolve(import.meta.dirname, "..", "..", "extension");
const dist = path.join(root, "dist");
const keepKey = process.argv.includes("--keep-key");

const build = Bun.spawn([process.execPath, "run", "build.ts"], { cwd: root, stdout: "inherit", stderr: "inherit" });
if ((await build.exited) !== 0) throw new Error("The extension build failed");

async function files(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await files(full)));
    else found.push(full);
  }
  return found.sort();
}

const entries: Record<string, Uint8Array> = {};
for (const file of await files(dist)) {
  const name = path.relative(dist, file).split(path.sep).join("/");
  if (name === "manifest.json" && !keepKey) {
    const manifest = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    delete manifest.key;
    entries[name] = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
  } else {
    entries[name] = new Uint8Array(await readFile(file));
  }
}

const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8")) as { version: string };
const outDir = path.join(root, "dist-store");
await mkdir(outDir, { recursive: true });
const out = path.join(outDir, `ascend-realms-extension-${manifest.version}.zip`);
await Bun.write(out, zipSync(entries, { level: 9 }));
console.log(`Packaged ${Object.keys(entries).length} files into ${out}${keepKey ? " (key kept)" : " (key removed)"}`);
