import type { Database } from "bun:sqlite";
import type { AlwaysBlockedList } from "@ascend/shared";
import { BLOCKLIST_PATH, normaliseHost } from "@ascend/shared";
import { parseFrontmatter, replaceFrontmatterEntry } from "./frontmatter.js";
import { type OperationContext, OperationError, saveNoteAndIndex } from "./operations.js";
import { readTextIfExists } from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";
import { withFileLock } from "./write-lock.js";

/**
 * The Always-Blocked List (issue #15, ADR-0032): sites blocked at all times,
 * in or out of a Dungeon, which no Preset or Realm allowlist reopens.
 *
 * `Core/Blocklist.md` holds the list as the user wrote it, but the file is a
 * request, not a command. The Service keeps the list it last enforced in
 * SQLite (`009_always_blocked.sql`) and compares the file against it after
 * every rescan: a site the file adds is enforced at once, and a site the file
 * no longer lists stays enforced. Loosening the list needs the Lock
 * Passphrase and a 24-hour wait, which a later ticket adds as a Pending
 * Removal; until then nothing here ever deletes a row.
 *
 * This module only keeps the list. Telling the extensions about a change is
 * `blocking.ts`'s job, since the rules they enforce are this list and the
 * Dungeon's together.
 */

/** What the list needs: the cache, and a clock for when an entry was first enforced. */
export interface AlwaysBlockedContext {
  database: Database;
  now?: (() => number) | undefined;
}

function clock(context: AlwaysBlockedContext): number {
  return (context.now ?? Date.now)();
}

/** The sites the Service enforces now, sorted. */
export function enforcedSites(database: Database): string[] {
  const rows = database
    .query("SELECT entry FROM always_blocked WHERE kind = 'site' ORDER BY entry")
    .all() as Array<{ entry: string }>;
  return rows.map((row) => row.entry);
}

/**
 * Normalised hostnames from a frontmatter `sites:` value. An entry that is
 * not a hostname is skipped rather than refusing the file: Chrome rejects a
 * whole rule update over one bad domain, so a hand-typed mistake costs that
 * one line, never the list.
 */
function sitesFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const sites = new Set<string>();
  for (const item of value) {
    const host = typeof item === "string" ? normaliseHost(item) : undefined;
    if (host) sites.add(host);
  }
  return [...sites].sort();
}

/**
 * The sites `Core/Blocklist.md` lists, read from the index's copy of its
 * frontmatter, as the Presets are: the note is truth, the index makes it
 * queryable, and a hand edit shows up after the next rescan.
 */
export function fileSites(database: Database): string[] {
  const row = database
    .query("SELECT frontmatter_json FROM notes WHERE path = ?")
    .get(BLOCKLIST_PATH) as { frontmatter_json?: string | null } | null;
  if (!row?.frontmatter_json) return [];
  try {
    return sitesFrom((JSON.parse(row.frontmatter_json) as { sites?: unknown } | null)?.sites);
  } catch {
    return [];
  }
}

function enforce(context: AlwaysBlockedContext, sites: readonly string[]): string[] {
  const insert = context.database.query(
    "INSERT OR IGNORE INTO always_blocked(kind, entry, added_at) VALUES ('site', ?, ?)",
  );
  const now = clock(context);
  const added: string[] = [];
  context.database.transaction(() => {
    for (const site of sites) {
      if (insert.run(site, now).changes > 0) added.push(site);
    }
  })();
  return added;
}

/**
 * Compares the file, as the index has it, against the enforced list and
 * enforces every site the file adds. A site the file dropped is left alone:
 * deleting a line is not how the list loosens. Returns the sites newly
 * enforced, so the caller knows whether the extensions need telling.
 *
 * With an empty cache this rebuilds the list from the file, which is how a
 * lost database recovers (ADR-0032's accepted hole).
 */
export function syncAlwaysBlocked(context: AlwaysBlockedContext): string[] {
  return enforce(context, fileSites(context.database));
}

/** The list as the Focus settings page shows it. */
export function alwaysBlockedList(database: Database): AlwaysBlockedList {
  const sites = enforcedSites(database);
  const inFile = new Set(fileSites(database));
  return { sites, removedFromFile: sites.filter((site) => !inFile.has(site)) };
}

/**
 * Adds one site: written to `Core/Blocklist.md` first, then enforced. The
 * file comes first so a failed write leaves nothing enforced that the vault
 * does not record. A site already in the file is not written again; one the
 * Service enforces but the file lost is put back, since adding it is the user
 * saying it belongs there.
 *
 * Returns the sites newly enforced: `[site]`, or none when it already was.
 */
export async function addAlwaysBlockedSite(
  context: OperationContext & AlwaysBlockedContext,
  raw: unknown,
): Promise<string[]> {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new OperationError("invalid_payload", '"site" must be a non-empty string');
  }
  const site = normaliseHost(raw);
  if (!site) throw new OperationError("invalid_site", `"${raw.trim()}" is not a site`, 400, { field: "site" });

  const file = (await resolveVaultNote(context.vault, BLOCKLIST_PATH)).absolute;
  await withFileLock(file, async () => {
    // HANDOFF.md §8 trap 14: only a missing file reads as empty; any other
    // read failure aborts rather than writing over the user's list.
    const content = (await readTextIfExists(file)) ?? "";
    const frontmatter = parseFrontmatter(content).frontmatter;
    const listed = Array.isArray(frontmatter.sites) ? frontmatter.sites : [];
    if (sitesFrom(listed).includes(site)) return;
    let next = replaceFrontmatterEntry(content, "sites", [...listed, site]);
    if (!("categories" in frontmatter)) next = replaceFrontmatterEntry(next, "categories", []);
    await saveNoteAndIndex(context, BLOCKLIST_PATH, next);
  });
  return enforce(context, [site]);
}
