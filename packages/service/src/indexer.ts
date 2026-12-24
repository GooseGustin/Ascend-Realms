import type { Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { IndexedCard, Note, Project, Realm, Task } from "@ascend/shared";
import {
  FENCE,
  WEEKDAYS,
  findCards,
  needsStartDate,
  parseTaskTokens,
  withAnchor,
  type IntervalUnit,
  type RecurrenceKind,
  type RecurrenceRule,
  type TaskSchedule,
  type Weekday,
} from "@ascend/shared";
import { locateFrontmatter } from "./frontmatter.js";
import {
  isRepeating,
  listMarkdownFiles,
  listRealms,
  parseFrontmatter,
  parseTaskLine,
  type ParsedTaskLine,
} from "./vault.js";
import { isReviewLogPath, parseReviewLog, REVIEW_LOG_FOLDER } from "./review-log.js";

/**
 * The indexer is the middle term in the pattern CLAUDE.md states: the note is
 * truth, an indexer makes it queryable, the UI reads the index. Nothing here is
 * a source of truth — every table it writes can be dropped and rebuilt from the
 * vault, which is what makes the rescan story safe.
 */

const MAX_TASK_LEVEL = 2;
const wikiLinkPattern = /\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g;
/** `^abc123` at the end of a line, which is how Obsidian marks a block. */
const blockIdPattern = /(?:^|\s)\^([A-Za-z0-9-]{1,64})\s*$/;

export interface IndexStats {
  notes: number;
  tasks: number;
  realms: number;
}

export interface ScanResult extends IndexStats {
  changed: number;
  removed: number;
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

export function slugify(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "realm"
  );
}

/**
 * Session notes and Review Log notes never contribute to the Task Pool: both
 * are logs the Service appends to, and a line in them records work rather
 * than asking for it.
 */
export function isExcludedFromPool(notePath: string): boolean {
  return notePath.startsWith("Core/Sessions/") || isReviewLogPath(notePath);
}

export function isDailyCopy(notePath: string): boolean {
  return notePath.startsWith("Core/Daily/");
}

/** `.realm.md` and friends are configuration, not notes. */
export function isDotfileNote(notePath: string): boolean {
  return notePath.split("/").some((segment) => segment.startsWith("."));
}

function realmIdForPath(notePath: string, realmIds: Map<string, string>): string | null {
  const head = notePath.split("/")[0] ?? "";
  return realmIds.get(head) ?? null;
}

/** An ATX H1: up to three spaces of indent, `# `, then text. `#tag` and `##` do not match. */
const H1 = /^ {0,3}#(?:[ \t]+(.*))?$/;

/**
 * A note's title: its first ATX H1 outside the frontmatter block and outside
 * fenced code, else the file name. A bare `startsWith("# ")` scan took a YAML
 * comment or a shell comment in a code block for the title. Fences follow the
 * Card indexer's rule: same character, at least as long, nothing after it.
 */
export function titleFor(content: string, notePath: string): string {
  const text = content.replace(/\r\n?/g, "\n");
  const bounds = locateFrontmatter(text);
  const lines = bounds ? bounds.lines.slice(bounds.closing + 1) : text.split("\n");
  let fence: { marker: string; length: number } | undefined;
  for (const raw of lines) {
    const line = raw.replace(/\n$/, "");
    const fenceMatch = FENCE.exec(line);
    const run = fenceMatch?.[1];
    if (fence) {
      if (
        run !== undefined &&
        run[0] === fence.marker &&
        run.length >= fence.length &&
        (fenceMatch?.[2] ?? "").trim() === ""
      ) {
        fence = undefined;
      }
      continue;
    }
    // A backtick fence's info string may not hold a backtick; that line is inline code.
    if (run !== undefined && !(run.startsWith("`") && (fenceMatch?.[2] ?? "").includes("`"))) {
      fence = { marker: run[0] ?? "`", length: run.length };
      continue;
    }
    const match = H1.exec(line);
    if (match) {
      // Closing hashes only count when set off by a space: `# C#` keeps its `#`.
      const heading = (match[1] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
      if (heading) return heading;
    }
  }
  return path.basename(notePath, ".md");
}

function tasksEnabled(frontmatter: Record<string, unknown>): boolean {
  return frontmatter.tasks !== false;
}

/**
 * `cards: false` turns a note's Cards off, as `tasks: false` does its Tasks: a
 * note that quotes the syntax, such as a page of Anki notes, must be able to
 * say it holds no Cards (ADR-0034).
 */
function cardsEnabled(frontmatter: Record<string, unknown>): boolean {
  return frontmatter.cards !== false;
}

function hashContent(content: string): string {
  return Bun.hash(content).toString(16);
}

// --------------------------------------------------------------------- write

function deleteNoteRows(database: Database, notePath: string): void {
  database.run("DELETE FROM tasks WHERE note_path = ?", [notePath]);
  database.run("DELETE FROM cards WHERE note_path = ?", [notePath]);
  database.run("DELETE FROM review_log WHERE log_path = ?", [notePath]);
  database.run("DELETE FROM blocks WHERE note_path = ?", [notePath]);
  database.run("DELETE FROM backlinks WHERE source_path = ?", [notePath]);
  database.run("DELETE FROM notes_fts WHERE path = ?", [notePath]);
  database.run("DELETE FROM notes WHERE path = ?", [notePath]);
}

export function forgetNote(database: Database, notePath: string): void {
  database.transaction(() => deleteNoteRows(database, notePath))();
}

function indexTaskLines(database: Database, notePath: string, content: string): number {
  if (isExcludedFromPool(notePath)) return 0;
  const role = isDailyCopy(notePath) ? "daily-copy" : "source";
  const lines = content.split(/\r?\n/);
  const ancestors: ParsedTaskLine[] = [];
  let count = 0;

  lines.forEach((line, offset) => {
    const parsed = parseTaskLine(line, offset + 1);
    if (!parsed) return;
    while (ancestors.length && parsed.indent <= (ancestors[ancestors.length - 1]?.indent ?? -1)) {
      ancestors.pop();
    }
    const parent = ancestors[ancestors.length - 1];
    // `parent_block_id` holds the parent's *identity*, which is its block id when
    // it has one and `path:line` when it does not — the same string `toTask`
    // gives that parent as its `id`. Storing only the block id dropped the link
    // for every task the user had not yet given a `^blockid`, which is most of
    // them, and left the UI unable to draw the nesting it had just parsed.
    const parentIdentity = parent ? (parent.blockId ?? `${notePath}:${parent.line}`) : null;
    const state = parsed.done ? "done" : parsed.deferred ? "deferred" : "open";
    // The time is recorded for every line, whatever note holds it, because the
    // grammar does not depend on the note. Whether it fires — today's Daily
    // Note, still open — is the scheduler's question, asked of this column.
    const tokens = parseTaskTokens(parsed.text);
    const rule = tokens.rule;
    database.run(
      `INSERT INTO tasks (block_id, note_path, parent_block_id, level, role, text, state, reminder_time, carried_count, line_no,
                          duration_min, planned_date, repeat_kind, repeat_weekdays, repeat_interval, repeat_unit, repeat_anchor, repeat_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        parsed.blockId ?? null,
        notePath,
        parentIdentity,
        Math.min(ancestors.length, MAX_TASK_LEVEL),
        role,
        parsed.text,
        state,
        tokens.time?.time ?? null,
        parsed.carried ?? 0,
        parsed.line,
        tokens.time?.durationMinutes ?? null,
        rule ? null : (tokens.date ?? null),
        rule?.kind ?? null,
        rule && rule.weekdays.length > 0 ? rule.weekdays.join(",") : null,
        rule?.interval ?? null,
        rule?.unit ?? null,
        rule ? (tokens.date ?? null) : null,
        // `@until` with no recurrence token means nothing, so it is not indexed.
        rule ? (tokens.until ?? null) : null,
      ],
    );
    ancestors.push(parsed);
    count += 1;
  });

  return count;
}

/**
 * Every line carrying a `^blockid`, which is what `[[note#^id]]` resolves
 * against. A block id attaches to any line — paragraph, list item, heading,
 * quote — so this cannot be read off the task index, which holds only some of
 * them.
 *
 * The id is stripped from the stored text: it is an address, not content, and
 * a preview that shows it is showing plumbing.
 */
function indexBlocks(database: Database, notePath: string, content: string): number {
  // Line numbers count the whole file, frontmatter included, exactly as
  // indexTaskLines counts them — the two must agree or a block id on a task
  // line would resolve to a different line than the task it belongs to.
  let count = 0;
  const seen = new Set<string>();
  content.split(/\r?\n/).forEach((line, index) => {
    const match = line.match(blockIdPattern);
    const id = match?.[1];
    if (!id || seen.has(id)) return;
    seen.add(id);
    database.run(
      "INSERT OR REPLACE INTO blocks (note_path, block_id, line_no, text) VALUES (?, ?, ?, ?)",
      [notePath, id, index + 1, line.slice(0, line.length - match[0].length).trim()],
    );
    count += 1;
  });
  return count;
}

/**
 * Every Card in one note (ADR-0034). Only notes inside a Realm other than Core
 * are searched: Cards are Realm-scoped, and Core holds Daily Notes, Sessions
 * and the Review Log, whose lines quote Cards rather than make them. Dotfile
 * notes never reach here; `listIndexableFiles` has already dropped them.
 *
 * Read-only by design. A Card with no `^blockid` stays without one until its
 * first Review writes it; assigning ids here would write to notes on every
 * scan, the unattended-write class of bug HANDOFF.md §8 records.
 */
function indexCards(
  database: Database,
  notePath: string,
  content: string,
  realmIds: Map<string, string>,
): void {
  const realm = notePath.split("/")[0] ?? "";
  if (realm === "Core" || !notePath.includes("/") || !realmIds.has(realm)) return;
  // Frontmatter is found the one way every reader must agree on, so a
  // `key: a :: b` entry is never a Card. Its lines still count toward line
  // numbers, as they do for Tasks.
  const bounds = locateFrontmatter(content.replace(/\r\n?/g, "\n"));
  const startIndex = bounds ? bounds.closing + 1 : 0;
  for (const card of findCards(content.split(/\r?\n/), startIndex)) {
    database.run(
      `INSERT OR REPLACE INTO cards (note_path, line_no, side, block_id, line_text, front, back, headings_json, ref_line)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        notePath,
        card.line,
        card.side,
        card.blockId ?? null,
        card.text,
        card.front,
        card.back,
        JSON.stringify(card.headings),
        card.refLine ?? null,
      ],
    );
  }
}

/**
 * The entries of one Review Log note (ADR-0034), so scheduling can replay the
 * log from the index without reading a file. Every other note is skipped.
 */
function indexReviewLog(database: Database, notePath: string, content: string): void {
  if (!isReviewLogPath(notePath)) return;
  parseReviewLog(notePath, content).forEach((entry, seq) => {
    database.run(
      `INSERT INTO review_log (log_path, seq, at, grade, side, note_path, block_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [notePath, seq, entry.at, entry.grade, entry.side, entry.notePath, entry.blockId],
    );
  });
}

function indexBacklinks(
  database: Database,
  notePath: string,
  content: string,
  byBasename: Map<string, string>,
): void {
  const seen = new Set<string>();
  for (const match of content.matchAll(wikiLinkPattern)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const fragment = match[2]?.trim() ?? "";
    // One note may be linked twice, once plainly and once to a block. Those are
    // different links, so the key has to include the fragment.
    const key = `${raw}#${fragment}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const normalised = raw.endsWith(".md") ? raw : `${raw}.md`;
    const target = byBasename.get(normalised) ?? byBasename.get(path.basename(normalised)) ?? null;
    // `#^id` addresses a block; `#Heading` addresses a heading and is not a
    // block id, so only the former fills target_id.
    const blockId = fragment.startsWith("^") ? fragment.slice(1) : null;
    database.run(
      "INSERT INTO backlinks (source_path, target_path, target_id, raw_target) VALUES (?, ?, ?, ?)",
      [notePath, target, blockId, fragment ? `${raw}#${fragment}` : raw],
    );
  }
}

/**
 * Writes the realms table, but only when what is on disk differs from what is
 * stored. The rescan runs every 30 seconds, and deleting and reinserting the
 * same rows each time was pure write traffic. Must run inside a transaction.
 */
function writeRealms(database: Database, realms: Realm[], force: boolean): Map<string, string> {
  const ids = new Map<string, string>();
  const rows = realms.map((realm) => {
    const id = slugify(realm.name);
    ids.set(realm.path, id);
    return {
      id,
      path: realm.path,
      name: realm.name,
      kind: realm.name === "Core" ? "core" : "realm",
      config_json: JSON.stringify(realm.config ?? {}),
    };
  });
  const stored = database
    .query("SELECT id, path, name, kind, config_json FROM realms ORDER BY path")
    .all() as typeof rows;
  const sortByPath = (list: typeof rows) =>
    [...list].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  if (!force && JSON.stringify(sortByPath(rows)) === JSON.stringify(stored)) return ids;

  database.run("DELETE FROM realms");
  const now = Date.now();
  for (const row of rows) {
    database.run(
      "INSERT OR REPLACE INTO realms (id, path, name, kind, config_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [row.id, row.path, row.name, row.kind, row.config_json, now],
    );
  }
  return ids;
}

async function indexRealms(database: Database, vault: string): Promise<Map<string, string>> {
  const realms = await listRealms(vault);
  return database.transaction(() => writeRealms(database, realms, false))();
}

/**
 * Two notes can carry the same frontmatter id if one was copied on disk, and
 * notes.id is UNIQUE. The copy is indexed without an id rather than failing the
 * whole scan; path stays authoritative either way, so nothing downstream breaks.
 */
function uniqueIdFor(database: Database, notePath: string, candidate: unknown): string | null {
  if (typeof candidate !== "string" || !candidate) return null;
  const owner = database.query("SELECT path FROM notes WHERE id = ?").get(candidate) as {
    path: string;
  } | null;
  return !owner || owner.path === notePath ? candidate : null;
}

/**
 * Two writes inside one filesystem timestamp tick share an mtime, so a note
 * indexed within this long of its mtime might have been edited again, at the
 * same size, after it was read. Such a note is re-read and its hash compared;
 * every other note is trusted on mtime and size alone. Two seconds covers FAT's
 * timestamp resolution, the coarsest a vault is likely to sit on.
 */
const RACY_WINDOW_MS = 2_000;

/** One note as read from disk, before any of it touches the database. */
interface NoteSnapshot {
  path: string;
  content: string;
  mtime: number;
  size: number;
  hash: string;
  /** When the read began: the moment the index's copy is known to be current. */
  readAt: number;
}

/**
 * Reads one note. Returns undefined when the file has gone, which a caller
 * treats as a deletion; any other failure is thrown, because it says nothing
 * about whether the note still exists.
 */
async function readSnapshot(vault: string, notePath: string): Promise<NoteSnapshot | undefined> {
  const absolute = path.join(vault, notePath);
  const readAt = Date.now();
  try {
    const [content, stats] = await Promise.all([readFile(absolute, "utf8"), stat(absolute)]);
    return {
      path: notePath,
      content,
      mtime: Math.floor(stats.mtimeMs),
      size: stats.size,
      hash: hashContent(content),
      readAt,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * Replaces one note's rows. Not a transaction on its own: callers wrap it, so a
 * single note commits as one unit and a rebuild commits as one unit.
 */
function writeNoteRows(
  database: Database,
  note: NoteSnapshot,
  realmIds: Map<string, string>,
  byBasename: Map<string, string>,
  replace = true,
): number {
  const { frontmatter } = parseFrontmatter(note.content);
  const enabled = tasksEnabled(frontmatter);
  const title = titleFor(note.content, note.path);

  // A rebuild has just emptied every table, and notes_fts has no index on
  // path, so deleting by path there would scan the whole table once per note.
  if (replace) deleteNoteRows(database, note.path);
  database.run(
    `INSERT INTO notes (path, id, realm_id, title, frontmatter_json, tasks_enabled, mtime, size, hash, indexed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      note.path,
      uniqueIdFor(database, note.path, frontmatter.id),
      realmIdForPath(note.path, realmIds),
      title,
      JSON.stringify(frontmatter),
      enabled ? 1 : 0,
      note.mtime,
      note.size,
      note.hash,
      note.readAt,
    ],
  );
  database.run("INSERT INTO notes_fts (path, title, body) VALUES (?, ?, ?)", [
    note.path,
    title,
    note.content,
  ]);
  indexBlocks(database, note.path, note.content);
  if (cardsEnabled(frontmatter)) indexCards(database, note.path, note.content, realmIds);
  indexReviewLog(database, note.path, note.content);
  indexBacklinks(database, note.path, note.content, byBasename);
  return enabled ? indexTaskLines(database, note.path, note.content) : 0;
}

/** Writes one note as a single transaction: all of its rows or none of them. */
function commitNote(
  database: Database,
  note: NoteSnapshot,
  realmIds: Map<string, string>,
  byBasename: Map<string, string>,
): number {
  return database.transaction(() => writeNoteRows(database, note, realmIds, byBasename))();
}

/**
 * Link resolution needs every note's path, and walking the vault for it on
 * every save cost a full directory traversal per keystroke-save. The full
 * scans refresh this cache; between them a save adds its own path, which is
 * the only way a new note appears without a scan.
 */
const basenameCache = new WeakMap<Database, { vault: string; map: Map<string, string> }>();

function buildBasenameMap(files: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of files) {
    map.set(file, file);
    const base = path.basename(file);
    if (!map.has(base)) map.set(base, file);
  }
  return map;
}

function rememberBasenames(database: Database, vault: string, files: string[]): Map<string, string> {
  const map = buildBasenameMap(files);
  basenameCache.set(database, { vault, map });
  return map;
}

async function basenameMap(database: Database, vault: string, notePath: string): Promise<Map<string, string>> {
  const cached = basenameCache.get(database);
  if (!cached || cached.vault !== vault) {
    return rememberBasenames(database, vault, await listIndexableFiles(vault));
  }
  if (!cached.map.has(notePath)) {
    cached.map.set(notePath, notePath);
    const base = path.basename(notePath);
    if (!cached.map.has(base)) cached.map.set(base, notePath);
  }
  return cached.map;
}

async function listIndexableFiles(vault: string): Promise<string[]> {
  return (await listMarkdownFiles(vault)).filter((file) => !isDotfileNote(file));
}

/**
 * Resolve a wiki link target to a note path using the same logic as the indexer.
 * Returns the resolved note path or undefined if not found.
 */
export function resolveWikiTarget(rawTarget: string, notePaths: string[]): string | undefined {
  const byBasename = buildBasenameMap(notePaths);
  const raw = rawTarget.trim();
  if (!raw) return undefined;

  const normalised = raw.endsWith(".md") ? raw : `${raw}.md`;
  const target = byBasename.get(normalised) ?? byBasename.get(path.basename(normalised)) ?? null;

  return target ?? undefined;
}

const READ_BATCH = 32;

function countTasks(database: Database): number {
  const row = database.query("SELECT COUNT(*) AS count FROM tasks").get() as {
    count?: number;
  } | null;
  return row?.count ?? 0;
}

/**
 * Throws the index away and rebuilds it from the vault.
 *
 * Every file is read before the database is touched, and the old rows are
 * swapped for the new ones in one transaction. Rename, move and reset all call
 * this; while it used to empty the tables first and then refill them across
 * many awaits, the pool read empty and a completion in that window found no
 * Daily twin to write back to. Now a reader sees the old index or the new one,
 * never a half of either, and a rebuild that fails leaves the old one in place.
 */
export async function rebuildIndex(database: Database, vault: string): Promise<IndexStats> {
  const realms = await listRealms(vault);
  const files = await listIndexableFiles(vault);
  const snapshots: NoteSnapshot[] = [];
  // Reads go out in small batches: one at a time leaves the disk idle between
  // round trips, and all at once opens thousands of handles on a large vault.
  for (let start = 0; start < files.length; start += READ_BATCH) {
    const batch = files.slice(start, start + READ_BATCH);
    for (const snapshot of await Promise.all(batch.map((file) => readSnapshot(vault, file)))) {
      if (snapshot) snapshots.push(snapshot);
    }
  }
  const byBasename = buildBasenameMap(snapshots.map((snapshot) => snapshot.path));

  const realmCount = database.transaction(() => {
    database.run("DELETE FROM tasks");
    database.run("DELETE FROM cards");
    database.run("DELETE FROM review_log");
    // A rebuild is also the moment the schedule is replayed from the Review
    // Log, so the cache reset proves what a fresh machine would compute.
    database.run("DELETE FROM card_schedule");
    database.run("DELETE FROM card_replay");
    database.run("DELETE FROM blocks");
    database.run("DELETE FROM backlinks");
    database.run("DELETE FROM notes_fts");
    database.run("DELETE FROM notes");
    const realmIds = writeRealms(database, realms, true);
    for (const snapshot of snapshots) writeNoteRows(database, snapshot, realmIds, byBasename, false);
    return realmIds.size;
  })();

  basenameCache.set(database, { vault, map: byBasename });
  return { notes: snapshots.length, tasks: countTasks(database), realms: realmCount };
}

/**
 * Reindexes one note after the Service has written it.
 *
 * A note whose file has gone is forgotten. A failure to write the index is
 * thrown and the note's previous rows stay, because the transaction rolled
 * back: forgetting it then would turn a cache hiccup into a vanished note.
 */
export async function reindexNote(
  database: Database,
  vault: string,
  notePath: string,
): Promise<void> {
  const relative = toPosix(notePath);
  const realmIds = await indexRealms(database, vault);
  if (isDotfileNote(relative)) return;
  const snapshot = await readSnapshot(vault, relative);
  if (!snapshot) {
    forgetNote(database, relative);
    return;
  }
  commitNote(database, snapshot, realmIds, await basenameMap(database, vault, relative));
}

/**
 * One scan per database at a time. The poll, a tab-focus rescan and a route
 * that rescans after writing can all start one; run together they read the
 * same stale rows and index the same files twice. A scan that arrives while
 * another runs waits for it and then runs itself, so a caller that just wrote a
 * file still gets a scan that started after its write.
 */
const scansInFlight = new WeakMap<Database, Promise<unknown>>();

/**
 * Compares each file's mtime and size against the index and reindexes what
 * moved. This is the answer to CLAUDE.md's "there are no filesystem change
 * notifications"; it runs on tab focus and on a background poll.
 */
export function scanVault(database: Database, vault: string): Promise<ScanResult> {
  const previous = scansInFlight.get(database) ?? Promise.resolve();
  const run = previous.then(
    () => scanOnce(database, vault),
    () => scanOnce(database, vault),
  );
  scansInFlight.set(database, run);
  void run.finally(() => {
    if (scansInFlight.get(database) === run) scansInFlight.delete(database);
  }).catch(() => undefined);
  return run;
}

async function scanOnce(database: Database, vault: string): Promise<ScanResult> {
  const files = await listIndexableFiles(vault);
  const known = new Map<string, { mtime: number; size: number; hash: string; indexedAt: number }>();
  for (const row of database.query("SELECT path, mtime, size, hash, indexed_at FROM notes").all() as {
    path: string;
    mtime: number;
    size: number;
    hash: string;
    indexed_at: number;
  }[]) {
    known.set(row.path, { mtime: row.mtime, size: row.size, hash: row.hash, indexedAt: row.indexed_at });
  }

  const realmIds = await indexRealms(database, vault);
  const byBasename = rememberBasenames(database, vault, files);
  let changed = 0;

  // Every file is stat'ed on every tick, so the stats go out in batches rather
  // than one round trip at a time.
  const allStats: (Stats | undefined)[] = [];
  for (let start = 0; start < files.length; start += READ_BATCH) {
    const batch = files.slice(start, start + READ_BATCH);
    allStats.push(
      ...(await Promise.all(batch.map((file) => stat(path.join(vault, file)).catch(() => undefined)))),
    );
  }

  for (const [index, file] of files.entries()) {
    const stats = allStats[index];
    if (!stats) continue;
    const mtime = Math.floor(stats.mtimeMs);
    const seen = known.get(file);
    known.delete(file);
    // mtime alone was not enough. Two writes inside one filesystem tick share a
    // timestamp, so an edit could be missed and the index left stale with
    // nothing to notice it — and with no filesystem change notifications
    // (CLAUDE.md) this scan is the only thing that would have caught it. Size
    // catches most such edits; the hash catches the rest, but reading a file
    // to hash it is only worth doing when its mtime is close enough to when it
    // was indexed for that race to have happened.
    const unchanged = seen !== undefined && seen.mtime === mtime && seen.size === stats.size;
    if (unchanged && seen.indexedAt - mtime >= RACY_WINDOW_MS) continue;

    const snapshot = await readSnapshot(vault, file);
    if (!snapshot) {
      forgetNote(database, file);
      continue;
    }
    if (unchanged && snapshot.hash === seen.hash) {
      // Same content after all. Recording the later read moves the note out of
      // the racy window once its mtime is old enough, so it is not read again.
      database.run("UPDATE notes SET indexed_at = ? WHERE path = ?", [snapshot.readAt, file]);
      continue;
    }
    commitNote(database, snapshot, realmIds, byBasename);
    changed += 1;
  }

  if (known.size > 0) {
    database.transaction(() => {
      for (const removedPath of known.keys()) deleteNoteRows(database, removedPath);
    })();
  }

  return {
    notes: countIndexedNotes(database),
    tasks: countTasks(database),
    realms: realmIds.size,
    changed,
    removed: known.size,
  };
}

// -------------------------------------------------------------------- read

interface TaskRow {
  block_id: string | null;
  note_path: string;
  parent_block_id: string | null;
  level: number;
  text: string;
  state: string;
  carried_count: number;
  line_no: number;
  mtime: number;
  reminder_time: string | null;
  duration_min: number | null;
  planned_date: string | null;
  repeat_kind: string | null;
  repeat_weekdays: string | null;
  repeat_interval: number | null;
  repeat_unit: string | null;
  repeat_anchor: string | null;
  repeat_until: string | null;
  /** The date of the earliest Daily Note holding a copy with this block id. */
  first_committed: string | null;
}

const TASK_COLUMNS = `t.block_id AS block_id, t.note_path AS note_path, t.parent_block_id AS parent_block_id,
         t.level AS level, t.text AS text, t.state AS state, t.carried_count AS carried_count,
         t.line_no AS line_no, n.mtime AS mtime, t.reminder_time AS reminder_time,
         t.duration_min AS duration_min, t.planned_date AS planned_date, t.repeat_kind AS repeat_kind,
         t.repeat_weekdays AS repeat_weekdays, t.repeat_interval AS repeat_interval,
         t.repeat_unit AS repeat_unit, t.repeat_anchor AS repeat_anchor, t.repeat_until AS repeat_until,
         (SELECT MIN(substr(d.note_path, 12, 10)) FROM tasks d
           WHERE d.role = 'daily-copy' AND d.block_id IS NOT NULL AND d.block_id = t.block_id
             AND t.repeat_kind IS NOT NULL) AS first_committed`;

/**
 * The schedule a row holds, or `undefined` for a plain Task. A repeat with no
 * `@date` anchors on the Daily Note it was first committed to: derived here,
 * from the Daily copy that carries the same block id, never stored, so it
 * cannot go stale when that copy is deleted.
 */
function scheduleOf(row: TaskRow): TaskSchedule | undefined {
  if (!row.reminder_time && !row.planned_date && !row.repeat_kind) return undefined;
  let rule: RecurrenceRule | undefined;
  if (row.repeat_kind) {
    rule = withAnchor(
      {
        kind: row.repeat_kind as RecurrenceKind,
        weekdays: WEEKDAYS.filter((day: Weekday) => row.repeat_weekdays?.split(",").includes(day)),
        interval: row.repeat_interval ?? 1,
        unit: (row.repeat_unit ?? "days") as IntervalUnit,
        anchor: row.repeat_anchor ?? undefined,
        until: row.repeat_until ?? undefined,
      },
      row.first_committed ?? undefined,
    );
  }
  return {
    time: row.reminder_time
      ? { time: row.reminder_time, durationMinutes: row.duration_min ?? undefined }
      : undefined,
    rule,
    plannedDate: row.planned_date ?? undefined,
    needsStart: rule ? needsStartDate(rule) : false,
  };
}

function toTask(row: TaskRow): Task {
  const touched = new Date(row.mtime).toISOString();
  const schedule = scheduleOf(row);
  return {
    ...(schedule ? { schedule } : {}),
    id: row.block_id ?? `${row.note_path}:${row.line_no}`,
    path: row.note_path,
    line: row.line_no,
    text: row.text,
    done: row.state === "done",
    created_at: touched,
    updated_at: touched,
    parentId: row.parent_block_id ?? undefined,
    blockId: row.block_id ?? undefined,
    carried: row.carried_count || undefined,
    indent: row.level * 2,
  };
}

export interface BlockRef {
  path: string;
  blockId: string;
  line: number;
  text: string;
}

/**
 * Resolves `[[note#^id]]`.
 *
 * Obsidian scopes a block id to its note, so `notePath` identifies it exactly.
 * Without one a bare id still resolves when a single note holds it — the common
 * case, and what a link with no path means. When several notes hold the same id
 * the answer is genuinely ambiguous, so this returns them all and lets the
 * caller say so rather than guessing.
 */
export function resolveBlock(database: Database, blockId: string, notePath?: string): BlockRef[] {
  const rows = (
    notePath
      ? database
          .query(
            "SELECT note_path, block_id, line_no, text FROM blocks WHERE block_id = ? AND note_path = ?",
          )
          .all(blockId, notePath)
      : database
          .query(
            "SELECT note_path, block_id, line_no, text FROM blocks WHERE block_id = ? ORDER BY note_path",
          )
          .all(blockId)
  ) as { note_path: string; block_id: string; line_no: number; text: string }[];
  return rows.map((row) => ({
    path: row.note_path,
    blockId: row.block_id,
    line: row.line_no,
    text: row.text,
  }));
}

/** Every block id in one note, for an editor that wants to offer them. */
export function queryBlocks(database: Database, notePath: string): BlockRef[] {
  const rows = database
    .query(
      "SELECT note_path, block_id, line_no, text FROM blocks WHERE note_path = ? ORDER BY line_no",
    )
    .all(notePath) as { note_path: string; block_id: string; line_no: number; text: string }[];
  return rows.map((row) => ({
    path: row.note_path,
    blockId: row.block_id,
    line: row.line_no,
    text: row.text,
  }));
}

/**
 * The Task Pool: source lines in one Realm, never Daily copies.
 *
 * The Realm prefix is compared exactly with substr. LIKE treated `_` and `%`
 * in a Realm's name as wildcards and ignored case, so `My_Realm` also matched
 * `MyXRealm` and `coding` matched `Coding`.
 */
export function queryTasks(database: Database, realm: string): Task[] {
  const rows = database
    .query(
      `SELECT ${TASK_COLUMNS}
         FROM tasks t JOIN notes n ON n.path = t.note_path
        WHERE t.role = 'source' AND (t.note_path = ? OR substr(t.note_path, 1, length(?)) = ?)
        ORDER BY t.note_path, t.line_no`,
    )
    .all(realm, `${realm}/`, `${realm}/`) as TaskRow[];
  return rows.map(toTask);
}

/**
 * What the calendar needs from the index for `[from, to]` (both inclusive):
 * the source Tasks that are planned in the range or repeat (a repeat is
 * expanded by the caller, so it is returned whatever its dates), and every
 * Daily Note line in the range except deferred ones. Daily Notes are named by
 * date, so the path range is the date range.
 */
export function queryCalendarTasks(
  database: Database,
  from: string,
  to: string,
): { sources: Task[]; daily: Task[] } {
  const sources = database
    .query(
      `SELECT ${TASK_COLUMNS}
         FROM tasks t JOIN notes n ON n.path = t.note_path
        WHERE t.role = 'source' AND t.state != 'deferred'
          AND (t.repeat_kind IS NOT NULL OR t.planned_date BETWEEN ? AND ?)
        ORDER BY t.note_path, t.line_no`,
    )
    .all(from, to) as TaskRow[];
  const daily = database
    .query(
      `SELECT ${TASK_COLUMNS}
         FROM tasks t JOIN notes n ON n.path = t.note_path
        WHERE t.role = 'daily-copy' AND t.state != 'deferred'
          AND t.note_path BETWEEN ? AND ?
        ORDER BY t.note_path, t.line_no`,
    )
    .all(`Core/Daily/${from}.md`, `Core/Daily/${to}.md`) as TaskRow[];
  return { sources: sources.map(toTask), daily: daily.map(toTask) };
}

/** Every indexed copy of one task, so completion can write back to both. */
export function queryTasksByBlockId(database: Database, blockId: string): Task[] {
  const rows = database
    .query(
      `SELECT ${TASK_COLUMNS}
         FROM tasks t JOIN notes n ON n.path = t.note_path
        WHERE t.block_id = ? ORDER BY t.note_path, t.line_no`,
    )
    .all(blockId) as TaskRow[];
  return rows.map(toTask);
}

/**
 * Open lines in one day's Daily Note. Yesterday's Review reads this, which is
 * why Daily copies are indexed at all rather than skipped like Sessions.
 */
export function queryDailyTasks(database: Database, date: string): Task[] {
  const rows = database
    .query(
      `SELECT ${TASK_COLUMNS}
         FROM tasks t JOIN notes n ON n.path = t.note_path
        WHERE t.note_path = ? AND t.state = 'open'
        ORDER BY t.line_no`,
    )
    .all(`Core/Daily/${date}.md`) as TaskRow[];
  // Repeating work is not abandoned carry-over: an @daily line is unfinished
  // every morning by design, and offering it back would bury the real
  // leftovers (stage1-review-and-recommendations.md R-6).
  return rows.map(toTask).filter((task) => !isRepeating(task.text));
}

/**
 * The date of the most recent Daily Note before `today`, or `null` when there
 * is none. A Daily Note is created the first time the app opens on a day, so
 * this is the last day the user was here. Yesterday's Review reviews that day
 * rather than the calendar's yesterday: opening on Monday after a Friday
 * session must still offer Friday's leftovers, which a weekend with no notes
 * would otherwise hide. Daily Notes are named `YYYY-MM-DD.md`, so the path
 * order is the date order.
 */
export function queryPreviousDailyDate(database: Database, today: string): string | null {
  const row = database
    .query(
      `SELECT path FROM notes
        WHERE path GLOB 'Core/Daily/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md'
          AND path < ?
        ORDER BY path DESC LIMIT 1`,
    )
    .get(`Core/Daily/${today}.md`) as { path: string } | null;
  return row ? row.path.slice("Core/Daily/".length, -".md".length) : null;
}

/**
 * Block ids that appear in one day's Daily Note, open or done. The pool uses
 * it to badge a line as committed today rather than hide it: "committed
 * today" is derived from the Daily Note and resets at local midnight with no
 * stored state (ADR-0028).
 */
export function queryCommittedBlockIds(database: Database, date: string): string[] {
  const rows = database
    .query(
      `SELECT DISTINCT block_id FROM tasks
        WHERE note_path = ? AND block_id IS NOT NULL
        ORDER BY block_id`,
    )
    .all(`Core/Daily/${date}.md`) as { block_id: string }[];
  return rows.map((row) => row.block_id);
}

/**
 * Turns what the user typed into an FTS5 query that cannot be a syntax error.
 *
 * Each whitespace-separated token becomes a quoted string with a prefix star,
 * `"tok"*`, with any `"` inside doubled. Inside quotes FTS5 treats `-`, `:`,
 * `?`, `+`, parentheses and the words AND, OR, NOT and NEAR as plain text, so
 * `c++`, `foo-bar`, `what?` and `x: y` all search for what they say. Tokens
 * with no letter or digit carry nothing the tokenizer would keep, and are
 * dropped. Returns undefined when nothing searchable is left.
 */
export function toFtsQuery(query: string): string | undefined {
  const tokens = query
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token))
    .map((token) => `"${token.replace(/"/g, '""')}"*`);
  return tokens.length ? tokens.join(" ") : undefined;
}

/**
 * Full-text search over note titles and bodies. User text never reaches FTS5
 * as syntax (see toFtsQuery); should FTS5 still reject a query, the answer is
 * no results rather than a failed request.
 */
export function searchIndexedNotes(database: Database, query: string, limit = 50): Note[] {
  const needle = query.trim();
  if (needle.length < 2) return [];
  const match = toFtsQuery(needle);
  if (!match) return [];
  let rows: { path: string; id: string | null; title: string; realm: string | null; mtime: number }[];
  try {
    rows = database
      .query(
        `SELECT n.path AS path, n.id AS id, n.title AS title, n.realm_id AS realm, n.mtime AS mtime
           FROM notes_fts f
           JOIN notes n ON n.path = f.path
          WHERE notes_fts MATCH ?
          ORDER BY rank
          LIMIT ?`,
      )
      .all(match, limit) as typeof rows;
  } catch {
    return [];
  }

  return rows.map((row) => ({
    path: row.path,
    id: row.id ?? undefined,
    title: row.title,
    content: "",
    realm: row.path.split("/")[0] ?? "Core",
    updated_at: new Date(row.mtime).toISOString(),
  }));
}

/**
 * The notes that link to `notePath`. Review Log notes are left out: every
 * review links to its Card's note, and a note studied daily would otherwise
 * list one backlink per day of study (ADR-0034).
 */
export function queryBacklinks(database: Database, notePath: string): string[] {
  const rows = database
    .query(
      `SELECT DISTINCT source_path FROM backlinks
        WHERE target_path = ?1 AND substr(source_path, 1, length(?2)) <> ?2
        ORDER BY source_path`,
    )
    .all(notePath, REVIEW_LOG_FOLDER) as { source_path: string }[];
  return rows.map((row) => row.source_path);
}

export interface Backlink {
  path: string;
  title: string;
  /** The block this link addressed, when it addressed one. */
  blockId: string | undefined;
  /** The text of that block, so the panel can show what was cited. */
  blockText: string | undefined;
  raw: string;
}

/**
 * Backlinks with their block context — what `DESIGN.md`'s Backlinks widget
 * needs. A link that addressed a block says which, and carries that block's
 * text: "three notes link here" is far less useful than seeing the line each
 * one was pointing at. Review Log notes are left out, as in queryBacklinks.
 */
export function queryBacklinkDetail(database: Database, notePath: string): Backlink[] {
  const rows = database
    .query(
      `SELECT b.source_path AS path, b.target_id AS block_id, b.raw_target AS raw,
              COALESCE(n.title, b.source_path) AS title,
              k.text AS block_text
         FROM backlinks b
         LEFT JOIN notes n ON n.path = b.source_path
         LEFT JOIN blocks k ON k.note_path = b.target_path AND k.block_id = b.target_id
        WHERE b.target_path = ?1 AND substr(b.source_path, 1, length(?2)) <> ?2
        ORDER BY b.source_path, b.target_id`,
    )
    .all(notePath, REVIEW_LOG_FOLDER) as {
    path: string;
    block_id: string | null;
    raw: string;
    title: string;
    block_text: string | null;
  }[];
  return rows.map((row) => ({
    path: row.path,
    title: row.title,
    blockId: row.block_id ?? undefined,
    blockText: row.block_text ?? undefined,
    raw: row.raw,
  }));
}

/** Which Cards `queryCards` returns. */
export interface CardQuery {
  /** The Realm's folder, such as `Studying`. */
  realm: string;
  /**
   * Narrows to a folder, written with a trailing `/` and searched recursively,
   * or to one note path. Absent means the whole Realm. Vault-relative, as a
   * widget's `source` option is (ADR-0035).
   */
  source?: string | undefined;
}

/**
 * The Cards in one Realm, in note and line order, a line's sides in the order
 * its grammar gives them (`fwd` before `rev`, clozes by number) — the order
 * they were inserted, which rowid keeps.
 *
 * Prefixes are compared exactly with substr, for the reason queryTasks gives:
 * LIKE would treat `_` and `%` in a folder name as wildcards.
 */
export function queryCards(database: Database, query: CardQuery): IndexedCard[] {
  const realmPrefix = `${query.realm}/`;
  const source = query.source ?? realmPrefix;
  const rows = database
    .query(
      `SELECT note_path, line_no, side, block_id, line_text, front, back, headings_json, ref_line
         FROM cards
        WHERE substr(note_path, 1, length(?1)) = ?1
          AND (CASE WHEN ?3 THEN substr(note_path, 1, length(?2)) = ?2 ELSE note_path = ?2 END)
        ORDER BY note_path, line_no, rowid`,
    )
    .all(realmPrefix, source, source.endsWith("/") ? 1 : 0) as {
    note_path: string;
    line_no: number;
    side: IndexedCard["side"];
    block_id: string | null;
    line_text: string;
    front: string;
    back: string;
    headings_json: string;
    ref_line: number | null;
  }[];
  return rows.map((row) => ({
    path: row.note_path,
    line: row.line_no,
    text: row.line_text,
    blockId: row.block_id ?? undefined,
    side: row.side,
    front: row.front,
    back: row.back,
    ...(row.ref_line === null ? {} : { refLine: row.ref_line }),
    headings: JSON.parse(row.headings_json) as string[],
  }));
}

export function queryRealms(database: Database): Realm[] {
  const rows = database
    .query("SELECT path, name, config_json FROM realms ORDER BY (name = 'Core') DESC, name")
    .all() as { path: string; name: string; config_json: string }[];
  return rows.map((row) => ({
    path: row.path,
    name: row.name,
    config: JSON.parse(row.config_json) as Record<string, unknown>,
  }));
}

export function queryProjects(database: Database, realm: string): Project[] {
  const rows = database
    .query(
      `SELECT path FROM notes
        WHERE substr(path, 1, length(?)) = ? AND path LIKE '%/index.md'
        ORDER BY path`,
    )
    .all(`${realm}/Projects/`, `${realm}/Projects/`) as { path: string }[];

  return (
    rows
      // <realm>/Projects/<name>/index.md and no deeper: a folder inside a project
      // is part of that project, not a project of its own (ADR-0021).
      .filter((row) => row.path.split("/").length === 4)
      .map((row) => {
        const directory = row.path.slice(0, row.path.lastIndexOf("/"));
        const count = database
          .query(
            "SELECT COUNT(*) AS count FROM tasks WHERE role = 'source' AND substr(note_path, 1, length(?)) = ?",
          )
          .get(`${directory}/`, `${directory}/`) as { count?: number } | null;
        return {
          path: directory,
          name: directory.split("/").pop() ?? directory,
          index_path: row.path,
          task_count: count?.count ?? 0,
        };
      })
  );
}

/**
 * Every indexed note, without its body. A body is read from disk when a note
 * is opened; listing them all here would ship the whole vault on every call.
 */
export function queryNotes(database: Database): Note[] {
  const rows = database
    .query("SELECT path, id, title, mtime FROM notes ORDER BY path")
    .all() as { path: string; id: string | null; title: string | null; mtime: number }[];
  return rows.map((row) => ({
    path: row.path,
    id: row.id ?? undefined,
    title: row.title ?? "",
    content: "",
    realm: row.path.split("/")[0] ?? "Core",
    updated_at: new Date(row.mtime).toISOString(),
  }));
}

export function countIndexedNotes(database: Database): number {
  const row = database.query("SELECT COUNT(*) AS count FROM notes").get() as {
    count?: number;
  } | null;
  return row?.count ?? 0;
}
