import {
  APP_PRESENCE,
  CAPTURE_COMMAND,
  dungeonEndedNotice,
  localDateString,
  NOTICE_ACK,
  type Notice,
  PROTECTION_FAULT_CODE_RULE,
  type ProtectionFault,
  type ProtocolEnvelope,
  type ProtocolError,
  reminderNotice,
  type ReminderFired,
  type ServiceState,
  type SessionRecord,
} from "@ascend/shared";
import { VERSION } from "./help.js";
import { queryRealms } from "./indexer.js";
import {
  connectedExtensions,
  type ExtensionRegistry,
  recordHeartbeat,
  type SocketConnection,
} from "./extensions.js";
import { readNote } from "./vault.js";
import { listReminders } from "./reminders.js";
import {
  captureToInbox,
  commitTaskToDaily,
  completeTaskAndIndex,
  createProjectAndIndex,
  createRealmAndIndex,
  createTaskInRealm,
  type OperationContext,
  OperationError,
  planTaskAndIndex,
  repeatTaskAndIndex,
  removeTaskAndIndex,
  saveNoteAndIndex,
  tailLogs,
  type TaskTarget,
} from "./operations.js";
import {
  DUNGEON_COMMANDS,
  DUNGEON_EVENTS,
  type DungeonContext,
  isDungeonCommand,
  runDungeonCommand,
} from "./dungeon.js";
import { parseCalendarQuery, queryCalendarRange } from "./calendar.js";
import { panelContext } from "./panel-context.js";
import { addPanelTask, panelToday } from "./panel-today.js";
import { createPanelNote, listPanelFolders, listPanelNotes, readPanelNote, savePanelNote, searchPanelNotes } from "./panel-notes.js";
import { acknowledgeNotice, deliverPending, type NoticeDispatcher, raiseNotice, reportPresence } from "./notices.js";
import { type CommitSchedule, runGitSettings } from "./commit-schedule.js";
import { isPresetCommand, PRESET_COMMANDS, runPresetCommand } from "./presets.js";
import { isScheduleCommand, runScheduleCommand, SCHEDULE_COMMANDS } from "./schedule-commands.js";
import { BLOCKING_COMMANDS, isBlockingCommand, runBlockingCommand } from "./blocking.js";
import {
  listProtectionGaps,
  PROTECTION_GAP_EVENT,
  type ProtectionGapContext,
  recordExtensionReport,
} from "./protection-gaps.js";

/**
 * The WebSocket protocol (IMPLEMENTATION.md §2, HANDOFF.md T9).
 *
 * Every message in either direction is a versioned envelope. A client sends
 * `command`s; the Service answers each with a `response` or an `error` that
 * carries the command's own `id`, and pushes `event`s to every socket. Event
 * ids are the Service's sequence numbers, as decimal strings, so a client that
 * reconnects can say `hello { since }` and receive only what it missed.
 *
 * Commands call the same functions in `operations.ts` as the HTTP routes: one
 * implementation, two transports. Nothing here touches the vault directly.
 */

/** Stable error codes a client may branch on. Never renumber or rename one. */
export const ErrorCodes = {
  invalidJson: "invalid_json",
  invalidEnvelope: "invalid_envelope",
  unsupportedVersion: "unsupported_version",
  unknownCommand: "unknown_command",
  invalidPayload: "invalid_payload",
  notFound: "not_found",
  operationFailed: "operation_failed",
  /** The command is not open to this kind of client, e.g. a heartbeat from the app. */
  forbidden: "forbidden",
} as const;

/** Every command the socket accepts, besides `hello`. */
export const COMMANDS = [
  "note.read",
  "note.save",
  "task.create",
  "task.commit",
  "task.complete",
  "task.remove",
  "task.plan",
  "task.repeat.set",
  "task.subtask.toggle",
  "daily.tasks",
  "daily.task.add",
  "panel.context",
  // Tasks, Sessions and Schedule blocks per date, for the calendar widget.
  "calendar.range",
  "panel.note.list",
  "panel.note.search",
  "panel.note.read",
  "panel.note.save",
  "panel.note.create",
  "panel.folder.list",
  "realm.list",
  "realm.create",
  "project.create",
  "logs.tail",
  "extension.heartbeat",
  CAPTURE_COMMAND,
  "reminder.list",
  NOTICE_ACK,
  APP_PRESENCE,
  "protection.gap.list",
  "git.settings.get",
  "git.settings.set",
  ...SCHEDULE_COMMANDS,
  ...DUNGEON_COMMANDS,
  ...PRESET_COMMANDS,
  ...BLOCKING_COMMANDS,
] as const;

/** Events the Service pushes. */
export const EVENTS = {
  /** The index changed: a poll found edits, or a command wrote files. */
  indexChanged: "index.changed",
  /** The git state the status bar shows moved, e.g. clean to dirty or conflict. */
  gitStateChanged: "git.state.changed",
  /** The auto-commit frequency changed; the payload is `{ commitFrequency }`. */
  gitSettingsChanged: "git.settings.changed",
  /** The local date moved past midnight, so today's Daily Note is a new file. */
  dailyRollover: "daily.rollover",
  /** A browser's extension connected or went away; the payload is the full list. */
  extensionsChanged: "extensions.changed",
  /**
   * A Reminder came due, or was found missed on start-up. The payload is a
   * `ReminderFired`; the app shows it as a toast.
   */
  reminderFired: "reminder.fired",
  /**
   * A notice was raised: a Reminder fired, or a Dungeon ended on its own. The
   * payload is a `Notice`, and every app tab toasts it. The browser
   * notification goes separately, to one extension only (see `notices.ts`).
   */
  noticeRaised: "notice.raised",
  /** A Protection Gap opened or closed; the payload is the `ProtectionGap`. */
  protectionGap: PROTECTION_GAP_EVENT,
} as const;

// ---------------------------------------------------------------- event log

/**
 * A bounded ring of recent events, for replay on reconnect. Bounded because a
 * client away for longer than the ring covers is better served by a snapshot
 * than by thousands of stale events.
 */
export interface EventLog {
  /** A random id for this Service lifetime; sequence numbers restart with it. */
  epoch: string;
  /** The sequence number of the latest event; 0 before the first. */
  seq: number;
  buffer: ProtocolEnvelope[];
  capacity: number;
  listeners: Set<(event: ProtocolEnvelope) => void>;
}

/** Creates an empty event log that holds the last `capacity` events. */
export function createEventLog(capacity = 500): EventLog {
  return { epoch: crypto.randomUUID(), seq: 0, buffer: [], capacity, listeners: new Set() };
}

/** Records an event, then hands it to every listener (the socket broadcast). */
export function publishEvent(log: EventLog, type: string, payload: unknown): ProtocolEnvelope {
  log.seq += 1;
  const event: ProtocolEnvelope = { v: 1, id: String(log.seq), kind: "event", type, payload };
  log.buffer.push(event);
  if (log.buffer.length > log.capacity) log.buffer.splice(0, log.buffer.length - log.capacity);
  for (const listener of log.listeners) listener(event);
  return event;
}

/**
 * The events after `since`, or `undefined` when replay cannot be trusted: the
 * client is from another Service lifetime (its epoch differs, or its sequence
 * is ahead of ours), or the events it missed have already left the ring.
 */
export function eventsSince(
  log: EventLog,
  since: number,
  epoch?: string,
): ProtocolEnvelope[] | undefined {
  if (epoch !== undefined && epoch !== log.epoch) return undefined;
  if (!Number.isInteger(since) || since < 0 || since > log.seq) return undefined;
  const oldest = log.seq - log.buffer.length + 1;
  if (since + 1 < oldest) return undefined;
  return log.buffer.filter((event) => Number(event.id) > since);
}

// ------------------------------------------------------------------- dedup

/**
 * Replies to recent commands, keyed by the client's command id. A client that
 * loses its socket mid-command cannot know whether the command ran, so it
 * resends with the same id; the Service answers from here instead of acting
 * twice. The promise is stored, not the result, so a retry that lands while
 * the first attempt is still running waits for it rather than racing it.
 */
export interface DedupCache {
  ttlMs: number;
  entries: Map<string, { expiresAt: number; reply: Promise<ProtocolEnvelope[]> }>;
}

/** Creates a dedup cache that remembers each command id for `ttlMs`. */
export function createDedupCache(ttlMs = 60_000): DedupCache {
  return { ttlMs, entries: new Map() };
}

function pruneDedup(cache: DedupCache, now: number): void {
  // Insertion order is arrival order and every entry has the same TTL, so the
  // expired ones are all at the front.
  for (const [id, entry] of cache.entries) {
    if (entry.expiresAt > now) break;
    cache.entries.delete(id);
  }
}

// ---------------------------------------------------------------- dispatch

/** What the protocol needs from the Service, passed in explicitly. */
export interface ProtocolContext extends OperationContext {
  logger: { tail: (lineCount: number) => Promise<string> };
  events: EventLog;
  dedup: DedupCache;
  /** The identity fields a `hello` response carries. */
  describe: () => { vault: string; environment: string; port: number };
  /** A full state snapshot, for a client whose missed events are gone. */
  snapshot: () => ServiceState;
  /** Which browsers have a connected extension, fed by `extension.heartbeat`. */
  extensions: ExtensionRegistry;
  /** Single-recipient notice delivery. Without it, acks and presence are accepted and ignored. */
  notices?: NoticeDispatcher | undefined;
  /**
   * Turns heartbeats into Protection Gaps. Optional so a context built for an
   * unrelated test needs none; the Service always passes one.
   */
  protectionGaps?: ProtectionGapContext | undefined;
  /** The auto-commit schedule behind the `git.settings.*` commands; the Service always passes one. */
  commitSchedule?: CommitSchedule | undefined;
  now?: (() => number) | undefined;
}

type Payload = Record<string, unknown>;

function isRecord(value: unknown): value is Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorEnvelope(id: string, type: string, error: ProtocolError): ProtocolEnvelope<ProtocolError> {
  return { v: 1, id, kind: "error", type, payload: error };
}

function invalid(message: string): OperationError {
  return new OperationError(ErrorCodes.invalidPayload, message);
}

function requireString(payload: Payload, key: string): string {
  const value = payload[key];
  if (typeof value !== "string" || value.length === 0) throw invalid(`"${key}" must be a non-empty string`);
  return value;
}

function optionalString(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalid(`"${key}" must be a string`);
  return value;
}

/** `{ [key]: value }` for a string or `null` (clear), `{}` when the key is absent. */
function nullableField<K extends string>(payload: Payload, key: K): { [P in K]?: string | null } {
  const value = payload[key];
  if (value === undefined) return {};
  if (value !== null && typeof value !== "string") throw invalid(`"${key}" must be a string or null`);
  return { [key]: value } as { [P in K]?: string | null };
}

function optionalNumber(payload: Payload, key: string): number | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(`"${key}" must be a number`);
  return value;
}

function optionalBoolean(payload: Payload, key: string): boolean | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw invalid(`"${key}" must be a boolean`);
  return value;
}

function taskTarget(payload: Payload): TaskTarget {
  const line = optionalNumber(payload, "line");
  const blockId = optionalString(payload, "blockId");
  if (line === undefined && blockId === undefined) throw invalid('A task needs a "line" or a "blockId"');
  return {
    path: requireString(payload, "path"),
    ...(line === undefined ? {} : { line }),
    ...(blockId === undefined ? {} : { blockId }),
  };
}

/** The Dungeon's view of the protocol context: the same clock, events into the same log. */
export function dungeonContext(context: ProtocolContext): DungeonContext {
  return {
    vault: context.vault,
    database: context.database,
    onChange: context.onChange,
    now: context.now,
    publish: (type, payload) => publishEvent(context.events, type, payload),
  };
}

/** Runs one command and returns its response payload. Throws on failure. */
async function runCommand(
  context: ProtocolContext,
  type: string,
  payload: Payload,
  connection: SocketConnection | undefined,
): Promise<unknown> {
  switch (type) {
    case "note.read":
      return readNote(context.vault, requireString(payload, "path"));
    case "note.save": {
      const content = payload.content;
      if (typeof content !== "string") throw invalid('"content" must be a string');
      return saveNoteAndIndex(
        context,
        requireString(payload, "path"),
        content,
        optionalString(payload, "baseVersion"),
      );
    }
    case "task.create": {
      const path = optionalString(payload, "path");
      const heading = optionalString(payload, "heading");
      return createTaskInRealm(context, {
        realm: optionalString(payload, "realm") || "Core",
        text: requireString(payload, "text"),
        ...(path === undefined ? {} : { path }),
        ...(heading === undefined ? {} : { heading }),
      });
    }
    case "task.commit": {
      const date = optionalString(payload, "date");
      return commitTaskToDaily(context, {
        ...taskTarget(payload),
        ...(date === undefined ? {} : { date }),
      });
    }
    // A subtask is a task: ticking one goes through the same completion path,
    // which cascades and reaches the Daily copy (HANDOFF.md §8, trap 7). The
    // separate name exists so a client can say what the user did.
    case "task.complete":
    case "task.subtask.toggle": {
      const done = optionalBoolean(payload, "done");
      return completeTaskAndIndex(context, {
        ...taskTarget(payload),
        ...(done === undefined ? {} : { done }),
      });
    }
    case "task.remove":
      return removeTaskAndIndex(context, taskTarget(payload));
    // The calendar's drag: rewrites only the Task's `@YYYY-MM-DD`.
    case "task.plan": {
      const baseVersion = optionalString(payload, "baseVersion");
      return planTaskAndIndex(context, {
        ...taskTarget(payload),
        date: requireString(payload, "date"),
        ...(baseVersion === undefined ? {} : { baseVersion }),
      });
    }
    // The recurrence picker, "Stop repeating after" and "Remove repeat": one
    // command that changes only a Task line's recurrence, `@date` and `@until`.
    // A field left out is kept; `null` removes it.
    case "task.repeat.set": {
      const baseVersion = optionalString(payload, "baseVersion");
      return repeatTaskAndIndex(context, {
        ...taskTarget(payload),
        ...nullableField(payload, "rule"),
        ...nullableField(payload, "date"),
        ...nullableField(payload, "until"),
        ...(baseVersion === undefined ? {} : { baseVersion }),
      });
    }
    // Today's open Daily Note lines for the Realm in front, for the side panel
    // to tick (issues #19, #131). Ticking goes through `task.complete`, so the
    // cascade has one home.
    case "daily.tasks":
      return panelToday(context.database, localDateString(new Date((context.now ?? Date.now)())));
    // "+ Add Task" in the side panel: a Task for the Realm in front, planned for today.
    case "daily.task.add":
      return addPanelTask(
        context,
        requireString(payload, "text"),
        localDateString(new Date((context.now ?? Date.now)())),
      );
    // The Realm in front in the app and its tokens, for the side panel to wear.
    case "panel.context":
      return panelContext(context.database);
    // Open to the app and to the extension alike: the calendar widget is in
    // the app. A range over 62 days or a bad date is `invalid_payload`.
    case "calendar.range":
      return queryCalendarRange(context, parseCalendarQuery(payload));
    // The panel's notes (issue #129): scoped to the Realm in front, never the
    // whole vault. Only the extension's socket, identified by its Origin at
    // the upgrade, may ask; the app uses `note.read` and `note.save`.
    case "panel.note.list":
    case "panel.note.search":
    case "panel.note.read":
    case "panel.note.save":
    case "panel.note.create":
    case "panel.folder.list": {
      if (connection?.client !== "extension") {
        throw new OperationError(ErrorCodes.forbidden, "Only the side panel uses the panel note commands");
      }
      // A `realm` in the payload is deliberately never read: the Service uses the app's.
      if (type === "panel.folder.list") return listPanelFolders(context);
      if (type === "panel.note.list") return listPanelNotes(context);
      if (type === "panel.note.search") return searchPanelNotes(context, requireString(payload, "query"));
      if (type === "panel.note.read") return readPanelNote(context, payload.path);
      if (type === "panel.note.create") return createPanelNote(context, payload.path);
      const content = payload.content;
      if (typeof content !== "string") throw invalid('"content" must be a string');
      return savePanelNote(context, payload.path, content, optionalString(payload, "baseVersion"));
    }
    case "realm.list":
      return { realms: queryRealms(context.database) };
    case "realm.create":
      return createRealmAndIndex(
        context,
        requireString(payload, "name"),
        optionalString(payload, "purpose") ?? "",
      );
    case "project.create":
      return createProjectAndIndex(
        context,
        optionalString(payload, "realm") || "Core",
        requireString(payload, "name"),
      );
    case "logs.tail":
      return tailLogs(context.logger, optionalNumber(payload, "lines"));
    case "extension.heartbeat":
      return heartbeat(context, payload, connection);
    // Today's Reminders as the Service has them scheduled, past and future, so
    // a client can show what will ring without re-parsing the Daily Note.
    case "reminder.list":
      return { reminders: listReminders(context.database, (context.now ?? Date.now)()) };
    // Only the browser's extension captures (issue #112). It is identified by
    // its Origin at the upgrade, so a page script cannot reach this and the
    // app's own socket is refused: the app writes the inbox some other way.
    case CAPTURE_COMMAND:
      if (connection?.client !== "extension") {
        throw new OperationError(ErrorCodes.forbidden, "Only the extension captures from the browser");
      }
      return captureToInbox(context, payload);
    case NOTICE_ACK:
      return noticeAck(context, payload, connection);
    case APP_PRESENCE:
      return appPresence(context, payload, connection);
    case "protection.gap.list":
      return { gaps: listProtectionGaps(context.database, optionalNumber(payload, "limit")) };
    case "git.settings.get":
    case "git.settings.set": {
      const schedule = context.commitSchedule;
      if (!schedule) throw new OperationError("not_found", "Git settings are not available");
      return runGitSettings(schedule, type === "git.settings.set" ? payload : undefined);
    }
    default:
      if (isDungeonCommand(type)) return runDungeonCommand(dungeonContext(context), type, payload);
      if (isPresetCommand(type)) return runPresetCommand(context, type, payload);
      if (isScheduleCommand(type)) return runScheduleCommand(context, type, payload);
      if (isBlockingCommand(type)) {
        return runBlockingCommand(dungeonContext(context), type, payload, {
          client: connection?.client,
          browser: connection ? context.extensions.connections.get(connection.id)?.browser : undefined,
        });
      }
      throw new OperationError(ErrorCodes.unknownCommand, `Unknown command "${type}"`);
  }
}

function toProtocolError(error: unknown): ProtocolError {
  if (error instanceof OperationError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  if (isRecord(error) && error.code === "ENOENT") {
    return { code: ErrorCodes.notFound, message: "No such note or folder in the vault" };
  }
  return {
    code: ErrorCodes.operationFailed,
    message: error instanceof Error ? error.message : "Unknown error",
  };
}

async function execute(
  context: ProtocolContext,
  id: string,
  type: string,
  payload: Payload,
  connection: SocketConnection | undefined,
): Promise<ProtocolEnvelope[]> {
  try {
    const result = await runCommand(context, type, payload, connection);
    return [{ v: 1, id, kind: "response", type, payload: result }];
  } catch (error) {
    return [errorEnvelope(id, type, toProtocolError(error))];
  }
}

/**
 * `extension.heartbeat { browser, version }`. Only a socket the upgrade marked
 * as the extension's may send one: the app reporting itself as a browser
 * extension would make the indicator lie. The first beat on a socket tells
 * every client, so the app learns of a new browser without polling for it.
 * The optional `incognitoAllowed` and `faults` are the extension's report on
 * its own enforcement, which the Protection Gap monitor records.
 */
function heartbeat(
  context: ProtocolContext,
  payload: Payload,
  connection: SocketConnection | undefined,
): { ok: true; staleAfterMs: number; serviceVersion: string } {
  if (connection?.client !== "extension") {
    throw new OperationError(ErrorCodes.forbidden, "Only the extension sends heartbeats");
  }
  const now = (context.now ?? Date.now)();
  const report = {
    browser: requireString(payload, "browser"),
    version: optionalString(payload, "version") ?? "",
    focused: optionalBoolean(payload, "focused"),
  };
  const incognitoAllowed = optionalBoolean(payload, "incognitoAllowed");
  const faults = optionalFaults(payload);
  if (recordHeartbeat(context.extensions, connection.id, report, now)) {
    publishEvent(context.events, EVENTS.extensionsChanged, {
      extensions: connectedExtensions(context.extensions, now),
    });
    // A browser that has just connected can take what no other browser did.
    if (context.notices) deliverPending(context.notices);
  }
  if (context.protectionGaps) {
    // The registry has already folded an unknown browser name into one it
    // displays, so the gap is filed under the name the indicator shows.
    const browser = context.extensions.connections.get(connection.id)?.browser ?? report.browser;
    recordExtensionReport(context.protectionGaps, { browser, incognitoAllowed, faults }, now);
  }
  return { ok: true, staleAfterMs: context.extensions.staleAfterMs, serviceVersion: VERSION };
}

/**
 * `notice.ack { id }`: the extension showed a notice. Only the extension may
 * send one, because an app tab acknowledging would silence the browser
 * notification for a notice that no browser showed.
 */
function noticeAck(
  context: ProtocolContext,
  payload: Payload,
  connection: SocketConnection | undefined,
): { ok: true; delivered: boolean } {
  if (connection?.client !== "extension") {
    throw new OperationError(ErrorCodes.forbidden, "Only the extension acknowledges notices");
  }
  const id = requireString(payload, "id");
  const browser = context.extensions.connections.get(connection.id)?.browser ?? "extension";
  return { ok: true, delivered: context.notices ? acknowledgeNotice(context.notices, id, browser) : false };
}

/**
 * `app.presence { looking }`: whether the user is looking at this app tab,
 * which the tab reports whenever its visibility or focus changes. Only an app
 * socket may send one.
 */
function appPresence(
  context: ProtocolContext,
  payload: Payload,
  connection: SocketConnection | undefined,
): { ok: true } {
  if (connection?.client !== "app") {
    throw new OperationError(ErrorCodes.forbidden, "Only the app reports presence");
  }
  const looking = optionalBoolean(payload, "looking");
  if (looking === undefined) throw invalid('"looking" must be a boolean');
  if (context.notices) reportPresence(context.notices, connection.id, looking);
  return { ok: true };
}

/**
 * The `faults` a heartbeat carries (see `ProtectionFault`). Absent means the
 * extension claims nothing; present, it is the whole list of what is failing
 * now. A malformed list refuses the heartbeat rather than opening a gap under
 * a code nothing can match later.
 */
function optionalFaults(payload: Payload): ProtectionFault[] | undefined {
  const value = payload.faults;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 32) throw invalid('"faults" must be a list of at most 32 faults');
  return value.map((item: unknown) => {
    if (!isRecord(item) || typeof item.code !== "string" || !PROTECTION_FAULT_CODE_RULE.test(item.code)) {
      throw invalid('Each fault needs a "code" of lowercase letters, digits and "_.:-"');
    }
    if (item.detail !== undefined && typeof item.detail !== "string") {
      throw invalid('A fault\'s "detail" must be a string');
    }
    return { code: item.code, ...(item.detail ? { detail: item.detail.slice(0, 200) } : {}) };
  });
}

/**
 * `hello { since?, epoch? }`. Replays the events after `since` when the ring
 * still holds them all; otherwise answers with a full snapshot. Either way the
 * response carries the current `epoch` and `seq` for the next reconnect.
 */
function hello(context: ProtocolContext, id: string, payload: Payload): ProtocolEnvelope[] {
  const since = optionalNumber(payload, "since");
  const epoch = optionalString(payload, "epoch");
  const base = { ...context.describe(), epoch: context.events.epoch, seq: context.events.seq };
  const replay = since === undefined ? undefined : eventsSince(context.events, since, epoch);
  if (replay === undefined) {
    return [
      { v: 1, id, kind: "response", type: "hello", payload: { ...base, replay: false, snapshot: context.snapshot() } },
    ];
  }
  return [
    { v: 1, id, kind: "response", type: "hello", payload: { ...base, replay: true, replayed: replay.length } },
    ...replay,
  ];
}

/**
 * Handles one raw socket message and returns the envelopes to send back to
 * that socket, in order. It never throws: every failure becomes an `error`
 * envelope with a stable code, because a socket handler that throws drops the
 * reply and leaves the client waiting forever.
 *
 * `connection` is the socket the message arrived on, as the upgrade classified
 * it. Commands that depend on who is asking, such as the heartbeat, read it;
 * without one, the caller counts as nobody in particular.
 */
export async function handleMessage(
  context: ProtocolContext,
  raw: string,
  connection?: SocketConnection,
): Promise<ProtocolEnvelope[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [errorEnvelope("", "error", { code: ErrorCodes.invalidJson, message: "Message must be valid JSON" })];
  }
  if (!isRecord(parsed)) {
    return [errorEnvelope("", "error", { code: ErrorCodes.invalidEnvelope, message: "Message must be an envelope object" })];
  }
  const id = typeof parsed.id === "string" ? parsed.id : "";
  const type = typeof parsed.type === "string" ? parsed.type : "error";
  if (parsed.v !== 1) {
    return [
      errorEnvelope(id, type, {
        code: ErrorCodes.unsupportedVersion,
        message: "Only protocol version 1 is supported",
        details: { v: parsed.v ?? null },
      }),
    ];
  }
  if (
    id.length === 0 ||
    parsed.kind !== "command" ||
    typeof parsed.type !== "string" ||
    (parsed.payload !== undefined && !isRecord(parsed.payload))
  ) {
    return [
      errorEnvelope(id, type, {
        code: ErrorCodes.invalidEnvelope,
        message: "A command needs v: 1, a non-empty id, kind \"command\", a type and an object payload",
      }),
    ];
  }
  const payload: Payload = isRecord(parsed.payload) ? parsed.payload : {};

  // hello changes nothing, so it is never deduplicated: a reconnect that reuses
  // an id must still get a fresh replay.
  if (type === "hello") {
    try {
      return hello(context, id, payload);
    } catch (error) {
      return [errorEnvelope(id, type, toProtocolError(error))];
    }
  }

  const now = (context.now ?? Date.now)();
  pruneDedup(context.dedup, now);
  const seen = context.dedup.entries.get(id);
  if (seen) return seen.reply;
  const reply = execute(context, id, type, payload, connection);
  context.dedup.entries.set(id, { expiresAt: now + context.dedup.ttlMs, reply });
  return reply;
}

// ---------------------------------------------------------------- notices

/**
 * The notice an event raises, if any: a fired Reminder always, and a written
 * Session when its run ended on its own. Deciding from the event log means
 * every path that fires a Reminder or ends a Dungeon (the timer, a restart,
 * either transport) notifies through this one place.
 */
export function noticeForEvent(event: ProtocolEnvelope, now: number): Notice | undefined {
  if (event.type === EVENTS.reminderFired) return reminderNotice(event.payload as ReminderFired);
  if (event.type === DUNGEON_EVENTS.sessionWritten) {
    return dungeonEndedNotice(event.payload as SessionRecord, now);
  }
  return undefined;
}

/** Raises a notice for every event published to `log` that calls for one. */
export function watchForNotices(log: EventLog, dispatcher: NoticeDispatcher): void {
  log.listeners.add((event) => {
    const notice = noticeForEvent(event, dispatcher.context.clock.now());
    if (notice) raiseNotice(dispatcher, notice);
  });
}

// --------------------------------------------------------------- observing

/** What the poll looks at each tick, to tell what changed since the last. */
export interface Observation {
  gitState: string;
  /** The local date, YYYY-MM-DD. */
  date: string;
}

/**
 * Turns one poll tick into events: index changes the scan found, a moved git
 * state, and a date rollover. `previous` is undefined on the first tick, which
 * only sets the baseline — the Service starting is not a change.
 */
export function publishObservation(
  log: EventLog,
  previous: Observation | undefined,
  current: Observation,
  scan: { changed: number; removed: number } | undefined,
): void {
  if (scan && (scan.changed > 0 || scan.removed > 0)) {
    publishEvent(log, EVENTS.indexChanged, { changed: scan.changed, removed: scan.removed });
  }
  if (!previous) return;
  if (previous.gitState !== current.gitState) {
    publishEvent(log, EVENTS.gitStateChanged, { gitState: current.gitState, previous: previous.gitState });
  }
  if (previous.date !== current.date) {
    publishEvent(log, EVENTS.dailyRollover, { date: current.date, previous: previous.date });
  }
}
