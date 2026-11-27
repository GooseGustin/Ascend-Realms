import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { Note, Project, Realm, Task } from "@ascend/shared";
import { parseReminderTime } from "@ascend/shared";
import {
  isRepeating,
  listMarkdownFiles,
  listRealms,
  parseFrontmatter,
  parseTaskLine,
  type ParsedTaskLine,
} from "./vault.js";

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

/** Daily Notes and Session notes never contribute to the Task Pool. */
export function isExcludedFromPool(notePath: string): boolean {
  return notePath.startsWith("Core/Sessions/");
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

function titleFor(content: string, notePath: string): string {
  const heading = content.split(/\r?\n/).find((line) => line.startsWith("# "));
  const fromHeading = heading?.slice(2).trim();
  return fromHeading || path.basename(notePath, ".md");
}

function tasksEnabled(frontmatter: Record<string, unknown>): boolean {
  return frontmatter.tasks !== false;
}

function hashContent(content: string): string {
  return Bun.hash(content).toString(16);
}

// --------------------------------------------------------------------- write

function deleteNoteRows(database: Database, notePath: string): void {
  database.run("DELETE FROM tasks WHERE note_path = ?", [notePath]);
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
    const reminder = parseReminderTime(parsed.text);
    database.run(
      `INSERT INTO tasks (block_id, note_path, parent_block_id, level, role, text, state, reminder_time, carried_count, line_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        parsed.blockId ?? null,
        notePath,
        parentIdentity,
        Math.min(ancestors.length, MAX_TASK_LEVEL),
        role,
        parsed.text,
        state,
        reminder?.time ?? null,
        parsed.carried ?? 0,
        parsed.line,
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

async function indexRealms(database: Database, vault: string): Promise<Map<string, string>> {
  const realms = await listRealms(vault);
  const ids = new Map<string, string>();
  database.run("DELETE FROM realms");
  for (const realm of realms) {
    const id = slugify(realm.name);
    ids.set(realm.path, id);
    database.run(
      "INSERT OR REPLACE INTO realms (id, path, name, kind, config_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [
        id,
        realm.path,
        realm.name,
        realm.name === "Core" ? "core" : "realm",
        JSON.stringify(realm.config ?? {}),
        Date.now(),
      ],
    );
  }
  return ids;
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

async function indexOneNote(
  database: Database,
  vault: string,
  notePath: string,
  realmIds: Map<string, string>,
  byBasename: Map<string, string>,
): Promise<number> {
  const absolute = path.join(vault, notePath);
  const [content, stats] = await Promise.all([readFile(absolute, "utf8"), stat(absolute)]);
  const { frontmatter } = parseFrontmatter(content);
  const enabled = tasksEnabled(frontmatter);

  deleteNoteRows(database, notePath);
  database.run(
    `INSERT INTO notes (path, id, realm_id, title, frontmatter_json, tasks_enabled, mtime, size, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      notePath,
      uniqueIdFor(database, notePath, frontmatter.id),
      realmIdForPath(notePath, realmIds),
      titleFor(content, notePath),
      JSON.stringify(frontmatter),
      enabled ? 1 : 0,
      Math.floor(stats.mtimeMs),
      stats.size,
      hashContent(content),
    ],
  );
  database.run("INSERT INTO notes_fts (path, title, body) VALUES (?, ?, ?)", [
    notePath,
    titleFor(content, notePath),
    content,
  ]);
  indexBlocks(database, notePath, content);
  indexBacklinks(database, notePath, content, byBasename);
  return enabled ? indexTaskLines(database, notePath, content) : 0;
}

async function basenameMap(vault: string): Promise<Map<string, string>> {
  const files = (await listMarkdownFiles(vault)).filter((file) => !isDotfileNote(file));
  const map = new Map<string, string>();
  for (const file of files) {
    map.set(file, file);
    const base = path.basename(file);
    if (!map.has(base)) map.set(base, file);
  }
  return map;
}

/**
 * Resolve a wiki link target to a note path using the same logic as the indexer.
 * Returns the resolved note path or undefined if not found.
 */
export function resolveWikiTarget(rawTarget: string, notePaths: string[]): string | undefined {
  // Build basename map from notePaths
  const byBasename = new Map<string, string>();
  for (const file of notePaths) {
    byBasename.set(file, file);
    const base = path.basename(file);
    if (!byBasename.has(base)) byBasename.set(base, file);
  }

  const raw = rawTarget.trim();
  if (!raw) return undefined;
  
  const normalised = raw.endsWith(".md") ? raw : `${raw}.md`;
  const target = byBasename.get(normalised) ?? byBasename.get(path.basename(normalised)) ?? null;
  
  return target ?? undefined;
}

/** Throws the index away and rebuilds it from the vault. */
export async function rebuildIndex(database: Database, vault: string): Promise<IndexStats> {
  const realmIds = await indexRealms(database, vault);
  const byBasename = await basenameMap(vault);
  const files = (await listMarkdownFiles(vault)).filter((file) => !isDotfileNote(file));

  database.run("DELETE FROM tasks");
  database.run("DELETE FROM blocks");
  database.run("DELETE FROM backlinks");
  database.run("DELETE FROM notes_fts");
  database.run("DELETE FROM notes");

  let tasks = 0;
  for (const file of files) {
    tasks += await indexOneNote(database, vault, file, realmIds, byBasename);
  }
  return { notes: files.length, tasks, realms: realmIds.size };
}

/** Reindexes one note after the Service has written it. */
export async function reindexNote(
  database: Database,
  vault: string,
  notePath: string,
): Promise<void> {
  const relative = toPosix(notePath);
  if (isDotfileNote(relative)) {
    await indexRealms(database, vault);
    return;
  }
  const realmIds = await indexRealms(database, vault);
  const byBasename = await basenameMap(vault);
  await indexOneNote(database, vault, relative, realmIds, byBasename).catch(() =>
    forgetNote(database, relative),
  );
}

/**
 * Compares each file's mtime against the index and reindexes what moved. This
 * is the answer to CLAUDE.md's "there are no filesystem change notifications";
 * it runs on tab focus and on a background poll.
 */
export async function scanVault(database: Database, vault: string): Promise<ScanResult> {
  const files = (await listMarkdownFiles(vault)).filter((file) => !isDotfileNote(file));
  const known = new Map<string, { mtime: number; size: number }>();
  for (const row of database.query("SELECT path, mtime, size FROM notes").all() as {
    path: string;
    mtime: number;
    size: number;
  }[]) {
    known.set(row.path, { mtime: row.mtime, size: row.size });
  }

  const realmIds = await indexRealms(database, vault);
  const byBasename = await basenameMap(vault);
  let changed = 0;
  let tasks = 0;

  for (const file of files) {
    const absolute = path.join(vault, file);
    const stats = await stat(absolute).catch(() => undefined);
    if (!stats) continue;
    const mtime = Math.floor(stats.mtimeMs);
    // mtime alone was not enough. Two writes inside one filesystem tick share a
    // timestamp, so an edit could be missed and the index left stale with
    // nothing to notice it — and with no filesystem change notifications
    // (CLAUDE.md) this scan is the only thing that would have caught it.
    const seen = known.get(file);
    if (seen !== undefined && seen.mtime === mtime && seen.size === stats.size) {
      const row = database
        .query("SELECT COUNT(*) AS count FROM tasks WHERE note_path = ?")
        .get(file) as { count?: number } | null;
      tasks += row?.count ?? 0;
      known.delete(file);
      continue;
    }
    tasks += await indexOneNote(database, vault, file, realmIds, byBasename);
    known.delete(file);
    changed += 1;
  }

  for (const removedPath of known.keys()) {
    deleteNoteRows(database, removedPath);
  }

  return { notes: files.length, tasks, realms: realmIds.size, changed, removed: known.size };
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
}

const TASK_COLUMNS = `t.block_id AS block_id, t.note_path AS note_path, t.parent_block_id AS parent_block_id,
         t.level AS level, t.text AS text, t.state AS state, t.carried_count AS carried_count,
         t.line_no AS line_no, n.mtime AS mtime`;

function toTask(row: TaskRow): Task {
  const touched = new Date(row.mtime).toISOString();
  return {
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

/** The Task Pool: source lines in one Realm, never Daily copies. */
export function queryTasks(database: Database, realm: string): Task[] {
  const rows = database
    .query(
      `SELECT ${TASK_COLUMNS}
         FROM tasks t JOIN notes n ON n.path = t.note_path
        WHERE t.role = 'source' AND (t.note_path = ? OR t.note_path LIKE ?)
        ORDER BY t.note_path, t.line_no`,
    )
    .all(realm, `${realm}/%`) as TaskRow[];
  return rows.map(toTask);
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
  // Repeating work is not abandoned carry-over: a #daily line is unfinished
  // every morning by design, and offering it back would bury the real
  // leftovers (stage1-review-and-recommendations.md R-6).
  return rows.map(toTask).filter((task) => !isRepeating(task.text));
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

export function searchIndexedNotes(database: Database, query: string, limit = 50): Note[] {
  const needle = query.trim();
  if (needle.length < 2) return [];
  const rows = database
    .query(
      `SELECT n.path AS path, n.id AS id, n.title AS title, n.realm_id AS realm, n.mtime AS mtime
         FROM notes_fts f
         JOIN notes n ON n.path = f.path
        WHERE notes_fts MATCH ?
        ORDER BY rank
        LIMIT ?`,
    )
    .all(`${needle.replace(/["*]/g, " ")}*`, limit) as {
    path: string;
    id: string | null;
    title: string;
    realm: string | null;
    mtime: number;
  }[];

  return rows.map((row) => ({
    path: row.path,
    id: row.id ?? undefined,
    title: row.title,
    content: "",
    realm: row.path.split("/")[0] ?? "Core",
    updated_at: new Date(row.mtime).toISOString(),
  }));
}

export function queryBacklinks(database: Database, notePath: string): string[] {
  const rows = database
    .query("SELECT DISTINCT source_path FROM backlinks WHERE target_path = ? ORDER BY source_path")
    .all(notePath) as { source_path: string }[];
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
 * one was pointing at.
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
        WHERE b.target_path = ?
        ORDER BY b.source_path, b.target_id`,
    )
    .all(notePath) as {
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
        WHERE path LIKE ? AND path LIKE '%/index.md'
        ORDER BY path`,
    )
    .all(`${realm}/Projects/%`) as { path: string }[];

  return (
    rows
      // <realm>/Projects/<name>/index.md and no deeper: a folder inside a project
      // is part of that project, not a project of its own (ADR-0021).
      .filter((row) => row.path.split("/").length === 4)
      .map((row) => {
        const directory = row.path.slice(0, row.path.lastIndexOf("/"));
        const count = database
          .query("SELECT COUNT(*) AS count FROM tasks WHERE role = 'source' AND note_path LIKE ?")
          .get(`${directory}/%`) as { count?: number } | null;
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
