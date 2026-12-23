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
  create: "panel.note.create",
  folders: "panel.folder.list",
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
  | { type: "files"; id: string; op: "save"; path: string; content: string; baseVersion: string }
  | { type: "files"; id: string; op: "create"; path: string }
  | { type: "files"; id: string; op: "folders" };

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
  | { type: "files-result"; id: string; ok: true; op: "read" | "save" | "create"; note: OpenNote }
  | { type: "files-result"; id: string; ok: true; op: "folders"; folders: string[] }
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
    case "create": {
      const path = text(raw.path, TEXT_MAX);
      return path === undefined ? undefined : { type: "files", id, op: "create", path };
    }
    case "folders":
      return { type: "files", id, op: "folders" };
    default:
      return undefined;
  }
}

/** The Service payload for a request: only the fields the command reads, never a Realm. */
export function filesPayload(request: FilesRequest): Record<string, unknown> {
  switch (request.op) {
    case "list":
    case "folders":
      return {};
    case "search":
      return { query: request.query };
    case "read":
    case "create":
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
    if (op === "folders") {
      const list = (answer as { folders?: unknown } | null)?.folders;
      return Array.isArray(list)
        ? { type: "files-result", id, ok: true, op, folders: list.filter((item): item is string => typeof item === "string") }
        : failed("Unexpected answer", "bad_answer");
    }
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
    case "note_exists":
      return "A note with that name already exists.";
    case "invalid_payload":
      return "That name cannot be used. Avoid dots at the start and < > \" | ? *.";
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

/**
 * The path to ask the Service to create: the Realm, a Realm-relative folder
 * ("" for the Realm root) and a typed name. Returns `undefined` for an empty
 * name or one holding a separator, since the folder select, not the name field,
 * is where a folder is chosen. This only shapes the request; the Service
 * validates the name and keeps it inside the Realm.
 */
export function newNotePath(realm: string | null, folder: string, name: string): string | undefined {
  const stem = name.trim();
  if (realm === null || stem === "" || /[\\/]/.test(stem)) return undefined;
  const parts = [realm, ...folder.split("/").filter((part) => part !== ""), stem];
  return parts.join("/");
}

/**
 * The "+ New note" folder choices from the Service's folder list: Realm-relative
 * paths, "" (the Realm root) first. The Service already left out dot folders,
 * Private folders and anything outside the Realm; the prefix test here only
 * strips the Realm name and drops a path that would not carry it.
 */
export function folderOptions(realm: string | null, folders: string[]): string[] {
  const found = new Set<string>();
  if (realm !== null) {
    for (const folder of folders) {
      if (folder.startsWith(`${realm}/`)) found.add(folder.slice(realm.length + 1));
    }
  }
  return ["", ...[...found].sort()];
}

/**
 * What the file row says about the autosave. `conflict` is a refused save
 * (the file changed elsewhere); `offline` is text held in memory while the
 * socket is down.
 */
export type SaveStatus = "saved" | "saving" | "unsaved" | "conflict" | "offline" | { error: string };

/** Worker to panel: some note changed in the vault, so an open note may be stale (issue #130). */
export interface FilesChangedMessage {
  type: "files-changed";
}

/** The pause after the last keystroke before a save, in milliseconds. */
export const AUTOSAVE_DELAY_MS = 800;

/** Error codes that mean "the Service could not be reached", not "the Service said no". */
const UNREACHABLE = new Set(["not_connected", "closed", "timeout"]);

/** A refusal from the Service, keeping its code so the autosave can tell a conflict from the rest. */
export class FilesError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

function codeOf(caught: unknown): string {
  return caught instanceof FilesError ? caught.code : "error";
}

/** What the autosave controller needs from its host. */
export interface AutosaveDeps {
  /** Saves `content` against `baseVersion`; resolves with the new version or rejects with a `FilesError`. */
  save(path: string, content: string, baseVersion: string): Promise<OpenNote>;
  /** Reads the note as it is now, for Reload, Keep mine and the quiet refresh. */
  read(path: string): Promise<OpenNote>;
  /** Told whenever the status changes. */
  onStatus(status: SaveStatus): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** The handle the panel holds for the note in the editor. */
export interface Autosave {
  /** Starts tracking a note just read; any pending save of the previous one is dropped. */
  open(note: OpenNote): void;
  /** The text changed: a save follows once typing pauses (held in memory while offline or in conflict). */
  edit(content: string): void;
  /** Saves now, if there is anything unsaved. */
  flush(): Promise<void>;
  /** Stops tracking, as when the Realm changes under the editor. */
  close(): void;
  /**
   * The typed text that has not reached the file, with its note's path, or
   * `undefined` when there is none (or it equals what the file already holds).
   * Used to rescue the text when the Realm changes (issue #141).
   */
  unsavedText(): { path: string; text: string } | undefined;
  /**
   * True while typed text has not reached the file (pending, refused, held
   * offline or failed). The panel must not replace the editor then.
   */
  hasUnsaved(): boolean;
  /** True while a refused save waits for Reload or Keep mine. */
  inConflict(): boolean;
  /** The socket opened or closed. Coming back flushes held text, still against its base version. */
  setOnline(online: boolean): Promise<void>;
  /** Reload: drops the typed text for the file's current text and version. Resolves with the note, or undefined if nothing is open. */
  reload(): Promise<OpenNote | undefined>;
  /**
   * Keep mine: re-reads the current version and saves the typed text over it
   * with that version. It goes through the same version check as any save, so
   * a file that changed again meanwhile shows the conflict again.
   */
  keepMine(): Promise<void>;
  /**
   * The vault changed: quietly re-reads the open note. Resolves with the new
   * note only when nothing unsaved exists, the version moved and the editor
   * should show it; never with a note that would overwrite typed text.
   */
  refresh(): Promise<OpenNote | undefined>;
}

/**
 * Saves a note about 800 ms after typing stops, each save quoting the version
 * the last read or save returned. One save runs at a time: text typed while it
 * is out is saved by the next one, so a slow answer never overwrites newer
 * text with older.
 *
 * A save refused with `note_conflict` stops the autosave until the user picks
 * Reload or Keep mine; the typed text stays in `latest`. There is deliberately
 * no path that skips the version check. While offline, text is held in memory
 * and flushed when the socket returns.
 */
export function createAutosave(deps: AutosaveDeps): Autosave {
  let current: OpenNote | undefined;
  let latest = "";
  let saved = "";
  let timer: unknown;
  let running: Promise<void> | undefined;
  let online = true;
  let conflict = false;
  // Set by a failed save that was not a conflict: the text is kept, and the next keystroke or flush retries.
  let failed = false;
  // Bumped on open and close, so a save that was out when the note changed cannot touch the new one.
  let epoch = 0;

  const clear = (): void => {
    if (timer !== undefined) deps.clearTimer(timer);
    timer = undefined;
  };

  const dirty = (): boolean => current !== undefined && latest !== saved;

  const run = async (): Promise<void> => {
    if (!current || latest === saved || conflict) return;
    if (!online) {
      deps.onStatus("offline");
      return;
    }
    const mine = epoch;
    const sending = latest;
    const target = current;
    failed = false;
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
      const code = codeOf(caught);
      if (code === "note_conflict") {
        conflict = true;
        deps.onStatus("conflict");
      } else if (UNREACHABLE.has(code)) {
        // Hold the text; the socket coming back flushes it.
        online = false;
        deps.onStatus("offline");
      } else {
        failed = true;
        deps.onStatus({ error: caught instanceof Error ? caught.message : "Could not save" });
      }
    }
  };

  const start = (): Promise<void> => {
    running ??= run().finally(() => {
      running = undefined;
    });
    return running;
  };

  const flush = async (): Promise<void> => {
    clear();
    await start();
  };

  return {
    open(note) {
      clear();
      epoch += 1;
      current = note;
      latest = note.content;
      saved = note.content;
      conflict = false;
      failed = false;
      deps.onStatus("saved");
    },
    edit(content) {
      if (!current) return;
      latest = content;
      clear();
      if (conflict) {
        deps.onStatus("conflict");
        return;
      }
      if (latest === saved) {
        deps.onStatus("saved");
        return;
      }
      if (!online) {
        // Held: no timer, so nothing retries against a dead socket.
        deps.onStatus("offline");
        return;
      }
      deps.onStatus("unsaved");
      timer = deps.setTimer(() => {
        timer = undefined;
        void start();
      }, AUTOSAVE_DELAY_MS);
    },
    flush,
    close() {
      clear();
      epoch += 1;
      current = undefined;
      latest = "";
      saved = "";
      conflict = false;
      failed = false;
    },
    unsavedText: () =>
      current && latest !== saved && (dirty() || conflict || failed) ? { path: current.path, text: latest } : undefined,
    hasUnsaved: () => dirty() || conflict || failed,
    inConflict: () => conflict,
    async setOnline(next) {
      if (online === next) return;
      online = next;
      if (!next) {
        clear();
        if (dirty() && !conflict) deps.onStatus("offline");
        return;
      }
      if (conflict) {
        deps.onStatus("conflict");
        return;
      }
      if (dirty()) await flush();
    },
    async reload() {
      if (!current) return undefined;
      const mine = epoch;
      const fresh = await deps.read(current.path);
      if (mine !== epoch) return undefined;
      clear();
      current = fresh;
      latest = fresh.content;
      saved = fresh.content;
      conflict = false;
      failed = false;
      deps.onStatus("saved");
      return fresh;
    },
    async keepMine() {
      if (!current) return;
      const mine = epoch;
      const fresh = await deps.read(current.path);
      if (mine !== epoch) return;
      clear();
      // Adopt the file's version but not its text, so `latest` differs and the save below sends the typed text.
      current = fresh;
      saved = fresh.content;
      conflict = false;
      failed = false;
      if (latest === saved) {
        deps.onStatus("saved");
        return;
      }
      await start();
    },
    async refresh() {
      if (!current || dirty() || conflict || failed || running || !online) return undefined;
      const mine = epoch;
      const before = current;
      const fresh = await deps.read(before.path);
      // Typing, a save or a note switch during the read: the read is stale, so drop it.
      if (mine !== epoch || current !== before || dirty() || conflict || running) return undefined;
      if (fresh.version === before.version && fresh.content === before.content) return undefined;
      current = fresh;
      latest = fresh.content;
      saved = fresh.content;
      return fresh;
    },
  };
}

// ----------------------------------------------- a Realm change with unsaved text (#141)

/** Panel to worker: a rescue copy of unsaved text, sent as a Quick-capture so the outbox holds it while Ascend is away. */
export interface RescueRequest {
  type: "capture";
  id: string;
  text: string;
}

/**
 * Starts the id of a rescue capture. The panel routes the answer to the files
 * feature instead of the Quick-capture field, which must not be cleared or
 * reworded by a rescue.
 */
export const RESCUE_ID_PREFIX = "rescue-";

/**
 * Longest note text in one rescue capture. The panel's Quick-capture limit is
 * 2,000 characters in all; this leaves room for the header line.
 */
const RESCUE_BODY_MAX = 1_700;

/** A note's name as the panel shows it: the last path part without `.md`. */
export function noteTitle(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/, "");
}

/**
 * The Quick-capture texts that carry `text` to the Inbox, each starting with a
 * line naming the note. Text over the capture limit is cut at line ends into
 * numbered parts, so a long note is not refused and nothing is dropped. Blank
 * text has nothing to rescue.
 */
export function rescueChunks(path: string, text: string): string[] {
  if (text.trim() === "") return [];
  const bodies: string[] = [];
  let part = "";
  const push = (): void => {
    // Trimmed because the capture path trims too; the Service drops blank lines and indentation anyway.
    if (part.trim() !== "") bodies.push(part.trim());
    part = "";
  };
  for (const line of text.split("\n")) {
    // A line longer than a whole part is cut where it stands.
    for (let from = 0; from === 0 || from < line.length; from += RESCUE_BODY_MAX) {
      const piece = line.slice(from, from + RESCUE_BODY_MAX);
      if (part.length + piece.length + 1 > RESCUE_BODY_MAX) push();
      part = part === "" ? piece : `${part}\n${piece}`;
    }
  }
  push();
  const header = `Unsaved text from ${path}`;
  return bodies.length === 1
    ? [`${header}\n${bodies[0]}`]
    : bodies.map((body, index) => `${header} (part ${index + 1} of ${bodies.length})\n${body}`);
}

/** How a Realm change left the open note's text. */
export type RealmLeave =
  | { kind: "clean" }
  | { kind: "flushed"; path: string }
  | { kind: "rescued"; path: string }
  | { kind: "kept"; path: string };

/**
 * Runs before the editor resets for a new Realm. It saves a pending edit
 * first, against the note's own base version like any save. The Service has
 * usually moved to the new Realm by now and refuses a write outside the active
 * one, so on any failure (refused, conflict, offline) the text goes to the
 * Inbox as a text capture naming the note, and the outbox holds it if Ascend is
 * away. `kept` means even that failed; the caller must then leave the editor
 * alone so the text is still on screen.
 */
export async function settleBeforeRealmChange(
  autosave: Pick<Autosave, "flush" | "unsavedText">,
  capture: (text: string) => Promise<string>,
): Promise<RealmLeave> {
  const before = autosave.unsavedText();
  if (!before) return { kind: "clean" };
  await autosave.flush().catch(() => undefined);
  const left = autosave.unsavedText();
  if (!left) return { kind: "flushed", path: before.path };
  const chunks = rescueChunks(left.path, left.text);
  for (const chunk of chunks) {
    const outcome = await capture(chunk).catch(() => "refused");
    if (outcome !== "saved" && outcome !== "queued") return { kind: "kept", path: left.path };
  }
  return { kind: "rescued", path: left.path };
}

/** The in-panel strip for a Realm change; empty when there is nothing to tell. */
export function realmLeaveNotice(leave: RealmLeave): string {
  if (leave.kind === "rescued") return `Saved your unsaved text from ${noteTitle(leave.path)} to the Inbox.`;
  if (leave.kind === "kept") {
    return `Could not save your unsaved text from ${noteTitle(leave.path)} to the Inbox. It stays in the editor, so copy it before leaving.`;
  }
  return "";
}

/** The two spaces a Tab inserts: Markdown source has no tab stops to honour. */
export const INDENT = "  ";
