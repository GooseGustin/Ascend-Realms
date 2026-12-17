import type { Database } from "bun:sqlite";
import type { AlwaysBlockedList, PendingRemoval } from "@ascend/shared";
import { BLOCKLIST_PATH, normaliseHost, PENDING_REMOVAL_MS } from "@ascend/shared";
import { parseFrontmatter, replaceFrontmatterEntry } from "./frontmatter.js";
import { type OperationContext, OperationError, saveNoteAndIndex } from "./operations.js";
import { type LockContext, passphraseStatus, verifyPassphrase } from "./passphrase.js";
import { readTextIfExists } from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";
import { withFileLock } from "./write-lock.js";

/**
 * The Always-Blocked List (issues #15 and #16, ADR-0032): sites blocked at
 * all times, in or out of a Dungeon, which no Preset or Realm allowlist
 * reopens.
 *
 * `Core/Blocklist.md` holds the list as the user wrote it, but the file is a
 * request, not a command. The Service keeps the list it last enforced in
 * SQLite (`009_always_blocked.sql`) and compares the file against it after
 * every rescan. A site the file adds is enforced at once. A site the file no
 * longer lists stays enforced and becomes a Pending Removal
 * (`010_pending_removals.sql`): it waits for the Lock Passphrase, and then 24
 * hours, before it stops being blocked. A removal asked for in Focus settings
 * takes the passphrase up front, so its 24 hours start at once.
 *
 * This module only keeps the list. Telling the extensions about a change is
 * `blocking.ts`'s job, since the rules they enforce are this list and the
 * Dungeon's together.
 */

/** What the list needs: the cache, the Lock Passphrase's store and a clock. */
export interface AlwaysBlockedContext extends LockContext {
  database: Database;
  now?: (() => number) | undefined;
}

function clock(context: AlwaysBlockedContext): number {
  return (context.now ?? Date.now)();
}

/** The sites the Service enforces now, sorted. Pending Removals are still among them. */
export function enforcedSites(database: Database): string[] {
  const rows = database
    .query("SELECT entry FROM always_blocked WHERE kind = 'site' ORDER BY entry")
    .all() as Array<{ entry: string }>;
  return rows.map((row) => row.entry);
}

/** Every site on its way off the list, sorted by entry. */
export function pendingRemovals(database: Database): PendingRemoval[] {
  const rows = database
    .query(
      "SELECT entry, requested_at, effective_at FROM pending_removals WHERE kind = 'site' ORDER BY entry",
    )
    .all() as Array<{ entry: string; requested_at: number; effective_at: number | null }>;
  return rows.map((row) => ({
    kind: "site",
    entry: row.entry,
    requestedAt: row.requested_at,
    ...(row.effective_at != null ? { effectiveAt: row.effective_at } : {}),
  }));
}

function pendingRemoval(database: Database, site: string): PendingRemoval | undefined {
  return pendingRemovals(database).find((removal) => removal.entry === site);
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

function dropPending(database: Database, site: string): void {
  database.query("DELETE FROM pending_removals WHERE kind = 'site' AND entry = ?").run(site);
}

/**
 * Compares the file, as the index has it, against the enforced list:
 *
 * - every site the file adds is enforced at once;
 * - an enforced site the file no longer lists becomes a Pending Removal that
 *   awaits the Lock Passphrase, so deleting a line never unblocks anything;
 * - a Pending Removal whose site the file lists again is dropped, since
 *   writing the line back is the user taking the removal back.
 *
 * Returns the sites newly enforced, so the caller knows whether the
 * extensions need telling; nothing else here changes what is blocked.
 *
 * With an empty cache this rebuilds the list from the file, which is how a
 * lost database recovers (ADR-0032's accepted hole).
 */
export function syncAlwaysBlocked(context: AlwaysBlockedContext): string[] {
  const inFile = fileSites(context.database);
  const added = enforce(context, inFile);
  const listed = new Set(inFile);
  const now = clock(context);
  const awaitPassphrase = context.database.query(
    "INSERT OR IGNORE INTO pending_removals(kind, entry, requested_at, effective_at) VALUES ('site', ?, ?, NULL)",
  );
  context.database.transaction(() => {
    for (const site of inFile) dropPending(context.database, site);
    for (const site of enforcedSites(context.database)) {
      if (!listed.has(site)) awaitPassphrase.run(site, now);
    }
  })();
  return added;
}

/**
 * Stops enforcing every Pending Removal whose 24 hours have passed. Run on
 * the Service clock. Returns the sites unblocked, so the caller knows whether
 * the extensions need telling.
 */
export function applyDueRemovals(context: AlwaysBlockedContext): string[] {
  const due = context.database
    .query(
      "SELECT entry FROM pending_removals WHERE kind = 'site' AND effective_at IS NOT NULL AND effective_at <= ? ORDER BY entry",
    )
    .all(clock(context)) as Array<{ entry: string }>;
  if (due.length === 0) return [];
  context.database.transaction(() => {
    for (const { entry } of due) {
      context.database.query("DELETE FROM always_blocked WHERE kind = 'site' AND entry = ?").run(entry);
      dropPending(context.database, entry);
    }
  })();
  return due.map((row) => row.entry);
}

/** The list as the Focus settings page shows it. */
export async function alwaysBlockedList(context: AlwaysBlockedContext): Promise<AlwaysBlockedList> {
  return {
    sites: enforcedSites(context.database),
    pending: pendingRemovals(context.database),
    passphrase: await passphraseStatus(context),
  };
}

function siteArgument(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new OperationError("invalid_payload", '"site" must be a non-empty string');
  }
  const site = normaliseHost(raw);
  if (!site) throw new OperationError("invalid_site", `"${raw.trim()}" is not a site`, 400, { field: "site" });
  return site;
}

/**
 * Rewrites the `sites:` list of `Core/Blocklist.md` under the file lock.
 * `change` answers the next list, or `undefined` to leave the file alone.
 * Other keys, the categories the user wrote among them, are kept untouched.
 */
async function editFileSites(
  context: OperationContext,
  change: (listed: unknown[]) => unknown[] | undefined,
): Promise<void> {
  const file = (await resolveVaultNote(context.vault, BLOCKLIST_PATH)).absolute;
  await withFileLock(file, async () => {
    // HANDOFF.md §8 trap 14: only a missing file reads as empty; any other
    // read failure aborts rather than writing over the user's list.
    const content = (await readTextIfExists(file)) ?? "";
    const frontmatter = parseFrontmatter(content).frontmatter;
    const next = change(Array.isArray(frontmatter.sites) ? frontmatter.sites : []);
    if (!next) return;
    let written = replaceFrontmatterEntry(content, "sites", next);
    if (!("categories" in frontmatter)) written = replaceFrontmatterEntry(written, "categories", []);
    await saveNoteAndIndex(context, BLOCKLIST_PATH, written);
  });
}

/** Writes a site into the file unless it is listed already. */
function writeSiteBack(context: OperationContext, site: string): Promise<void> {
  return editFileSites(context, (listed) => (sitesFrom(listed).includes(site) ? undefined : [...listed, site]));
}

/**
 * Adds one site: written to `Core/Blocklist.md` first, then enforced. The
 * file comes first so a failed write leaves nothing enforced that the vault
 * does not record. A site already in the file is not written again; one the
 * Service enforces but the file lost is put back, and its Pending Removal is
 * dropped, since adding it is the user saying it belongs there.
 *
 * Returns the sites newly enforced: `[site]`, or none when it already was.
 */
export async function addAlwaysBlockedSite(
  context: OperationContext & AlwaysBlockedContext,
  raw: unknown,
): Promise<string[]> {
  const site = siteArgument(raw);
  await writeSiteBack(context, site);
  const added = enforce(context, [site]);
  dropPending(context.database, site);
  return added;
}

/**
 * Asks for a site to come off the list. The Lock Passphrase is checked
 * first, so a wrong one changes nothing, not even the file. The line is then
 * taken out of `Core/Blocklist.md` and the Pending Removal is queued for 24
 * hours from now; the site stays enforced until then.
 *
 * A site a hand edit already took out of the file has a Pending Removal
 * awaiting the passphrase: this authorises it, and its 24 hours start now. A
 * removal already authorised keeps the time it has, so asking twice never
 * moves it.
 */
export async function removeAlwaysBlockedSite(
  context: OperationContext & AlwaysBlockedContext,
  raw: unknown,
  passphrase: unknown,
): Promise<void> {
  const site = siteArgument(raw);
  if (!enforcedSites(context.database).includes(site)) {
    throw new OperationError("not_blocked", `${site} is not on the Always-Blocked List`, 404, { field: "site" });
  }
  await verifyPassphrase(context, passphrase);
  const existing = pendingRemoval(context.database, site);
  if (existing?.effectiveAt !== undefined) return;

  // The file is written before the removal is queued, so a failed write
  // queues nothing. A rescan landing in between sees the line gone and queues
  // the removal as awaiting the passphrase; the upsert below then authorises it.
  await editFileSites(context, (listed) => {
    const kept = listed.filter((item) => !(typeof item === "string" && normaliseHost(item) === site));
    return kept.length === listed.length ? undefined : kept;
  });
  const now = clock(context);
  context.database
    .query(
      `INSERT INTO pending_removals(kind, entry, requested_at, effective_at) VALUES ('site', ?, ?, ?)
       ON CONFLICT(kind, entry) DO UPDATE SET effective_at = excluded.effective_at`,
    )
    .run(site, now, now + PENDING_REMOVAL_MS);
}

/**
 * Takes a Pending Removal back: the site is written into `Core/Blocklist.md`
 * again and the removal is dropped. It needs no passphrase, since it only
 * keeps blocked what is blocked already.
 */
export async function cancelPendingRemoval(
  context: OperationContext & AlwaysBlockedContext,
  raw: unknown,
): Promise<void> {
  const site = siteArgument(raw);
  if (!pendingRemoval(context.database, site)) {
    throw new OperationError("not_pending", `${site} has no Pending Removal`, 404, { field: "site" });
  }
  await writeSiteBack(context, site);
  dropPending(context.database, site);
}
