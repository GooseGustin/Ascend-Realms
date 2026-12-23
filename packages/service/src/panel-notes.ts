import type { Database } from "bun:sqlite";
import { localDateString } from "@ascend/shared";
import { parseFrontmatter } from "./frontmatter.js";
import { toFtsQuery } from "./indexer.js";
import { createNoteAndIndex, OperationError, saveNoteAndIndex, type OperationContext } from "./operations.js";
import { isPrivate, listPrivate } from "./private-notes.js";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { resolveVaultEntry, resolveVaultNote } from "./vault-path.js";
import { dailyNotePath, readNote } from "./vault.js";
import { readViewState } from "./view-state.js";

/**
 * The side panel's notes (issue #129). The panel is the least trusted client:
 * any page can probe 127.0.0.1, and the panel's worker only relays what a
 * panel page says. So the limits live here, in the Service, never in the panel:
 *
 *  - Paths stay inside the active Realm's folder. The one exception is today's
 *    Daily Note, which lives under `Core/` whichever Realm is in front and is
 *    the panel's default note.
 *  - Private notes (`steward: never`, or listed in the vault's private
 *    `.gitignore` block) are refused, never listed and never found by search.
 *  - The Realm is the one the app has in front. A payload's `realm` is never
 *    read, so there is nothing for a panel to forge.
 *
 * These are separate `panel.note.*` commands rather than limits bolted onto
 * the app's `note.read` and `note.save`: the app keeps the whole vault, and the
 * panel's smaller reach cannot be widened by a flag a caller forgets to send.
 */

/** What these functions need: the vault, the index and, for "today", the clock. */
export type PanelNoteContext = OperationContext & { now?: (() => number) | undefined };

/** One row of the panel's file picker. */
export interface PanelNoteEntry {
  path: string;
  title: string;
  /** ISO time of the last edit on disk, as the index last saw it. */
  updated_at: string;
  /** True for today's Daily Note, so the picker can open and mark it. */
  daily: boolean;
}

/** The most rows a list or a search returns; a picker has no use for more. */
export const PANEL_NOTE_LIMIT = 300;

interface Row {
  path: string;
  title: string | null;
  mtime: number;
  fm: string | null;
}

/** The active Realm's folder, or `null` when the app has none in front or the vault no longer has it. */
function activeRealm(database: Database): string | null {
  const { realm } = readViewState(database);
  if (realm === null) return null;
  const row = database.query("SELECT 1 AS found FROM realms WHERE path = ?").get(realm);
  return row ? realm : null;
}

function requireRealm(database: Database): string {
  const realm = activeRealm(database);
  if (realm === null) throw new OperationError("no_realm", "No Realm is open in Ascend", 409);
  return realm;
}

function todaysDaily(context: PanelNoteContext): string {
  return dailyNotePath(localDateString(new Date((context.now ?? Date.now)())));
}

function isNever(value: unknown): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "never";
}

/** `steward: never` in a note's own frontmatter. */
function stewardNever(content: string): boolean {
  return isNever(parseFrontmatter(content).frontmatter.steward);
}

/** The same test on the frontmatter the index kept, for rows that were not read from disk. */
function indexedNever(json: string | null): boolean {
  if (json === null) return false;
  try {
    return isNever((JSON.parse(json) as Record<string, unknown>).steward);
  } catch {
    return false;
  }
}

/** One answer for "outside the Realm" and "Private", so the reply does not confirm a hidden note exists. */
function refused(): OperationError {
  return new OperationError("forbidden", "The side panel cannot open that note", 403);
}

/**
 * Resolves a path the panel sent to a vault-relative note it may touch, or
 * throws. The path goes through the vault guard first (symlinks, dot folders,
 * `..`), and the Realm test runs on the canonical result, so a link inside
 * the Realm that points out of it fails too.
 */
async function allowedNote(context: PanelNoteContext, value: unknown): Promise<string> {
  const realm = requireRealm(context.database);
  let relative: string;
  try {
    ({ relative } = await resolveVaultNote(context.vault, value));
  } catch {
    throw refused();
  }
  if (!relative.startsWith(`${realm}/`) && relative !== todaysDaily(context)) throw refused();
  if (isPrivate(await listPrivate(context.vault), relative)) throw refused();
  return relative;
}

async function toEntries(context: PanelNoteContext, rows: Row[]): Promise<PanelNoteEntry[]> {
  const hidden = await listPrivate(context.vault);
  const daily = todaysDaily(context);
  return rows
    .filter((row) => !isPrivate(hidden, row.path) && !indexedNever(row.fm))
    .slice(0, PANEL_NOTE_LIMIT)
    .map((row) => ({
      path: row.path,
      title: row.title ?? row.path,
      updated_at: new Date(row.mtime).toISOString(),
      daily: row.path === daily,
    }));
}

/**
 * The Realm's notes, most recently edited first, with today's Daily Note
 * flagged and included even when it sits outside the Realm. Private notes are
 * left out. With no Realm in front the list is empty.
 */
export async function listPanelNotes(
  context: PanelNoteContext,
): Promise<{ realm: string | null; notes: PanelNoteEntry[] }> {
  const realm = activeRealm(context.database);
  if (realm === null) return { realm: null, notes: [] };
  const rows = context.database
    .query(
      `SELECT path, title, mtime, frontmatter_json AS fm FROM notes
        WHERE substr(path, 1, ?) = ? OR path = ?
        ORDER BY mtime DESC`,
    )
    .all(realm.length + 1, `${realm}/`, todaysDaily(context)) as Row[];
  return { realm, notes: await toEntries(context, rows) };
}

/**
 * Full-text search over the Realm's notes through the same FTS5 index the app
 * uses. The Realm filter is in the query, not applied to a capped result
 * afterwards, so other Realms' matches cannot crowd this one's out.
 */
export async function searchPanelNotes(
  context: PanelNoteContext,
  query: string,
): Promise<{ notes: PanelNoteEntry[] }> {
  const realm = requireRealm(context.database);
  const needle = query.trim();
  const match = needle.length < 2 ? undefined : toFtsQuery(needle);
  if (!match) return { notes: [] };
  try {
    const rows = context.database
      .query(
        `SELECT n.path AS path, n.title AS title, n.mtime AS mtime, n.frontmatter_json AS fm
           FROM notes_fts f JOIN notes n ON n.path = f.path
          WHERE notes_fts MATCH ? AND (substr(n.path, 1, ?) = ? OR n.path = ?)
          ORDER BY rank
          LIMIT ?`,
      )
      .all(match, realm.length + 1, `${realm}/`, todaysDaily(context), PANEL_NOTE_LIMIT * 2) as Row[];
    return { notes: await toEntries(context, rows) };
  } catch {
    // FTS5 may still reject a query; no results beats a failed request.
    return { notes: [] };
  }
}

/** Reads one note the panel may open. A `steward: never` note is refused from its own text. */
export async function readPanelNote(context: PanelNoteContext, value: unknown) {
  const relative = await allowedNote(context, value);
  const note = await readNote(context.vault, relative);
  if (stewardNever(note.content)) throw refused();
  return note;
}

/** The most folders `panel.folder.list` returns; a select has no use for more. */
export const PANEL_FOLDER_LIMIT = 500;

/**
 * Every folder under the active Realm, empty ones included, as vault-relative
 * POSIX paths sorted by name, for the "+ New note" folder select (issue #142).
 * The Realm folder itself is left out; the panel offers it as "Realm root".
 *
 * It reads the disk, not the index, because the index only knows folders that
 * hold notes. The limits match the note commands: a dot folder is never
 * entered (so nothing under it is listed), each folder goes through the vault
 * guard and must come back as itself (so a link out of the Realm is dropped),
 * and a folder under the vault's private `.gitignore` block is left out. The
 * Realm is the app's, never the payload's.
 */
export async function listPanelFolders(context: PanelNoteContext): Promise<{ realm: string; folders: string[] }> {
  const realm = requireRealm(context.database);
  const hidden = await listPrivate(context.vault);
  const found: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    let children: string[];
    try {
      const entries = await readdir(path.join(context.vault, ...folder.split("/")), { withFileTypes: true });
      // `isDirectory()` is false for a link, so a link is never followed from here.
      children = entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name)
        .sort();
    } catch {
      return;
    }
    for (const name of children) {
      if (found.length >= PANEL_FOLDER_LIMIT) return;
      const relative = `${folder}/${name}`;
      if (isPrivate(hidden, relative)) continue;
      try {
        const resolved = await resolveVaultEntry(context.vault, relative, "folder");
        if (resolved.relative !== relative) continue;
      } catch {
        continue;
      }
      found.push(relative);
      await walk(relative);
    }
  };
  await walk(realm);
  return { realm, folders: found.sort() };
}

/** Longest single file or folder name, and longest whole path, a panel may create. */
const NAME_MAX = 120;
const PATH_MAX = 240;

/**
 * The lexical rules for a path the panel asks to create, on top of the vault
 * guard's. `.`, `..` and empty segments are left to that guard (so they come
 * back `forbidden`, like any traversal); this refuses the rest that would make
 * a poor or hidden note: a leading dot (`.realm.md` included), characters
 * Windows cannot hold, a blank stem, and names too long to sync.
 */
function checkNewName(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > PATH_MAX) {
    throw new OperationError("invalid_payload", "A note path is required (up to 240 characters)");
  }
  const bad = (reason: string): never => {
    throw new OperationError("invalid_payload", reason);
  };
  const segments = value.split("/");
  segments.forEach((segment, index) => {
    if (segment === "" || segment === "." || segment === "..") return;
    if (segment.startsWith(".")) bad("A name cannot start with a dot");
    if (/[<>"|?*]/.test(segment)) bad('A name cannot contain < > " | ? or *');
    if (segment.length > NAME_MAX) bad("A name is too long");
    if (index === segments.length - 1 && segment.replace(/\.md$/, "").trim() === "") bad("A note needs a name");
  });
  return value.endsWith(".md") ? value : `${value}.md`;
}

/**
 * Creates one new note the panel names, inside the active Realm. The path
 * goes through the same checks as read and save (canonical resolution, Realm
 * prefix, Private) before anything is written, and an existing file is refused
 * as `note_exists` rather than overwritten. The new note starts with a title
 * line, and the returned note carries the version autosave quotes next.
 */
export async function createPanelNote(context: PanelNoteContext, value: unknown) {
  const requested = checkNewName(value);
  const realm = requireRealm(context.database);
  let relative: string;
  try {
    ({ relative } = await resolveVaultNote(context.vault, requested));
  } catch {
    throw refused();
  }
  if (!relative.startsWith(`${realm}/`)) throw refused();
  if (isPrivate(await listPrivate(context.vault), relative)) throw refused();
  // A hidden note must not answer "already exists", which would confirm it is there.
  const existing = await readNote(context.vault, relative).catch(() => undefined);
  if (existing && stewardNever(existing.content)) throw refused();
  const title = (relative.split("/").pop() ?? relative).replace(/\.md$/, "");
  return createNoteAndIndex(context, relative, `# ${title}\n\n`);
}

/**
 * Saves one existing note the panel may open. `baseVersion` is required: the
 * panel edits a copy it read, so a file that changed underneath is refused
 * with `note_conflict` instead of overwritten. The panel cannot create files
 * here, and cannot overwrite a `steward: never` note.
 */
export async function savePanelNote(
  context: PanelNoteContext,
  value: unknown,
  content: string,
  baseVersion: string | undefined,
) {
  if (baseVersion === undefined) {
    throw new OperationError("invalid_payload", '"baseVersion" is required to save from the side panel');
  }
  const relative = await allowedNote(context, value);
  // `readNote` throws not-found for a missing file, so a save never creates one.
  const current = await readNote(context.vault, relative);
  if (stewardNever(current.content)) throw refused();
  return saveNoteAndIndex(context, relative, content, baseVersion);
}
