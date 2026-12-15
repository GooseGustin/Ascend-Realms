import type { Database } from "bun:sqlite";

/**
 * Where the user was: the Realm in front, the note last open in each Realm,
 * and the notes each Realm has open as tabs. The app tab reads it on load, so a tab the browser discarded, or a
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
}

const KEY = "view_state";

/** Keeps only the shape the app relies on; anything else is dropped. */
export function normaliseViewState(input: unknown): ViewState {
  const source = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const notes: Record<string, string> = {};
  if (typeof source.notes === "object" && source.notes !== null && !Array.isArray(source.notes)) {
    for (const [realm, path] of Object.entries(source.notes as Record<string, unknown>)) {
      if (typeof path === "string" && path !== "") notes[realm] = path;
    }
  }
  const tabs: Record<string, string[]> = {};
  if (typeof source.tabs === "object" && source.tabs !== null && !Array.isArray(source.tabs)) {
    for (const [realm, list] of Object.entries(source.tabs as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const paths = [...new Set(list.filter((item): item is string => typeof item === "string" && item !== ""))];
      if (paths.length > 0) tabs[realm] = paths;
    }
  }
  return {
    realm: typeof source.realm === "string" && source.realm !== "" ? source.realm : null,
    notes,
    tabs,
  };
}

/** The stored view state, or an empty one. */
export function readViewState(database: Database): ViewState {
  const row = database.query("SELECT value FROM meta WHERE key = ?").get(KEY) as {
    value?: string;
  } | null;
  if (!row?.value) return { realm: null, notes: {}, tabs: {} };
  try {
    return normaliseViewState(JSON.parse(row.value));
  } catch {
    return { realm: null, notes: {}, tabs: {} };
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
