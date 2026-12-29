import type {
  AnkiImportReport,
  CalendarRange,
  ScheduleBlock,
  CommitFrequency,
  ConflictChoice,
  DungeonOverview,
  CardQueue,
  CardReviewRequest,
  CardReviewResult,
  CardStats,
  DungeonState,
  ExtensionConnection,
  GitConflict,
  GitStatus,
  InboxDestination,
  InboxItem,
  Note,
  Preset,
  PrivateAddResult,
  Project,
  ProtectionGap,
  Realm,
  RealmImportProgress,
  RealmImportScan,
  Task,
  TrashEntry,
} from "@ascend/shared";
import { localDateString } from "@ascend/shared";

/** The Realm in front and the last note open in each Realm, as the Service stores it. */
export interface ViewState {
  realm: string | null;
  notes: Record<string, string>;
  /** Realm path to the notes open as tabs there, in tab order. */
  tabs: Record<string, string[]>;
  /**
   * Realm path to widget key to `true` (collapsed) or `false` (expanded), as
   * the user last left each widget on that Realm's page (ADR-0035).
   */
  collapsed: Collapsed;
  /**
   * Folder path to `true` (the user expanded it) or `false` (collapsed it) in
   * the file explorer. A folder with no entry follows the default: collapsed,
   * unless a note open as a tab is inside it.
   */
  folders: Record<string, boolean>;
  /** Note path to where the reader left it, restored when the note comes back. */
  positions: Record<string, ReadingPosition>;
  /** Note path to `true` for each note locked read-only in the editor. */
  locked: Record<string, true>;
}

/** The editor's scroll offset in pixels, and its selection as document offsets. */
export interface ReadingPosition {
  scrollTop: number;
  anchor: number;
  head: number;
}

/** Per Realm, the widgets the user collapsed (`true`) or expanded (`false`). */
export type Collapsed = Record<string, Record<string, boolean>>;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** An error as the workspace shows it: what failed, and what to try next. */
export interface ErrorReport {
  message: string;
  hint: string | undefined;
}

/**
 * Turns whatever a request threw into a message naming what failed and a hint
 * saying what to try.
 *
 * A bare "Request failed with status 500" leaves the reader nowhere, and a
 * widget that silently goes blank is worse. The status says which of a handful
 * of situations this is, and each has one useful next step.
 */
export function describeError(caught: unknown, failed: string): ErrorReport {
  if (caught instanceof ApiError) {
    const message = `${failed}: ${caught.message}`;
    if (caught.status === 401 || caught.status === 403)
      return { message, hint: "The session has lapsed. Reload this tab to reconnect." };
    if (caught.status === 404)
      return {
        message,
        hint: "It may have been moved or deleted outside Ascend. Switch away and back to rescan the vault.",
      };
    if (caught.status === 409)
      return { message, hint: "The file changed underneath. Reopen it and try again." };
    if (caught.status >= 500)
      return {
        message,
        hint: "The Service hit an error. Try again; if it repeats, the Service log says why.",
      };
    return { message, hint: "Check what was entered and try again." };
  }
  // `fetch` rejects with a TypeError when nothing answers at all.
  if (caught instanceof TypeError)
    return {
      message: `${failed}: the Service is not answering.`,
      hint: "Start it with `bun run start` (or check `ascend status`), then try again.",
    };
  return {
    message: caught instanceof Error ? `${failed}: ${caught.message}` : failed,
    hint: undefined,
  };
}

let authToken: string | null = null;

function setAuthToken(token: string) {
  authToken = token;
}

function getAuthHeaders(): HeadersInit {
  const headers: Record<string, string> = {};
  if (authToken) {
    headers["x-ascend-token"] = authToken;
  }
  return headers;
}

/** The query string the card routes share: the Realm, and `source` when the widget names one. */
function cardsQuery(realm: string, source: string | undefined): string {
  const params = new URLSearchParams({ realm });
  if (source) params.set("source", source);
  return `?${params.toString()}`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  // A FormData body carries its own multipart boundary; setting a type would break it.
  if (init.body !== undefined && !headers.has("content-type") && !(init.body instanceof FormData)) {
    headers.set("content-type", "application/json");
  }
  // Add auth token to all requests
  const authHeaders = getAuthHeaders();
  for (const [key, value] of Object.entries(authHeaders)) {
    headers.set(key, value);
  }
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  const data = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const payload = data as { message?: string; details?: unknown } | null | undefined;
    throw new ApiError(
      response.status,
      payload?.message ?? `Request failed with status ${response.status}`,
      payload?.details,
    );
  }
  return data as T;
}

function withRealm(path: string, realm: string): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}realm=${encodeURIComponent(realm)}`;
}

/** Every Dungeon action is a POST that answers with the new state. */
function dungeonCommand(action: string, body: Record<string, unknown> = {}): Promise<DungeonState> {
  return request<DungeonState>(`/api/dungeon/${action}`, { method: "POST", body: JSON.stringify(body) });
}

/** Every Preset change is a POST that answers with the whole list. */
function presetCommand(action: string, body: Record<string, unknown>): Promise<{ presets: Preset[] }> {
  return request<{ presets: Preset[] }>(`/api/presets/${action}`, { method: "POST", body: JSON.stringify(body) });
}

export const api = {
  handshake: async () => {
    const result = await request<{ ok: true; token?: string; port: number; vault: string; environment: "development" | "production" }>(
      "/api/handshake",
      { method: "POST" },
    );
    if (result.token) {
      setAuthToken(result.token);
    }
    return result;
  },
  bootstrap: () =>
    request<{ ok: true; vault: string; realms: Realm[]; files: string[]; inboxCount: number }>(
      "/api/bootstrap",
    ),
  status: () =>
    request<{
      ok: boolean;
      port: number;
      vault: string;
      environment: "development" | "production";
      uptimeSeconds: number;
      gitState: string;
      indexCount: number;
      version: string;
    }>("/api/status"),
  /** The browsers whose extension is connected and heartbeating. */
  extensions: () => request<{ extensions: ExtensionConnection[] }>("/api/extensions"),
  /** Protection Gaps the Service recorded, newest first; kept in the cache, never the vault. */
  protectionGaps: () => request<{ gaps: ProtectionGap[] }>("/api/protection-gaps"),
  realms: () => request<{ realms: Realm[] }>("/api/realms"),
  createRealm: (name: string, purpose = "") =>
    request<Realm>("/api/realm", {
      method: "POST",
      body: JSON.stringify({ name, purpose }),
    }),
  /** Previews copying a folder from this computer into a new Realm; nothing is copied. */
  scanRealmImport: (folder: string, name?: string) =>
    request<RealmImportScan>("/api/realm/import/scan", {
      method: "POST",
      body: JSON.stringify({ path: folder, ...(name === undefined ? {} : { name }) }),
    }),
  /** Starts the copy and returns at once; poll {@link realmImportProgress}. */
  startRealmImport: (folder: string, name: string) =>
    request<RealmImportProgress>("/api/realm/import", {
      method: "POST",
      body: JSON.stringify({ path: folder, name }),
    }),
  realmImportProgress: (id: string) =>
    request<RealmImportProgress>(`/api/realm/import/${encodeURIComponent(id)}`),
  /** Stops a running copy and removes what it had built. */
  cancelRealmImport: (id: string) =>
    request<RealmImportProgress>(`/api/realm/import/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Stores a WebP image in `<realm>/attachments/` and returns its vault-relative path. */
  uploadAttachment: (realm: string, image: Blob) =>
    request<{ path: string }>(`/api/attachments?realm=${encodeURIComponent(realm)}`, {
      method: "POST",
      headers: { "content-type": "image/webp" },
      body: image,
    }),
  /** Imports an Anki export (.apkg or CSV) into a Realm; the report says what was written. */
  importAnki: (realm: string, file: File) => {
    const form = new FormData();
    form.set("realm", realm);
    form.set("file", file);
    return request<AnkiImportReport>("/api/import/anki", { method: "POST", body: form });
  },
  /**
   * Exports Cards as an Anki `.apkg` or CSV (#81). `scope` says what `path`
   * names: a Realm, a folder or a note. Resolves with the file and the name
   * the Service gave it; rejects with the Service's reason, such as
   * "No Cards in that scope."
   */
  exportAnki: async (scope: "realm" | "folder" | "note", path: string, format: "apkg" | "csv") => {
    const query = new URLSearchParams({ scope, path, format });
    const response = await fetch(`/api/export/anki?${query.toString()}`, {
      headers: getAuthHeaders(),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { message?: string } | null;
      throw new ApiError(response.status, payload?.message ?? `Request failed with status ${response.status}`);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    return {
      blob: await response.blob(),
      filename: /filename="([^"]+)"/.exec(disposition)?.[1] ?? `ascend-cards.${format}`,
      cards: Number(response.headers.get("x-ascend-cards") ?? 0),
    };
  },
  /** Renames a Realm's folder; links, pins and view state follow it. Core is refused. */
  renameRealm: (realm: string, name: string) =>
    request<{ from: string; to: string }>("/api/realm/rename", {
      method: "POST",
      body: JSON.stringify({ realm, name }),
    }),
  /** Moves a whole Realm to Ascend's trash, from where it can be restored. Core is refused. */
  deleteRealm: (realm: string) =>
    request<{ trashed: TrashEntry }>("/api/realm/delete", {
      method: "POST",
      body: JSON.stringify({ realm }),
    }),
  /** Sets a Realm's theme in its `.realm.md` and returns the Realm as reindexed. */
  setRealmView: (realm: string, view: { background: string; accent: string; typography?: string }) =>
    request<Realm>("/api/realm/view", {
      method: "PUT",
      body: JSON.stringify({ realm, view }),
    }),
  /**
   * Writes a Realm's Layout, the `widgets:` block of its `.realm.md`, and
   * returns the Realm as reindexed. The Service refuses a duplicate key, an
   * unknown span or a source outside the Realm with a 400 and its reason.
   */
  setRealmWidgets: (realm: string, widgets: ReadonlyArray<Record<string, unknown>>) =>
    request<Realm>("/api/realm/widgets", {
      method: "PUT",
      body: JSON.stringify({ realm, widgets }),
    }),
  /** Every folder inside a Realm, empty ones too, spelled as a widget `source` (trailing `/`). */
  realmFolders: (realm: string) =>
    request<{ folders: string[] }>(`/api/realm/folders?realm=${encodeURIComponent(realm)}`),
  /**
   * What the Flashcards summary shows for a Realm, narrowed to `source` (a
   * folder or note inside it) when one is given. The Service refuses a source
   * outside the Realm with a 400.
   */
  cardStats: (realm: string, source?: string) =>
    request<CardStats>(`/api/cards/stats${cardsQuery(realm, source)}`),
  /** Today's review queue for a Realm, or for `source` inside it. */
  cardQueue: (realm: string, source?: string) =>
    request<CardQueue>(`/api/cards/queue${cardsQuery(realm, source)}`),
  /** Grades one Card; the Service stamps its block id first when it has none. */
  reviewCard: (review: CardReviewRequest) =>
    request<CardReviewResult>("/api/cards/review", { method: "POST", body: JSON.stringify(review) }),
  notes: (path: string) => request<Note>(`/api/notes/${encodeURIComponent(path)}`),
  createNote: (realm: string, title: string, path?: string, content = "", isPrivate = false) =>
    request<Note>("/api/notes", {
      method: "POST",
      body: JSON.stringify({
        realm,
        title,
        content,
        ...(path ? { path } : {}),
        ...(isPrivate ? { private: true } : {}),
      }),
    }),
  /** The vault paths marked Private: files, folders and Realms listed in `.gitignore`. */
  privatePaths: () => request<{ paths: string[] }>("/api/private"),
  /** Marks a file, folder or Realm Private; the result says whether git had tracked it and stopped. */
  addPrivate: (path: string) =>
    request<PrivateAddResult>("/api/private", { method: "POST", body: JSON.stringify({ path }) }),
  /** Takes a path off the Private list; the next auto-save commits it again. */
  removePrivate: (path: string) =>
    request<{ removed: boolean }>("/api/private/remove", { method: "POST", body: JSON.stringify({ path }) }),
  /**
   * Saves a note over the version it was loaded at. If the file changed since,
   * in Obsidian or anywhere else, the Service answers 409 and writes nothing;
   * the `ApiError`'s details carry the note as it is now.
   *
   * `keepalive` is for the save sent as the page hides: the browser finishes
   * the request even if the page closes before the answer comes back.
   */
  saveNote: (
    path: string,
    content: string,
    baseVersion: string | undefined,
    options: { keepalive?: boolean | undefined } = {},
  ) =>
    request<Note>(`/api/notes/${encodeURIComponent(path)}`, {
      method: "PUT",
      body: JSON.stringify({ content, ...(baseVersion === undefined ? {} : { baseVersion }) }),
      ...(options.keepalive ? { keepalive: true } : {}),
    }),
  /**
   * Sets a note's tags. The Service rewrites only the `tags:` key of its
   * frontmatter and answers with the note as it now is. A stale
   * `baseVersion` is a 409, as for a save.
   */
  setNoteTags: (path: string, tags: string[], baseVersion: string | undefined) =>
    request<Note>(`/api/notes/${encodeURIComponent(path)}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tags, ...(baseVersion === undefined ? {} : { baseVersion }) }),
    }),
  deleteNote: (path: string) =>
    request<{ ok: true }>(`/api/notes/${encodeURIComponent(path)}`, { method: "DELETE" }),
  tasks: (realm: string) => request<{ tasks: Task[] }>(withRealm("/api/tasks", realm)),
  createTask: (path: string, text: string, heading?: string) =>
    request<Task>("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ path, text, heading }),
    }),
  /**
   * Tasks, Sessions and Schedule blocks per date, expanded by the Service
   * (`calendar.range`). `realm` scope means the Realm the app has in front.
   */
  calendar: (from: string, to: string, scope: "realm" | "all") =>
    request<CalendarRange>(
      `/api/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&scope=${scope}`,
    ),
  /** Moves a one-off Task to another planned day: the Service rewrites only its `@YYYY-MM-DD`. */
  planTask: (target: { path: string; line: number; blockId?: string; date: string }) =>
    request<{ ok: boolean }>("/api/tasks/plan", { method: "POST", body: JSON.stringify(target) }),
  /**
   * Sets, changes, stops or removes a Task's repeat (`task.repeat.set`). The
   * Service changes only that line's recurrence, `@date` and `@until`: a key
   * left out keeps its token, `null` removes it.
   */
  setRepeat: (
    task: Pick<Task, "path" | "line" | "blockId">,
    change: { rule?: string | null; date?: string | null; until?: string | null },
  ) =>
    request<{ ok: boolean }>("/api/tasks/repeat", {
      method: "POST",
      body: JSON.stringify({
        path: task.path,
        line: task.line,
        ...(task.blockId ? { blockId: task.blockId } : {}),
        ...change,
      }),
    }),
  /** Adds a Schedule block (`schedule.block.add`). The payload is the command's; see `blockPayload`. */
  addScheduleBlock: (payload: Record<string, string>) =>
    request<unknown>("/api/schedule/block.add", { method: "POST", body: JSON.stringify(payload) }),
  /** The timetable with its version (`schedule.read`), the `baseVersion` of the next block edit. */
  readSchedule: () => request<{ version: string; blocks: ScheduleBlock[] }>("/api/schedule"),
  /** One `schedule.block.edit|remove` or `schedule.repeat.stop|reopen` command; a stale `baseVersion` is a 409. */
  scheduleCommand: (action: "block.edit" | "block.remove" | "repeat.stop" | "repeat.reopen", payload: Record<string, unknown>) =>
    request<unknown>(`/api/schedule/${action}`, { method: "POST", body: JSON.stringify(payload) }),
  updateTask: (task: Pick<Task, "path" | "line" | "blockId">, done: boolean) => {
    const body: { path: string; line: number; blockId?: string; done: boolean } = {
      path: task.path,
      line: task.line,
      done,
    };
    if (task.blockId) body.blockId = task.blockId;
    return request<Task | undefined>("/api/tasks", {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  removeTask: (task: Task) => {
    const body: { path: string; line: number; blockId?: string } = {
      path: task.path,
      line: task.line,
    };
    if (task.blockId) body.blockId = task.blockId;
    return request<{ ok: boolean }>("/api/tasks", {
      method: "DELETE",
      body: JSON.stringify(body),
    });
  },
  daily: (date = localDateString()) =>
    request<Note>(`/api/daily?date=${encodeURIComponent(date)}`),
  commitTask: (task: Task, date = localDateString()) => {
    const body: { path: string; line: number; blockId?: string; date: string } = {
      path: task.path,
      line: task.line,
      date,
    };
    if (task.blockId) body.blockId = task.blockId;
    return request<{ path: string }>("/api/daily/commit", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  /** Block ids already in a day's Daily Note, so the pool can badge what is committed. */
  committedToday: (date = localDateString()) =>
    request<{ date: string; blockIds: string[] }>(
      `/api/daily/committed?date=${encodeURIComponent(date)}`,
    ),
  projects: (realm: string) => request<{ projects: Project[] }>(withRealm("/api/projects", realm)),
  /** Move and copy take the same shape; only the verb and the original differ. */
  move: (source: string, destination: string) =>
    request<{ ok: true; from: string; to: string }>("/api/move", {
      method: "POST",
      body: JSON.stringify({ source, destination }),
    }),
  copy: (source: string, destination: string) =>
    request<{ ok: true; from: string; to: string }>("/api/copy", {
      method: "POST",
      body: JSON.stringify({ source, destination }),
    }),
  /** Resolves `[[note#^id]]`. Answers with every match; the caller decides. */
  resolveBlock: (blockId: string, note?: string) =>
    request<{
      ok: true;
      matches: { path: string; blockId: string; line: number; text: string }[];
      ambiguous: boolean;
    }>(
      `/api/blocks?id=${encodeURIComponent(blockId)}${note ? `&note=${encodeURIComponent(note)}` : ""}`,
    ),
  /** Throws away the SQLite cache and rebuilds it from the notes. */
  resetCache: () =>
    request<{ ok: true; notes: number; tasks: number }>("/api/reset-cache", { method: "POST" }),
  createProject: (realm: string, name: string) =>
    request<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ realm, name }),
    }),
  search: (query: string) =>
    request<{ results: Note[] }>(`/api/search?q=${encodeURIComponent(query)}`),
  backlinks: (path: string) =>
    request<{
      links: string[];
      backlinks: {
        path: string;
        title: string;
        blockId?: string;
        blockText?: string;
        raw: string;
      }[];
    }>(`/api/backlinks?path=${encodeURIComponent(path)}`),
  logs: (lines = 80) =>
    request<{ logs: string }>(`/api/logs.tail?lines=${encodeURIComponent(lines)}`),
  yesterday: () => request<{ date: string; tasks: Task[] }>("/api/yesterday"),
  completeLine: (path: string, line: number, done: boolean) =>
    request<{ ok: boolean; written: string[] }>("/api/tasks", {
      method: "PATCH",
      body: JSON.stringify({ path, line, done }),
    }),
  deferTask: (task: Task) =>
    request<{ ok: boolean }>("/api/yesterday/defer", {
      method: "POST",
      body: JSON.stringify({
        path: task.path,
        line: task.line,
        ...(task.blockId ? { blockId: task.blockId } : {}),
      }),
    }),
  carryTask: (task: Task) =>
    request<{ written: string[]; carried: number }>("/api/yesterday/carry", {
      method: "POST",
      body: JSON.stringify({
        path: task.path,
        line: task.line,
        ...(task.blockId ? { blockId: task.blockId } : {}),
      }),
    }),
  /** The Realm in front and the last note per Realm, so a reload lands back there. */
  viewState: () => request<ViewState>("/api/view-state"),
  setViewState: (state: ViewState, options: { keepalive?: boolean } = {}) =>
    request<ViewState>("/api/view-state", {
      method: "PUT",
      body: JSON.stringify(state),
      // A page being hidden or closed cancels an ordinary fetch; keepalive lets
      // the last reading position out.
      ...(options.keepalive ? { keepalive: true } : {}),
    }),
  pins: () => request<{ pins: string[] }>("/api/pins"),
  setPins: (pins: string[]) =>
    request<{ pins: string[] }>("/api/pins", {
      method: "PUT",
      body: JSON.stringify({ pins }),
    }),
  reindex: () =>
    request<{ ok: true; notes: number; tasks: number; changed: number; removed: number }>(
      "/api/reindex",
    ),
  rescan: () =>
    request<{ ok: true; notes: number; tasks: number; changed: number; removed: number }>(
      "/api/rescan",
    ),
  stop: () => request<{ ok: true }>("/api/stop", { method: "POST" }),

  // Triage. An item is named by its hash and the line it was read at; a 409
  // means the inbox changed underneath and the list should be reloaded.
  inbox: {
    list: () => request<{ items: InboxItem[]; inboxCount: number }>("/api/inbox"),
    file: (item: InboxItem, destination: InboxDestination) =>
      request<{ ok: true; written: string[]; inboxCount: number }>("/api/inbox/file", {
        method: "POST",
        body: JSON.stringify({ line: item.line, hash: item.hash, destination }),
      }),
    keep: (item: InboxItem) =>
      request<{ ok: true; written: string[]; inboxCount: number }>("/api/inbox/keep", {
        method: "POST",
        body: JSON.stringify({ line: item.line, hash: item.hash }),
      }),
    drop: (item: InboxItem) =>
      request<{ ok: true; written: string[]; inboxCount: number }>("/api/inbox", {
        method: "DELETE",
        body: JSON.stringify({ line: item.line, hash: item.hash }),
      }),
  },

  // The Dungeon. The Service keeps the clock; every call answers with the
  // whole state, including the Service's `now`, so the panel counts down
  // against the Service rather than this tab's throttled timers.
  dungeon: {
    state: () => request<DungeonOverview>("/api/dungeon"),
    start: (input: { realm: string; preset: string | undefined; minutes: number }) =>
      dungeonCommand("start", {
        realm: input.realm,
        minutes: input.minutes,
        ...(input.preset === undefined ? {} : { preset: input.preset }),
      }),
    pause: () => dungeonCommand("pause"),
    resume: () => dungeonCommand("resume"),
    extend: (minutes: number) => dungeonCommand("extend", { minutes }),
    shorten: (minutes: number, phrase: string | undefined) =>
      dungeonCommand("shorten", { minutes, ...(phrase === undefined ? {} : { phrase }) }),
    end: (phrase: string | undefined) =>
      dungeonCommand("end", phrase === undefined ? {} : { phrase }),
    dismiss: () => dungeonCommand("dismiss"),
  },

  // Presets, in Core/Presets.md. Every call answers with the whole list as
  // the Service's index holds it after the write.
  presets: {
    list: () => request<{ presets: Preset[] }>("/api/presets"),
    create: (preset: Preset) => presetCommand("create", { preset }),
    update: (name: string, preset: Preset) => presetCommand("update", { name, preset }),
    remove: (name: string) => presetCommand("delete", { name }),
  },

  // Git
  git: {
    /** `probe` makes the Service look for the git program again; Settings sends it on open. */
    status: (probe = false) => request<GitStatus>(probe ? "/api/git?probe=1" : "/api/git"),
    /** The machine-local auto-commit frequency. */
    settings: () => request<{ commitFrequency: CommitFrequency }>("/api/git/settings"),
    setSettings: (commitFrequency: CommitFrequency) =>
      request<{ commitFrequency: CommitFrequency }>("/api/git/settings", {
        method: "PUT",
        body: JSON.stringify({ commitFrequency }),
      }),
    init: () => request<{ ok: boolean; message: string }>("/api/git/init", { method: "POST" }),
    enable: () => request<{ ok: boolean; message: string }>("/api/git/enable", { method: "POST" }),
    decline: () => request<{ ok: boolean; message: string }>("/api/git/decline", { method: "POST" }),
    commit: (message: string) =>
      request<{ ok: boolean; message: string; committed: boolean }>("/api/git/commit", {
        method: "POST",
        body: JSON.stringify({ message }),
      }),
    sync: () => request<{ ok: boolean; message: string }>("/api/git/sync", { method: "POST" }),
    resume: () => request<{ ok: boolean; message: string }>("/api/git/resume", { method: "POST" }),
    /** The notes sync halted on, with a preview of each side (ADR-0039). */
    conflicts: () => request<{ ok: boolean; conflicts?: GitConflict[]; message?: string }>("/api/git/conflicts"),
    /** Applies one choice per conflicted note and lifts the halt. */
    resolve: (choices: Record<string, ConflictChoice>) =>
      request<{ ok: boolean; message: string; pushed: boolean }>("/api/git/resolve", {
        method: "POST",
        body: JSON.stringify({ choices }),
      }),
  },

  // Trash
  trash: {
    list: () => request<TrashEntry[]>("/api/trash"),
    restore: (id: string) =>
      request<{ ok: boolean; message: string }>("/api/trash/restore", {
        method: "POST",
        body: JSON.stringify({ id }),
      }),
    purge: () =>
      request<{ purged: number; failed: number }>("/api/trash/purge", { method: "POST" }),
    /** Sends every entry to the OS trash (the Recycle Bin), not only the expired ones. */
    empty: () =>
      request<{ purged: number; failed: number }>("/api/trash/empty", { method: "POST" }),
  },

  // Relocate
  relocate: {
    rename: (source: string, newName: string) =>
      request<{ from: string; to: string; rewritten?: Array<{ path: string; count: number }> }>(
        "/api/rename",
        { method: "POST", body: JSON.stringify({ source, newName }) },
      ),
    move: (source: string, destination: string) =>
      request<{ from: string; to: string; rewritten?: Array<{ path: string; count: number }> }>(
        "/api/move",
        { method: "POST", body: JSON.stringify({ source, destination }) },
      ),
    copy: (source: string, destination: string) =>
      request<{ from: string; to: string }>(
        "/api/copy",
        { method: "POST", body: JSON.stringify({ source, destination }) },
      ),
  },

};
