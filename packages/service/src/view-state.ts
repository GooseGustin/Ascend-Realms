import type { Database } from "bun:sqlite";

/**
 * Where the user was: the Realm in front, the note last open in each Realm,
 * the notes each Realm has open as tabs, and which widgets they collapsed. The app tab reads it on load, so a tab the browser discarded, or a
 * page reload, comes back to the same Realm and note instead of Core with
 * nothing open.
 *
 * It is app state, so it lives in the SQLite cache's `meta` table beside the
 * pins, not in the browser, which the Service cannot reach and which would
 * not follow the user to another browser. Losing it costs a click, so a
 * value that does not parse reads as empty.
 */
export interface ViewState {
  realm: string | null;
  /** Realm path to the vault-relative path of the note last open there. */
  notes: Record<string, string>;
  /**
   * Realm path to the notes open as tabs there, in tab order. Tabs stay open
   * until the user closes them, so a reload must not close them either.
   */
  tabs: Record<string, string[]>;
  /**
   * Realm path to widget key to whether the user collapsed that widget
   * (`true`) or expanded it (`false`) on the Realm page (ADR-0035). It lives
   * here, not in `.realm.md`, because rewriting the config on every click
   * would churn git with an auto-commit per toggle. A widget with no entry
   * starts from its `open:` in `.realm.md`.
   */
  collapsed: Record<string, Record<string, boolean>>;
  /**
   * Vault-relative folder path to whether the user expanded it (`true`) or
   * collapsed it (`false`) in the file explorer. A folder with no entry is
   * one the user never toggled, so the app's default applies: collapsed,
   * unless a note open as a tab is inside it.
   */
  folders: Record<string, boolean>;
  /**
   * Note path to where the reader left it: the editor's scroll offset and
   * cursor. The app restores it when the note comes back, and it is dropped
   * or rekeyed with the note.
   */
  positions: Record<string, ReadingPosition>;
  /**
   * Note path to `true` for each note the user locked read-only in the editor.
   * It is the editor's guard only: the Service and the other widgets still
   * write to a locked note. It lives here, not in the note's frontmatter, so
   * the vault stays free of app state. Dropped or rekeyed with the note.
   */
  locked: Record<string, true>;
}

/** Where a note was left: scroll offset in pixels, and the selection as document offsets. */
export interface ReadingPosition {
  scrollTop: number;
  anchor: number;
  head: number;
}

/** The most notes whose position is kept; the oldest entries go first. */
export const MAX_POSITIONS = 200;

/** The most locked notes kept; the oldest entries go first. */
export const MAX_LOCKED = 500;

/** The view state of a machine that has saved nothing. */
export function emptyViewState(): ViewState {
  return { realm: null, notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} };
}

const KEY = "view_state";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keeps only the shape the app relies on; anything else is dropped. */
export function normaliseViewState(input: unknown): ViewState {
  const source = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  // Every map here is built with Object.fromEntries, never by assignment: a
  // Realm or widget key is user text, and assigning to `__proto__` would
  // replace the object's prototype instead of storing an entry.
  const notes: Record<string, string> = Object.fromEntries(
    (isRecord(source.notes) ? Object.entries(source.notes) : []).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
    ),
  );
  const tabs: Record<string, string[]> = Object.fromEntries(
    (isRecord(source.tabs) ? Object.entries(source.tabs) : []).flatMap(([realm, list]) => {
      if (!Array.isArray(list)) return [];
      const paths = [...new Set(list.filter((item): item is string => typeof item === "string" && item !== ""))];
      return paths.length > 0 ? [[realm, paths] as const] : [];
    }),
  );
  const collapsed: Record<string, Record<string, boolean>> = Object.fromEntries(
    (isRecord(source.collapsed) ? Object.entries(source.collapsed) : []).flatMap(([realm, widgets]) => {
      if (realm === "" || !isRecord(widgets)) return [];
      const kept = Object.entries(widgets).filter(
        (entry): entry is [string, boolean] => entry[0] !== "" && typeof entry[1] === "boolean",
      );
      // An empty map says nothing, so it is not stored.
      return kept.length > 0 ? [[realm, Object.fromEntries(kept)] as const] : [];
    }),
  );
  const folders: Record<string, boolean> = Object.fromEntries(
    (isRecord(source.folders) ? Object.entries(source.folders) : []).filter(
      (entry): entry is [string, boolean] => entry[0] !== "" && typeof entry[1] === "boolean",
    ),
  );
  const isOffset = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  const positions: Record<string, ReadingPosition> = Object.fromEntries(
    (isRecord(source.positions) ? Object.entries(source.positions) : [])
      .flatMap(([path, value]) => {
        if (path === "" || !isRecord(value)) return [];
        const { scrollTop, anchor, head } = value;
        if (!isOffset(scrollTop) || !isOffset(anchor) || !isOffset(head)) return [];
        return [[path, { scrollTop, anchor, head }] as const];
      })
      .slice(-MAX_POSITIONS),
  );
  // A lock is present or absent: only `true` counts, so an old or hand-edited
  // value of any other kind reads as unlocked, the safe direction to fail.
  const locked: Record<string, true> = Object.fromEntries(
    (isRecord(source.locked) ? Object.entries(source.locked) : [])
      .filter(([path, value]) => path !== "" && value === true)
      .map(([path]) => [path, true as const])
      .slice(-MAX_LOCKED),
  );
  return {
    realm: typeof source.realm === "string" && source.realm !== "" ? source.realm : null,
    notes,
    tabs,
    collapsed,
    folders,
    positions,
    locked,
  };
}

/** The stored view state, or an empty one. */
export function readViewState(database: Database): ViewState {
  const row = database.query("SELECT value FROM meta WHERE key = ?").get(KEY) as {
    value?: string;
  } | null;
  if (!row?.value) return emptyViewState();
  try {
    return normaliseViewState(JSON.parse(row.value));
  } catch {
    return emptyViewState();
  }
}

/** Replaces the stored view state and returns what was stored. */
export function writeViewState(database: Database, input: unknown): ViewState {
  const state = normaliseViewState(input);
  database.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", [KEY, JSON.stringify(state)]);
  return state;
}

/**
 * The pinned notes, global and capped at three (DESIGN.md §5). Kept in the
 * same `meta` table as the view state, and for the same reason.
 */
export function readPins(database: Database): string[] {
  const row = database.query("SELECT value FROM meta WHERE key = 'pins'").get() as {
    value?: string;
  } | null;
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((pin): pin is string => typeof pin === "string")
      : [];
  } catch {
    return [];
  }
}

/** Replaces the pins, keeping at most three paths. */
export function writePins(database: Database, pins: readonly string[]): string[] {
  const kept = pins.filter((pin) => typeof pin === "string").slice(0, 3);
  database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('pins', ?)", [JSON.stringify(kept)]);
  return kept;
}
