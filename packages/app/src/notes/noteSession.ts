import { useEffect, useState, useSyncExternalStore } from "react";
import type { Note } from "@ascend/shared";
import { api, ApiError, describeError, type ErrorReport } from "../api";

/**
 * The open note, owned in one place (issue #42).
 *
 * Before this module the open note's path, text, draft, saved baseline and
 * save state lived in `App.tsx` and were changed from about eight call sites
 * with no ordering between them. Each of these lost typing: a write that
 * rewrote the open note (a Task Pool commit into today's Daily) was never read
 * back, so the next keystroke saved the old text over it; a save that failed
 * let navigation carry on and drop the draft; and a late save of one note
 * could set the baseline while another was open.
 *
 * The rules this module keeps:
 *
 * - Every save, open, close and write runs on one queue, one at a time, so a
 *   save always pairs a note's text with that note's path and base version.
 * - A save quotes the version it was based on (#40). A 409 is not an error to
 *   show: it means the file changed underneath, and is reconciled like any
 *   other external change.
 * - Reconciling a newer file: a clean editor takes it. A dirty editor merges
 *   it with what was typed when the two touched different parts of the note,
 *   and otherwise enters a conflict that keeps the typing, stops autosave and
 *   blocks navigation until the user picks a version. Typing is never lost.
 * - Opening, closing or leaving a note saves it first. When that save fails
 *   or the note is in conflict, the navigation does not happen.
 */

/** What the status row reports about the open note. */
export type SaveState = "saved" | "saving" | "unsaved" | "conflict";

/** The open note as the interface draws it. A new object on every change. */
export interface NoteSessionSnapshot {
  /** The open note's vault path, or null when nothing is open. */
  path: string | null;
  /** The note as last read from or written to disk: title, tags, properties. */
  note: Note;
  /** What the editor holds, which may be ahead of `note.content`. */
  draft: string;
  /** True when the draft holds text not yet on disk. */
  dirty: boolean;
  saveState: SaveState;
  /**
   * The file as it now is on disk, when it changed under unsaved typing that
   * could not be merged with it. Null otherwise.
   */
  conflict: Note | null;
}

/** The two requests the session makes; tests pass a fake. */
export interface NoteSessionClient {
  read: (path: string) => Promise<Note>;
  save: (
    path: string,
    content: string,
    baseVersion: string | undefined,
    options: { keepalive: boolean },
  ) => Promise<Note>;
}

/** How the session reaches the Service and the error banner. */
export interface NoteSessionOptions {
  client?: NoteSessionClient | undefined;
  /** Shows an error; the session has already decided what it means. */
  onError: (report: ErrorReport) => void;
}

/** How a save was asked for. */
export interface FlushOptions {
  /** Sent as the page hides: lets the request outlive the page (`fetch` keepalive). */
  keepalive?: boolean | undefined;
}

/** The open note's owner. See the module comment for the rules it keeps. */
export interface NoteSession {
  /** The current state, the same object until something changes. */
  snapshot: () => NoteSessionSnapshot;
  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  /**
   * Saves the open note, then opens `path`. Resolves false when the save
   * failed, the note is in conflict, or a later `open` superseded this one;
   * the open note then stays open. Opening the note already open re-reads it.
   * A failed read rejects.
   */
  open: (path: string) => Promise<boolean>;
  /** Saves the open note, then leaves nothing open. False when the save could not be made. */
  close: () => Promise<boolean>;
  /** Forgets the open note without saving it, for a note that was just deleted. */
  discard: () => void;
  /** The editor changed. Autosave picks it up; see `useNoteSession`. */
  edit: (draft: string) => void;
  /** Saves the draft. False when it could not be saved; the reason is already reported. */
  flush: (options?: FlushOptions) => Promise<boolean>;
  /**
   * Re-reads the open note and reconciles it with the draft. Called after
   * every write that may have touched the open note, and on `index.changed`.
   * A read that fails rejects; a note that has gone is left to the caller's
   * reload, which moves the user off it.
   */
  refresh: () => Promise<void>;
  /**
   * A write to `path` that answers with the note as it now is (a tag change,
   * say). The draft is saved first, `work` gets the version it is based on,
   * and the note it returns is reconciled with anything typed while it ran.
   * False, with nothing written, when the draft could not be saved first or
   * `path` is no longer the open note: a tags field that commits as its note
   * is left must not write to the note opened next.
   */
  write: (path: string, work: (baseVersion: string | undefined) => Promise<Note>) => Promise<boolean>;
  /**
   * Settles a conflict. "mine" saves the draft over the newer file; "theirs"
   * drops the draft and takes the file.
   */
  resolve: (choice: "mine" | "theirs") => Promise<boolean>;
}

/** The note shown when nothing is open. */
export const EMPTY_NOTE: Note = {
  path: "",
  id: undefined,
  title: "",
  content: "",
  realm: "Core",
  updated_at: "",
};

/**
 * Above this many characters a save on hide goes without `keepalive`:
 * browsers refuse a keepalive request whose body passes 64 KiB, and a
 * refused request saves nothing at all.
 */
const KEEPALIVE_LIMIT = 60_000;

const DEFAULT_CLIENT: NoteSessionClient = {
  read: (path) => api.notes(path),
  save: (path, content, baseVersion, options) => api.saveNote(path, content, baseVersion, options),
};

/** One region of `base` that an edit replaced: `[start, end)` became `text`. */
interface Region {
  start: number;
  end: number;
  text: string;
}

/**
 * The single span of `base` that differs in `next`, found by trimming the
 * common prefix and suffix. Several edits collapse into one span covering
 * them all, which only makes a merge more cautious, never wrong.
 */
function changedRegion(base: string, next: string): Region {
  const limit = Math.min(base.length, next.length);
  let start = 0;
  while (start < limit && base[start] === next[start]) start += 1;
  let tail = 0;
  while (tail < limit - start && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
  return { start, end: base.length - tail, text: next.slice(start, next.length - tail) };
}

/**
 * Merges two edits of the same text: `ours` (the draft) and `theirs` (the
 * file as it now is), both made from `base`. Returns null when they touched
 * the same part of the note, where picking one would drop the other.
 *
 * Regions that merely meet are treated as overlapping, because two insertions
 * at one point have no order either side would agree to. This is deliberately
 * small: it settles the common case, a Service write (a committed task, a
 * stamped block id, a tag) in one place and typing in another, and hands
 * everything else to the user.
 */
export function mergeText(base: string, ours: string, theirs: string): string | null {
  if (ours === base || ours === theirs) return theirs;
  if (theirs === base) return ours;
  const mine = changedRegion(base, ours);
  const other = changedRegion(base, theirs);
  const [first, second] = mine.start <= other.start ? [mine, other] : [other, mine];
  if (first.end >= second.start) return null;
  return (
    base.slice(0, first.start) +
    first.text +
    base.slice(first.end, second.start) +
    second.text +
    base.slice(second.end)
  );
}

/** The mutable state behind the snapshot. Only this module touches it. */
interface State {
  path: string | null;
  note: Note;
  /** What is on disk as far as this tab knows: the text the draft is based on. */
  base: string;
  version: string | undefined;
  draft: string;
  conflict: Note | null;
  saving: boolean;
}

function blank(): State {
  return { path: null, note: EMPTY_NOTE, base: "", version: undefined, draft: "", conflict: null, saving: false };
}

/**
 * Creates the open note's owner. Plain functions over one state object, so
 * the rules can be tested without React; `useNoteSession` wraps it.
 */
export function createNoteSession({ client = DEFAULT_CLIENT, onError }: NoteSessionOptions): NoteSession {
  let state = blank();
  let snap = toSnapshot(state);
  const listeners = new Set<() => void>();
  /**
   * Bumped whenever the open note is replaced or forgotten, so a request
   * that started for one note can tell, when it lands, that another is open.
   */
  let generation = 0;
  /** Bumped by every `open`, so only the latest one requested lands. */
  let latestOpen = 0;
  let queue: Promise<unknown> = Promise.resolve();

  function toSnapshot(from: State): NoteSessionSnapshot {
    const dirty = from.draft !== from.base;
    return {
      path: from.path,
      note: from.note,
      draft: from.draft,
      dirty,
      conflict: from.conflict,
      saveState: from.conflict ? "conflict" : from.saving ? "saving" : dirty ? "unsaved" : "saved",
    };
  }

  function set(patch: Partial<State>): void {
    state = { ...state, ...patch };
    snap = toSnapshot(state);
    for (const listener of listeners) listener();
  }

  /** Runs `task` after everything queued before it, whether that succeeded or not. */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  /** Makes `note` the open note, on disk and in the editor alike. */
  function adopt(note: Note): void {
    if (note.path !== state.path) generation += 1;
    set({
      path: note.path,
      note,
      base: note.content,
      version: note.version,
      draft: note.content,
      conflict: null,
    });
  }

  /**
   * The file is now `theirs`. A clean editor takes it; a dirty one merges it
   * with the typing or, when the two overlap, holds both as a conflict.
   */
  function reconcile(theirs: Note): void {
    if (theirs.path !== state.path) return;
    // Our own save, read back: nothing moved underneath.
    if (theirs.version !== undefined && theirs.version === state.version && !state.conflict) {
      set({ note: theirs });
      return;
    }
    if (state.draft === state.base) {
      adopt(theirs);
      return;
    }
    const merged = mergeText(state.base, state.draft, theirs.content);
    if (merged === null) {
      set({ conflict: theirs });
      return;
    }
    set({ note: theirs, base: theirs.content, version: theirs.version, draft: merged, conflict: null });
  }

  function reportConflict(path: string): void {
    onError({
      message: `${path} changed on disk while you were typing, in the same place you typed.`,
      hint: "Your text is still in the editor. Choose which version to keep above the note before leaving it.",
    });
  }

  /**
   * One save, run on the queue. A 409 is reconciled and, when the typing
   * merged cleanly, the save is made once more on the new base.
   */
  async function save(options: FlushOptions, retry = true): Promise<boolean> {
    const { path, draft, version } = state;
    if (path === null || draft === state.base) return true;
    if (state.conflict) {
      reportConflict(path);
      return false;
    }
    const mine = generation;
    set({ saving: true });
    let saved: Note;
    try {
      saved = await client.save(path, draft, version, {
        keepalive: options.keepalive === true && draft.length < KEEPALIVE_LIMIT,
      });
    } catch (caught) {
      set({ saving: false });
      if (mine !== generation) return true;
      if (caught instanceof ApiError && caught.status === 409) {
        const current = (caught.details as { current?: Note | null } | undefined)?.current;
        if (!current) {
          onError({
            message: `${path} was deleted outside Ascend since you opened it, so your edit was not saved.`,
            hint: "Your text is still in the editor. Copy it somewhere before leaving the note.",
          });
          return false;
        }
        reconcile(current);
        if (state.conflict) {
          reportConflict(path);
          return false;
        }
        return retry ? save(options, false) : false;
      }
      onError(describeError(caught, `Unable to save ${path}`));
      return false;
    }
    if (mine !== generation) return true;
    // Only the text actually written becomes the base; typing may have gone
    // on while the request was out, and stays a draft.
    set({ saving: false, note: saved, base: draft, version: saved.version });
    return true;
  }

  return {
    snapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open: (path) => {
      const ticket = (latestOpen += 1);
      return enqueue(async () => {
        if (ticket !== latestOpen) return false;
        // Opening the note already open is a re-read, as after a workspace
        // reload. It does not save first: the draft is reconciled with what
        // is on disk, and autosave carries it from there.
        if (path === state.path) {
          const mine = generation;
          const note = await client.read(path);
          if (mine === generation && ticket === latestOpen) reconcile(note);
          return true;
        }
        if (!(await save({}))) return false;
        const note = await client.read(path);
        // A later `open`, or a Realm switch's, asked for another note while
        // this one was being read.
        if (ticket !== latestOpen) return false;
        // Typing during the read belongs to the note being left.
        if (!(await save({}))) return false;
        adopt(note);
        return true;
      });
    },
    close: () => {
      latestOpen += 1;
      return enqueue(async () => {
        if (!(await save({}))) return false;
        generation += 1;
        state = blank();
        set({});
        return true;
      });
    },
    discard: () => {
      latestOpen += 1;
      generation += 1;
      state = blank();
      set({});
    },
    edit: (draft) => {
      if (state.path === null || draft === state.draft) return;
      set({ draft });
    },
    flush: (options = {}) => enqueue(() => save(options)),
    refresh: () =>
      enqueue(async () => {
        const { path } = state;
        if (path === null) return;
        const mine = generation;
        let note: Note;
        try {
          note = await client.read(path);
        } catch (caught) {
          // Gone: the workspace reload that follows moves the user off it.
          if (caught instanceof ApiError && caught.status === 404) return;
          throw caught;
        }
        if (mine === generation) reconcile(note);
      }),
    write: (path, work) =>
      enqueue(async () => {
        if (path !== state.path) return false;
        if (!(await save({}))) return false;
        const mine = generation;
        const note = await work(state.version);
        if (mine === generation) reconcile(note);
        return true;
      }),
    resolve: (choice) =>
      enqueue(async () => {
        const theirs = state.conflict;
        if (!theirs) return true;
        if (choice === "theirs") {
          adopt(theirs);
          return true;
        }
        // The draft now stands on the newer file, so its save is not stale.
        set({ note: theirs, base: theirs.content, version: theirs.version, conflict: null });
        return save({});
      }),
  };
}

/** How long typing rests before it is saved. */
const AUTOSAVE_MS = 700;

/**
 * The open note for a React tree: the session, its current snapshot, and the
 * effects that save on their own — after a pause in typing, as the page hides
 * (with `keepalive`), and the `beforeunload` guard while anything is unsaved.
 */
export function useNoteSession(options: NoteSessionOptions): {
  session: NoteSession;
  current: NoteSessionSnapshot;
} {
  // Created once; `onError` is read through a ref-like closure below so a new
  // callback each render does not make a new session.
  const [holder] = useState(() => {
    const box = { onError: options.onError };
    const session = createNoteSession({
      ...(options.client ? { client: options.client } : {}),
      onError: (report) => box.onError(report),
    });
    return { box, session };
  });
  holder.box.onError = options.onError;
  const { session } = holder;
  const current = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);

  // Autosave. Not while in conflict: a save then would only report the
  // conflict again on every keystroke.
  const waiting = current.path !== null && current.dirty && current.conflict === null;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => void session.flush(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [session, waiting, current.draft]);

  // Leaving the tab is the last chance to write; the Service may not see
  // this window again for hours. `keepalive` lets the save outlive the page.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void session.flush({ keepalive: true });
    };
    window.addEventListener("blur", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("blur", onHide);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [session]);

  // Closing or reloading the tab with typing not yet on disk asks first.
  const unsafe = current.dirty || current.conflict !== null;
  useEffect(() => {
    if (!unsafe) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older Chromium shows the prompt only when this is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsafe]);

  return { session, current };
}
