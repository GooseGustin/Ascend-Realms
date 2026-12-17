import { writeFile } from "node:fs/promises";
import path from "node:path";
import { categoryDir, compileCategory, readCategorySource } from "./rulesets.js";

/**
 * Updates the vendored `adult` list to a StevenBlack/hosts release (issue
 * #17, ADR-0033). Run by hand, never by the build:
 *
 *   bun run --cwd packages/extension update-adult-list <tag>
 *
 * It fetches `alternates/porn-only/hosts` at that release tag (never
 * `master`), refuses a list that shrank by more than `MAX_DROP` against the
 * current snapshot, since that is a broken or truncated upstream file rather
 * than a cleanup, and writes the snapshot and its `source.json`. Review the
 * diff before committing it: ADR-0033 asks for a check that no bare platform
 * hostname joined the list, because DNR blocks every subdomain of an entry.
 */

const MAX_DROP = 0.1;

const root = path.join(import.meta.dirname, "..");
const tag = process.argv[2];
if (!tag || !/^\d+\.\d+\.\d+$/.test(tag)) {
  console.error("Usage: update-adult-list <release tag, e.g. 3.16.137>");
  process.exit(1);
}

const url = `https://raw.githubusercontent.com/StevenBlack/hosts/${tag}/alternates/porn-only/hosts`;
const response = await fetch(url);
if (!response.ok) {
  console.error(`Fetching ${url} failed: ${response.status} ${response.statusText}`);
  process.exit(1);
}
const text = await response.text();
const dir = categoryDir(root, "adult");
const current = await readCategorySource(root, "adult");
const compiled = compileCategory("adult", text, await Bun.file(path.join(dir, "exclude.txt")).text());

if (current.hostnames > 0 && compiled.hostnames < current.hostnames * (1 - MAX_DROP)) {
  console.error(
    `Refusing ${tag}: ${compiled.hostnames} hostnames against ${current.hostnames} in ${current.tag}, ` +
      `a drop of more than ${MAX_DROP * 100}%. Check the upstream file.`,
  );
  process.exit(1);
}

const release = await fetch(`https://api.github.com/repos/StevenBlack/hosts/releases/tags/${tag}`);
const released = release.ok
  ? String(((await release.json()) as { published_at?: unknown }).published_at ?? "").slice(0, 10)
  : current.released;

await writeFile(path.join(dir, "hosts"), text, "utf8");
await writeFile(
  path.join(dir, "source.json"),
  `${JSON.stringify(
    {
      ...current,
      tag,
      released,
      url,
      sha256: compiled.sha256,
      hostnames: compiled.hostnames,
      rulesetHostnames: compiled.rulesetHostnames,
      rules: compiled.rules.length,
    },
    null,
    2,
  )}\n`,
  "utf8",
);
console.log(
  `adult: ${current.tag} -> ${tag}, ${compiled.hostnames} hostnames, ` +
    `${compiled.rulesetHostnames} in the ruleset, ${compiled.rules.length} rules`,
);
