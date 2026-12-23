/**
 * The side panel's files (issue #129): the messages between the panel page and
 * its worker, and the autosave rule. No DOM and no chrome API, so it runs
 * under `bun test`.
 *
 * The panel never names a Service command or a Realm. It says what it wants
 * (`list`, `search`, `read`, `save`); `filesPayload` and `FILES_COMMANDS` pick
 * the command and build the payload, and they carry only the fields the
 * Service needs. The Service then applies the Realm, path and Private-note
 * limits itself (`panel-notes.ts`): this file narrows what a panel page can
 * say, it does not decide what may be opened.
 */

/** The Service commands the files feature may call, and no others. */
export const FILES_COMMANDS = {
  list: "panel.note.list",
  search: "panel.note.search",
  read: "panel.note.read",
  save: "panel.note.save",
} as const;

/** Longest note the panel will send in one save, in characters. */
export const FILES_CONTENT_MAX = 2_000_000;

/** Longest path or search text a request may carry. */
const TEXT_MAX = 1_024;

/** Panel to worker. */
export type FilesRequest =
  | { type: "files"; id: string; op: "list" }
  | { type: "files"; id: string; op: "search"; query: string }
  | { type: "files"; id: string; op: "read"; path: string }
  | { type: "files"; id: string; op: "save"; path: string; content: string; baseVersion: string };

/** One note in the picker, as the Service listed it. */
export interface FileEntry {
  path: string;
  title: string;
  updatedAt: string;
  daily: boolean;
}

/** A note as the editor holds it. `version` is the `baseVersion` of the next save. */
export interface OpenNote {
  path: string;
  content: string;
  version: string;
}

/** Worker to panel: the answer to one `FilesRequest`. */
export type FilesMessage =
  | { type: "files-result"; id: string; ok: true; op: "list" | "search"; notes: FileEntry[] }
  | { type: "files-result"; id: string; ok: true; op: "read" | "save"; note: OpenNote }
  | { type: "files-result"; id: string; ok: false; op: FilesRequest["op"]; error: string; code: string };

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

/** Narrows a raw port message to a files request. Anything malformed is dropped. */
export function parseFilesRequest(value: unknown): FilesRequest | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.type !== "files") return undefined;
  const id = text(raw.id, 200);
  if (id === undefined) return undefined;
  switch (raw.op) {
    case "list":
      return { type: "files", id, op: "list" };
    case "search": {
      const query = text(raw.query, TEXT_MAX);
      return query === undefined ? undefined : { type: "files", id, op: "search", query };
    }
    case "read": {
      const path = text(raw.path, TEXT_MAX);
      return path === undefined ? undefined : { type: "files", id, op: "read", path };
    }
    case "save": {
      const path = text(raw.path, TEXT_MAX);
      const baseVersion = text(raw.baseVersion, 200);
      // An empty note is a valid note, so `content` may be "".
      if (path === undefined || baseVersion === undefined) return undefined;
      if (typeof raw.content !== "string" || raw.content.length > FILES_CONTENT_MAX) return undefined;
      return { type: "files", id, op: "save", path, content: raw.content, baseVersion };
    }
    default:
      return undefined;
  }
}

/** The Service payload for a request: only the fields the command reads, never a Realm. */
export function filesPayload(request: FilesRequest): Record<string, unknown> {
  switch (request.op) {
    case "list":
      return {};
    case "search":
      return { query: request.query };
    case "read":
      return { path: request.path };
    case "save":
      return { path: request.path, content: request.content, baseVersion: request.baseVersion };
  }
}

function entries(value: unknown): FileEntry[] | undefined {
  const notes = (value as { notes?: unknown } | null)?.notes;
  if (!Array.isArray(notes)) return undefined;
  const found: FileEntry[] = [];
  for (const item of notes) {
    if (typeof item !== "object" || item === null) continue;
    const { path, title, updated_at: updatedAt, daily } = item as Record<string, unknown>;
    if (typeof path !== "string" || typeof title !== "string") continue;
    found.push({ path, title, updatedAt: typeof updatedAt === "string" ? updatedAt : "", daily: daily === true });
  }
  return found;
}

function openNote(value: unknown): OpenNote | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { path, content, version } = value as Record<string, unknown>;
  if (typeof path !== "string" || typeof content !== "string" || typeof version !== "string") return undefined;
  return { path, content, version };
}

/**
 * Runs one request against the Service and shapes the answer for the panel. A
 * Service refusal comes back as `ok: false` with its code (`forbidden`,
 * `note_conflict`, ...); the panel shows plain text for it.
 */
export async function runFiles(
  request: (type: string, payload: Record<string, unknown>) => Promise<unknown>,
  files: FilesRequest,
): Promise<FilesMessage> {
  const { id, op } = files;
  const failed = (error: string, code: string): FilesMessage => ({ type: "files-result", id, ok: false, op, error, code });
  try {
    const answer = await request(FILES_COMMANDS[op], filesPayload(files));
    if (op === "list" || op === "search") {
      const notes = entries(answer);
      return notes ? { type: "files-result", id, ok: true, op, notes } : failed("Unexpected answer", "bad_answer");
    }
    const note = openNote(answer);
    return note ? { type: "files-result", id, ok: true, op, note } : failed("Unexpected answer", "bad_answer");
  } catch (caught) {
    // The connection rejects with the Service's error code as the message.
    const code = caught instanceof Error ? caught.message : "error";
    return failed(filesErrorText(code), code);
  }
}

/** Plain words for a refusal; the panel shows no codes. */
export function filesErrorText(code: string): string {
  switch (code) {
    case "forbidden":
      return "The panel cannot open that note.";
    case "no_realm":
      return "Open a Realm in Ascend to see its notes.";
    case "note_conflict":
      return "This note changed elsewhere, so it was not saved.";
    case "not_found":
    case "note_not_found":
      return "That note no longer exists.";
    case "not_connected":
    case "closed":
    case "timeout":
      return "Ascend is not reachable. Try again in a moment.";
    default:
      return "That did not work. Try again.";
  }
}

/** What the file row says about the autosave. */
export type SaveStatus = "saved" | "saving" | "unsaved" | { error: string };

/** The pause after the last keystroke before a save, in milliseconds. */
export const AUTOSAVE_DELAY_MS = 800;

/** What the autosave controller needs from its host. */
export interface AutosaveDeps {
  /** Saves `content` against `baseVersion`; resolves with the new version or rejects with the refusal. */
  save(path: string, content: string, baseVersion: string): Promise<OpenNote>;
  /** Told whenever the status changes. */
  onStatus(status: SaveStatus): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** The handle the panel holds for the note in the editor. */
export interface Autosave {
  /** Starts tracking a note just read; any pending save of the previous one is dropped. */
  open(note: OpenNote): void;
  /** The text changed: a save follows once typing pauses. */
  edit(content: string): void;
  /** Saves now, if there is anything unsaved. */
  flush(): Promise<void>;
  /** Stops tracking, as when the Realm changes under the editor. */
  close(): void;
}

/**
 * Saves a note about 800 ms after typing stops, each save quoting the version
 * the last read or save returned. One save runs at a time: text typed while it
 * is out is saved by the next one, so a slow answer never overwrites newer
 * text with older. A refused save keeps the typed text and stops retrying
 * until the next keystroke; the conflict screen is a later slice.
 */
export function createAutosave(deps: AutosaveDeps): Autosave {
  let current: OpenNote | undefined;
  let latest = "";
  let saved = "";
  let timer: unknown;
  let running: Promise<void> | undefined;
  // Bumped on open and close, so a save that was out when the note changed cannot touch the new one.
  let epoch = 0;

  const clear = (): void => {
    if (timer !== undefined) deps.clearTimer(timer);
    timer = undefined;
  };

  const run = async (): Promise<void> => {
    if (!current || latest === saved) return;
    const mine = epoch;
    const sending = latest;
    const target = current;
    deps.onStatus("saving");
    try {
      const note = await deps.save(target.path, sending, target.version);
      if (mine !== epoch) return;
      current = { path: target.path, content: sending, version: note.version };
      saved = sending;
      deps.onStatus(latest === saved ? "saved" : "unsaved");
      if (latest !== saved) await run();
    } catch (caught) {
      if (mine !== epoch) return;
      deps.onStatus({ error: caught instanceof Error ? caught.message : "Could not save" });
    }
  };

  const start = (): Promise<void> => {
    running ??= run().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    open(note) {
      clear();
      epoch += 1;
      current = note;
      latest = note.content;
      saved = note.content;
      deps.onStatus("saved");
    },
    edit(content) {
      if (!current) return;
      latest = content;
      clear();
      if (latest === saved) {
        deps.onStatus("saved");
        return;
      }
      deps.onStatus("unsaved");
      timer = deps.setTimer(() => {
        timer = undefined;
        void start();
      }, AUTOSAVE_DELAY_MS);
    },
    async flush() {
      clear();
      await start();
    },
    close() {
      clear();
      epoch += 1;
      current = undefined;
      latest = "";
      saved = "";
    },
  };
}

/** The two spaces a Tab inserts: Markdown source has no tab stops to honour. */
export const INDENT = "  ";
