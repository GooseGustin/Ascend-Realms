import type { Database } from "bun:sqlite";
import type { AlwaysBlockedKind, AlwaysBlockedList, PendingRemoval } from "@ascend/shared";
import { BLOCKLIST_PATH, isAlwaysBlockedCategory, normaliseHost, PENDING_REMOVAL_MS } from "@ascend/shared";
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
 * Categories (issue #17) follow exactly the same rules as sites: an entry is
 * a `(kind, entry)` pair throughout, `categories:` in the file is compared
 * the way `sites:` is, and a category's removal is a Pending Removal like a
 * site's. Only the categories in `ALWAYS_BLOCKED_CATEGORIES` are kept, since
 * each one is a ruleset the extension bundles; any other name is ignored.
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

/** One entry of the list: a hostname, or a bundled category's name. */
interface Entry {
  kind: AlwaysBlockedKind;
  entry: string;
}

const KINDS: readonly AlwaysBlockedKind[] = ["site", "category"];

/** The frontmatter key each kind is written under in `Core/Blocklist.md`. */
const FILE_KEY: Readonly<Record<AlwaysBlockedKind, string>> = { site: "sites", category: "categories" };

function enforcedOf(database: Database, kind: AlwaysBlockedKind): string[] {
  const rows = database
    .query("SELECT entry FROM always_blocked WHERE kind = ? ORDER BY entry")
    .all(kind) as Array<{ entry: string }>;
  return rows.map((row) => row.entry);
}

/** The sites the Service enforces now, sorted. Pending Removals are still among them. */
export function enforcedSites(database: Database): string[] {
  return enforcedOf(database, "site");
}

/** The categories the Service enforces now, sorted. Pending Removals are still among them. */
export function enforcedCategories(database: Database): string[] {
  return enforcedOf(database, "category");
}

/** Every site and category on its way off the list, sorted by kind, then entry. */
export function pendingRemovals(database: Database): PendingRemoval[] {
  const rows = database
    .query(
      "SELECT kind, entry, requested_at, effective_at FROM pending_removals ORDER BY kind DESC, entry",
    )
    .all() as Array<{ kind: AlwaysBlockedKind; entry: string; requested_at: number; effective_at: number | null }>;
  return rows.map((row) => ({
    kind: row.kind,
    entry: row.entry,
    requestedAt: row.requested_at,
    ...(row.effective_at != null ? { effectiveAt: row.effective_at } : {}),
  }));
}

function pendingRemoval(database: Database, target: Entry): PendingRemoval | undefined {
  return pendingRemovals(database).find((removal) => removal.kind === target.kind && removal.entry === target.entry);
}

function entryLabel(target: Entry): string {
  return target.kind === "site" ? target.entry : `The ${target.entry} category`;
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

/** A category name as the file may spell it: `Adult` and ` adult ` are `adult`. */
function categoryName(value: string): string | undefined {
  const name = value.trim().toLowerCase();
  return isAlwaysBlockedCategory(name) ? name : undefined;
}

/**
 * The known categories in a frontmatter `categories:` value. A name the
 * extension has no ruleset for is skipped, like a malformed site: it costs
 * that one line, never the list.
 */
function categoriesFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names = new Set<string>();
  for (const item of value) {
    const name = typeof item === "string" ? categoryName(item) : undefined;
    if (name) names.add(name);
  }
  return [...names].sort();
}

/** Reads one kind's entries out of a frontmatter list, as the file wrote them. */
function entriesFrom(kind: AlwaysBlockedKind, value: unknown): string[] {
  return kind === "site" ? sitesFrom(value) : categoriesFrom(value);
}

/** The normalised form of one written list item, for matching it against an entry. */
function itemEntry(kind: AlwaysBlockedKind, item: unknown): string | undefined {
  if (typeof item !== "string") return undefined;
  return kind === "site" ? normaliseHost(item) : categoryName(item);
}

function fileFrontmatter(database: Database): Record<string, unknown> {
  const row = database
    .query("SELECT frontmatter_json FROM notes WHERE path = ?")
    .get(BLOCKLIST_PATH) as { frontmatter_json?: string | null } | null;
  if (!row?.frontmatter_json) return {};
  try {
    const parsed = JSON.parse(row.frontmatter_json) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The sites `Core/Blocklist.md` lists, read from the index's copy of its
 * frontmatter, as the Presets are: the note is truth, the index makes it
 * queryable, and a hand edit shows up after the next rescan.
 */
export function fileSites(database: Database): string[] {
  return sitesFrom(fileFrontmatter(database).sites);
}

/** The known categories `Core/Blocklist.md` lists, read as `fileSites` reads sites. */
export function fileCategories(database: Database): string[] {
  return categoriesFrom(fileFrontmatter(database).categories);
}

function enforce(context: AlwaysBlockedContext, entries: readonly Entry[]): string[] {
  const insert = context.database.query(
    "INSERT OR IGNORE INTO always_blocked(kind, entry, added_at) VALUES (?, ?, ?)",
  );
  const now = clock(context);
  const added: string[] = [];
  context.database.transaction(() => {
    for (const { kind, entry } of entries) {
      if (insert.run(kind, entry, now).changes > 0) added.push(entry);
    }
  })();
  return added;
}

function dropPending(database: Database, target: Entry): void {
  database.query("DELETE FROM pending_removals WHERE kind = ? AND entry = ?").run(target.kind, target.entry);
}

/**
 * Compares the file, as the index has it, against the enforced list, sites
 * and categories alike:
 *
 * - every entry the file adds is enforced at once;
 * - an enforced entry the file no longer lists becomes a Pending Removal
 *   that awaits the Lock Passphrase, so deleting a line never unblocks
 *   anything;
 * - a Pending Removal whose entry the file lists again is dropped, since
 *   writing the line back is the user taking the removal back.
 *
 * Returns the entries newly enforced, so the caller knows whether the
 * extensions need telling; nothing else here changes what is blocked.
 *
 * With an empty cache this rebuilds the list from the file, which is how a
 * lost database recovers (ADR-0032's accepted hole).
 */
export function syncAlwaysBlocked(context: AlwaysBlockedContext): string[] {
  const frontmatter = fileFrontmatter(context.database);
  const inFile = KINDS.flatMap((kind) =>
    entriesFrom(kind, frontmatter[FILE_KEY[kind]]).map((entry) => ({ kind, entry })),
  );
  const added = enforce(context, inFile);
  const listed = new Set(inFile.map(({ kind, entry }) => `${kind}:${entry}`));
  const now = clock(context);
  const awaitPassphrase = context.database.query(
    "INSERT OR IGNORE INTO pending_removals(kind, entry, requested_at, effective_at) VALUES (?, ?, ?, NULL)",
  );
  context.database.transaction(() => {
    for (const target of inFile) dropPending(context.database, target);
    for (const kind of KINDS) {
      for (const entry of enforcedOf(context.database, kind)) {
        if (!listed.has(`${kind}:${entry}`)) awaitPassphrase.run(kind, entry, now);
      }
    }
  })();
  return added;
}

/**
 * Stops enforcing every Pending Removal whose 24 hours have passed. Run on
 * the Service clock. Returns the entries unblocked, sites and categories
 * alike, so the caller knows whether the extensions need telling.
 */
export function applyDueRemovals(context: AlwaysBlockedContext): string[] {
  const due = context.database
    .query(
      "SELECT kind, entry FROM pending_removals WHERE effective_at IS NOT NULL AND effective_at <= ? ORDER BY kind DESC, entry",
    )
    .all(clock(context)) as Entry[];
  if (due.length === 0) return [];
  context.database.transaction(() => {
    for (const target of due) {
      context.database
        .query("DELETE FROM always_blocked WHERE kind = ? AND entry = ?")
        .run(target.kind, target.entry);
      dropPending(context.database, target);
    }
  })();
  return due.map((row) => row.entry);
}

/** The list as the Focus settings page shows it. */
export async function alwaysBlockedList(context: AlwaysBlockedContext): Promise<AlwaysBlockedList> {
  return {
    sites: enforcedSites(context.database),
    categories: enforcedCategories(context.database),
    pending: pendingRemovals(context.database),
    passphrase: await passphraseStatus(context),
  };
}

/**
 * The entry a `blocklist.*` command names: `{ site }` or `{ category }`,
 * exactly one of them. A site is normalised to its hostname; a category
 * must be one the extension bundles a ruleset for.
 */
function entryArgument(payload: Record<string, unknown>): Entry {
  const { site, category } = payload;
  if (site !== undefined && category !== undefined) {
    throw new OperationError("invalid_payload", 'Give "site" or "category", not both');
  }
  if (category !== undefined) {
    if (typeof category !== "string" || !category.trim()) {
      throw new OperationError("invalid_payload", '"category" must be a non-empty string');
    }
    const name = categoryName(category);
    if (!name) {
      throw new OperationError("invalid_category", `"${category.trim()}" is not a category Ascend can block`, 400, {
        field: "category",
      });
    }
    return { kind: "category", entry: name };
  }
  if (typeof site !== "string" || !site.trim()) {
    throw new OperationError("invalid_payload", '"site" must be a non-empty string');
  }
  const host = normaliseHost(site);
  if (!host) throw new OperationError("invalid_site", `"${site.trim()}" is not a site`, 400, { field: "site" });
  return { kind: "site", entry: host };
}

/**
 * Rewrites one kind's list in `Core/Blocklist.md` (`sites:` or
 * `categories:`) under the file lock. `change` answers the next list, or
 * `undefined` to leave the file alone. Every other key is kept untouched,
 * and a missing `sites:` or `categories:` is written empty, so the file
 * always shows both.
 */
async function editFileList(
  context: OperationContext,
  kind: AlwaysBlockedKind,
  change: (listed: unknown[]) => unknown[] | undefined,
): Promise<void> {
  const file = (await resolveVaultNote(context.vault, BLOCKLIST_PATH)).absolute;
  await withFileLock(file, async () => {
    // HANDOFF.md §8 trap 14: only a missing file reads as empty; any other
    // read failure aborts rather than writing over the user's list.
    const content = (await readTextIfExists(file)) ?? "";
    const frontmatter = parseFrontmatter(content).frontmatter;
    const key = FILE_KEY[kind];
    const current = frontmatter[key];
    const next = change(Array.isArray(current) ? current : []);
    if (!next) return;
    let written = replaceFrontmatterEntry(content, key, next);
    for (const other of KINDS) {
      if (!(FILE_KEY[other] in frontmatter) && other !== kind) {
        written = replaceFrontmatterEntry(written, FILE_KEY[other], []);
      }
    }
    await saveNoteAndIndex(context, BLOCKLIST_PATH, written);
  });
}

/** Writes an entry into the file unless it is listed already. */
function writeEntryBack(context: OperationContext, target: Entry): Promise<void> {
  return editFileList(context, target.kind, (listed) =>
    entriesFrom(target.kind, listed).includes(target.entry) ? undefined : [...listed, target.entry],
  );
}

/**
 * Adds one site or category: written to `Core/Blocklist.md` first, then
 * enforced. The file comes first so a failed write leaves nothing enforced
 * that the vault does not record. An entry already in the file is not
 * written again; one the Service enforces but the file lost is put back,
 * and its Pending Removal is dropped, since adding it is the user saying it
 * belongs there.
 *
 * Returns the entries newly enforced: `[entry]`, or none when it already was.
 */
export async function addAlwaysBlocked(
  context: OperationContext & AlwaysBlockedContext,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const target = entryArgument(payload);
  await writeEntryBack(context, target);
  const added = enforce(context, [target]);
  dropPending(context.database, target);
  return added;
}

/**
 * Asks for a site or category to come off the list. The Lock Passphrase is
 * checked first, so a wrong one changes nothing, not even the file. The line
 * is then taken out of `Core/Blocklist.md` and the Pending Removal is queued
 * for 24 hours from now; the entry stays enforced until then. For a
 * category, that means its ruleset stays enabled in every browser.
 *
 * An entry a hand edit already took out of the file has a Pending Removal
 * awaiting the passphrase: this authorises it, and its 24 hours start now. A
 * removal already authorised keeps the time it has, so asking twice never
 * moves it.
 */
export async function removeAlwaysBlocked(
  context: OperationContext & AlwaysBlockedContext,
  payload: Record<string, unknown>,
): Promise<void> {
  const target = entryArgument(payload);
  if (!enforcedOf(context.database, target.kind).includes(target.entry)) {
    throw new OperationError("not_blocked", `${entryLabel(target)} is not on the Always-Blocked List`, 404, {
      field: target.kind,
    });
  }
  await verifyPassphrase(context, payload.passphrase);
  const existing = pendingRemoval(context.database, target);
  if (existing?.effectiveAt !== undefined) return;

  // The file is written before the removal is queued, so a failed write
  // queues nothing. A rescan landing in between sees the line gone and queues
  // the removal as awaiting the passphrase; the upsert below then authorises it.
  await editFileList(context, target.kind, (listed) => {
    const kept = listed.filter((item) => itemEntry(target.kind, item) !== target.entry);
    return kept.length === listed.length ? undefined : kept;
  });
  const now = clock(context);
  context.database
    .query(
      `INSERT INTO pending_removals(kind, entry, requested_at, effective_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(kind, entry) DO UPDATE SET effective_at = excluded.effective_at`,
    )
    .run(target.kind, target.entry, now, now + PENDING_REMOVAL_MS);
}

/**
 * Takes a Pending Removal back: the site or category is written into
 * `Core/Blocklist.md` again and the removal is dropped. It needs no
 * passphrase, since it only keeps blocked what is blocked already.
 */
export async function cancelPendingRemoval(
  context: OperationContext & AlwaysBlockedContext,
  payload: Record<string, unknown>,
): Promise<void> {
  const target = entryArgument(payload);
  if (!pendingRemoval(context.database, target)) {
    throw new OperationError("not_pending", `${entryLabel(target)} has no Pending Removal`, 404, { field: target.kind });
  }
  await writeEntryBack(context, target);
  dropPending(context.database, target);
}
