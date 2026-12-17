import { readFile } from "node:fs/promises";
import path from "node:path";
import { categoryHosts, compileCategoryRuleset, parseExclusions, parseHostsFile } from "../src/categories.js";
import type { DnrRule } from "../src/rules.js";

/**
 * Reads a category's vendored list and compiles it into its static ruleset
 * (issue #17, ADR-0033). `build.ts` calls this on every build, with no
 * network: the list is a pinned snapshot committed under
 * `rulesets/<category>/`, so every build is reproducible and a list update is
 * a reviewable diff. `scripts/update-adult-list.ts` is the only thing that
 * fetches, and only when run by hand.
 *
 * Each category directory holds:
 *
 * - `hosts`, the upstream file exactly as fetched;
 * - `exclude.txt`, the reviewed hostnames the build drops;
 * - `source.json`, where the snapshot came from (`CategorySource`).
 */

/** What `rulesets/<category>/source.json` records. */
export interface CategorySource {
  category: string;
  name: string;
  homepage: string;
  /** The upstream release tag the snapshot was fetched at; never a branch. */
  tag: string;
  released: string;
  url: string;
  license: string;
  /** SHA-256 of `hosts` with line endings normalised to LF, so a CRLF checkout still matches. */
  sha256: string;
  /** Hostnames the upstream file lists, after parsing. */
  hostnames: number;
  /** Hostnames left in the ruleset after exclusions and subdomain folding. */
  rulesetHostnames: number;
  /** Rules the ruleset compiles to. */
  rules: number;
}

/** A compiled category: its rules and the numbers `source.json` records. */
export interface CompiledCategory {
  rules: DnrRule[];
  sha256: string;
  hostnames: number;
  rulesetHostnames: number;
}

/** The hash `source.json` records: of the text with CRLF read as LF. */
export function snapshotHash(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

/** Compiles a hosts file and an exclusion file's text into a category's ruleset. */
export function compileCategory(category: string, hostsText: string, excludeText: string): CompiledCategory {
  const listed = parseHostsFile(hostsText);
  const hosts = categoryHosts(listed, parseExclusions(excludeText));
  return {
    rules: compileCategoryRuleset(category, hosts),
    sha256: snapshotHash(hostsText),
    hostnames: listed.length,
    rulesetHostnames: hosts.length,
  };
}

/** The directory a category's vendored files live in. */
export function categoryDir(root: string, category: string): string {
  return path.join(root, "rulesets", category);
}

/** Reads `source.json`, refusing one that lacks the fields the build relies on. */
export async function readCategorySource(root: string, category: string): Promise<CategorySource> {
  const parsed = JSON.parse(await readFile(path.join(categoryDir(root, category), "source.json"), "utf8")) as unknown;
  const source = parsed as Partial<CategorySource>;
  if (typeof source.sha256 !== "string" || typeof source.tag !== "string" || typeof source.rules !== "number") {
    throw new Error(`rulesets/${category}/source.json is missing sha256, tag or rules`);
  }
  return source as CategorySource;
}

/**
 * Compiles the vendored list of one category, and fails the build if the
 * snapshot is not the one `source.json` records: a hand edit to `hosts`, or a
 * truncated copy, must not ship silently.
 */
export async function buildCategory(root: string, category: string): Promise<CompiledCategory> {
  const dir = categoryDir(root, category);
  const source = await readCategorySource(root, category);
  const compiled = compileCategory(
    category,
    await readFile(path.join(dir, "hosts"), "utf8"),
    await readFile(path.join(dir, "exclude.txt"), "utf8"),
  );
  if (compiled.sha256 !== source.sha256) {
    throw new Error(
      `rulesets/${category}/hosts does not match source.json (sha256 ${compiled.sha256}, expected ${source.sha256}). ` +
        "Run scripts/update-adult-list.ts rather than editing the snapshot.",
    );
  }
  return compiled;
}
