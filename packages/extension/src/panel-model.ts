import { focusMillis, type SessionEndReason } from "@ascend/shared";
import type { FilesChangedMessage, FilesMessage } from "./panel-files.js";
import type { PanelRealm } from "./panel-theme.js";
import { parseStartRequest, type StartOptions, type StartRequest } from "./panel-shell.js";
import { parseAddTask, type AddTaskRequest } from "./panel-today.js";

/**
 * What the side panel and the worker say to each other, and the panel's whole
 * model of a Dungeon (issue #18). Pure, so it runs under `bun test`; the DOM
 * lives in `panel.ts` and the Chrome calls in `background.ts`.
 *
 * The panel holds no clock that decides anything. It keeps the Service's `now`
 * from the last report and the local time it arrived, and draws the
 * difference. When the drawing reaches zero it shows `00:00` and waits: only
 * the Service's `dungeon.state` event says the run has ended.
 */

/** The name of the long-lived port the panel opens to the worker. */
export const PANEL_PORT = "ascend-panel";

/** The panel's page in the built extension. */
export const PANEL_PAGE = "panel.html";

/** The event the Service pushes when the run changes; payload is a `DungeonState`. */
export const DUNGEON_STATE_EVENT = "dungeon.state";

/** What the panel may ask the Service to do. Everything else is the app's job. */
export type PanelAction = "pause" | "resume" | "end";

/** The Service command each panel action runs. */
export const PANEL_COMMANDS: Record<PanelAction, string> = {
  pause: "dungeon.pause",
  resume: "dungeon.resume",
  end: "dungeon.end",
};

/** The slice of a run the panel draws. The rules and the phrase never reach it. */
export interface PanelRun {
  id: string;
  realm: string;
  preset: string | undefined;
  status: "running" | "paused";
  startedAt: number;
  endsAt: number;
  pausedAt: number | undefined;
  pausedMs: number;
  /** Whether ending early needs the Preset's phrase typed. */
  needsPhrase: boolean;
}

/** The last finished run, as far as the panel summarises it. */
export interface PanelLast {
  realm: string;
  preset: string | undefined;
  reason: SessionEndReason;
  focusMinutes: number;
}

/** The Service's answer, reduced to what the panel draws. */
export interface PanelState {
  /** The Service's clock when it answered, epoch milliseconds. */
  now: number;
  run: PanelRun | undefined;
  last: PanelLast | undefined;
}

/**
 * Worker to panel: the Realm the Service says is in front, or `null` for none
 * (and while offline, so the panel falls back to its neutral palette).
 */
export interface PanelContextMessage {
  type: "context";
  realm: PanelRealm | null;
}

/** Worker to panel. */
export type PanelMessage =
  | {
      type: "snapshot";
      /** Whether the worker has a socket to the Service right now. */
      online: boolean;
      /** Always `undefined` while offline: a stale run must not look live. */
      state: PanelState | undefined;
    }
  | { type: "result"; id: string; ok: true; outcome?: string }
  | { type: "result"; id: string; ok: false; error: string; outcome?: string }
  | PanelExtras
  | PanelContextMessage
  /** The extension and the Service are on different releases; `null` clears the notice. */
  | { type: "compat"; message: string | null }
  | FilesMessage
  | FilesChangedMessage;

/** Panel to worker. */
export interface PanelRequest {
  type: "command";
  id: string;
  action: PanelAction;
  phrase?: string;
}

/** Narrows a raw port message to a panel request; anything else is dropped. */
export function parsePanelRequest(value: unknown): PanelRequest | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { type, id, action, phrase } = value as Record<string, unknown>;
  if (type !== "command" || typeof id !== "string" || id.length === 0) return undefined;
  if (action !== "pause" && action !== "resume" && action !== "end") return undefined;
  if (phrase !== undefined && typeof phrase !== "string") return undefined;
  return { type, id, action, ...(phrase === undefined ? {} : { phrase }) };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Narrows a `DungeonState` from the Service to the panel's slice, or
 * `undefined` when it is not one. A run with a field missing is dropped, not
 * guessed at: the panel would otherwise show a countdown to nowhere.
 */
export function parsePanelState(value: unknown): PanelState | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const now = finite(raw.now);
  if (now === undefined) return undefined;

  let run: PanelRun | undefined;
  if (raw.run !== undefined && raw.run !== null) {
    if (typeof raw.run !== "object") return undefined;
    const item = raw.run as Record<string, unknown>;
    const startedAt = finite(item.startedAt);
    const endsAt = finite(item.endsAt);
    if (
      typeof item.id !== "string" ||
      typeof item.realm !== "string" ||
      (item.status !== "running" && item.status !== "paused") ||
      startedAt === undefined ||
      endsAt === undefined
    ) {
      return undefined;
    }
    run = {
      id: item.id,
      realm: item.realm,
      preset: optionalString(item.preset),
      status: item.status,
      startedAt,
      endsAt,
      pausedAt: finite(item.pausedAt),
      pausedMs: finite(item.pausedMs) ?? 0,
      needsPhrase: item.needsPhrase === true,
    };
  }

  let last: PanelLast | undefined;
  if (raw.last !== undefined && raw.last !== null && typeof raw.last === "object") {
    const item = raw.last as Record<string, unknown>;
    const reason = item.reason;
    const focusMinutes = finite(item.focusMinutes);
    if (
      typeof item.realm === "string" &&
      (reason === "completed" || reason === "ended-early" || reason === "recovered") &&
      focusMinutes !== undefined
    ) {
      last = { realm: item.realm, preset: optionalString(item.preset), reason, focusMinutes };
    }
  }
  return { now, run, last };
}

/**
 * The Service's time as of `localNow`: its clock at the report, plus the time
 * that has passed here since. Only ever used to draw. A local clock that jumps
 * moves the drawing, never the run, and the next report corrects it.
 */
export function serviceNow(reportedNow: number, receivedAt: number, localNow: number): number {
  return reportedNow + Math.max(0, localNow - receivedAt);
}

/** What the panel shows, as plain data for `panel.ts` to turn into elements. */
export type PanelView =
  | { kind: "offline" }
  | { kind: "idle"; last: PanelLast | undefined }
  | {
      kind: "run";
      remainingMs: number;
      /** The Realm, and the Preset after a middle dot when there is one. */
      scope: string;
      paused: boolean;
      focusedMinutes: number;
      needsPhrase: boolean;
    };

/** The panel's view for a snapshot, drawn at `localNow` against the clock of `receivedAt`. */
export function viewFor(
  online: boolean,
  state: PanelState | undefined,
  receivedAt: number,
  localNow: number,
): PanelView {
  if (!online || state === undefined) return { kind: "offline" };
  const { run } = state;
  if (run === undefined) return { kind: "idle", last: state.last };
  const now = serviceNow(state.now, receivedAt, localNow);
  return {
    kind: "run",
    remainingMs: run.endsAt - now,
    scope: run.preset ? `${run.realm} · ${run.preset}` : run.realm,
    paused: run.status === "paused",
    // The same arithmetic the app's panel uses, so the two never disagree.
    focusedMinutes: Math.floor(focusMillis(run, now) / 60_000),
    needsPhrase: run.needsPhrase,
  };
}

/** The heading for how a finished run ended. */
export function endedHeading(reason: SessionEndReason): string {
  if (reason === "ended-early") return "Ended early";
  if (reason === "recovered") return "Closed after a restart";
  return "Dungeon complete";
}

/** The command that starts the Service, shown when the panel cannot reach it. */
export const START_COMMAND = "ascend start";

/** A user-facing line for an error code the Service or the worker returned. */
export function errorText(code: string): string {
  switch (code) {
    case "wrong_phrase":
      return "That is not the Preset's phrase.";
    case "no_dungeon":
      return "No Dungeon is running.";
    case "not_connected":
    case "closed":
    case "timeout":
      return "Ascend is not reachable. Try again in a moment.";
    default:
      return "That did not work. Try again.";
  }
}

// ------------------------------------------------------------- app tab rule

/** The port `bun run dev` serves the app on; the Service's own port is only known at run time. */
export const DEV_APP_PORT = 5173;

/**
 * Whether a tab URL is the Ascend app: loopback on the Service's own port, or
 * on the dev server's (issue #127). The panel is switched off there because
 * the app already shows the timer and the notes. With no known Service port
 * only the dev port counts, so a worker that has not yet found the Service
 * errs towards showing the panel.
 */
export function isAppTab(url: string | undefined, servicePort: number | undefined): boolean {
  if (url === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return false;
  const port = Number(parsed.port);
  return port === DEV_APP_PORT || (servicePort !== undefined && port === servicePort);
}

/** The per-tab options `chrome.sidePanel.setOptions` takes. */
export interface TabPanelOptions {
  tabId: number;
  enabled: boolean;
  path: string;
}

/** The side panel options for one tab: off on the app, on everywhere else. */
export function panelOptionsFor(
  tab: { id?: number | undefined; url?: string | undefined },
  servicePort: number | undefined,
): TabPanelOptions | undefined {
  if (tab.id === undefined) return undefined;
  return { tabId: tab.id, enabled: !isAppTab(tab.url, servicePort), path: PANEL_PAGE };
}

// ------------------------------------------------- quick-start, Tasks, capture
//
// Issue #19. The panel gains three things beside the timer. The worker, not
// the panel, picks the Service command and builds its payload, so a panel
// script cannot send anything else. The commands are named here once.

/** The Service command that starts the last Dungeon again. The panel sends no settings with it. */
export const QUICK_START_COMMAND = "dungeon.quick.start";

/** The Service command that ticks (or unticks) a Task through the completion cascade. */
export const TICK_COMMAND = "task.complete";

/** The two read-only Service commands that feed the panel. */
export const PANEL_QUERIES = { quick: "dungeon.quick", today: "daily.tasks", context: "panel.context" } as const;

/** What "start my last Dungeon" would do, as the panel shows it before starting. */
export interface QuickPlan {
  realm: string;
  preset: string | undefined;
  minutes: number;
  /** The effective allowlist the run would fix at start (ADR-0018). */
  allowlist: string[];
}

/** One open line of today's Daily Note. */
export interface PanelTask {
  path: string;
  /** 1-based, as the Service indexes it. */
  line: number;
  text: string;
  /** Nesting depth, so subtasks read as children. */
  indent: number;
}

/** A capture waiting in the outbox, as one line of text. */
export interface QueuedItem {
  id: string;
  label: string;
}

/** Worker to panel, after a read: the data beside the timer. */
export interface PanelExtras {
  type: "extras";
  /** The Presets and Realm settings the start picker needs; `undefined` while offline. */
  start?: StartOptions | undefined;
  /** `undefined` while offline or when there is no earlier Dungeon to start. */
  quick: QuickPlan | undefined;
  /** `undefined` while offline, so a stale list is never shown as today's. */
  today: PanelTask[] | undefined;
  /** How many of today's open Tasks belong to other Realms than the active one (issue #131). */
  others: number;
  /** What the outbox holds. Known offline too: it lives in the browser. */
  queue: QueuedItem[];
}

/** Every request the panel may send besides the three timer commands. */
export type PanelExtraRequest =
  | { type: "quick-start"; id: string }
  | { type: "open-app"; id: string }
  | { type: "capture"; id: string; text: string }
  | { type: "tick"; id: string; path: string; line: number; done: boolean }
  | AddTaskRequest
  | StartRequest;

/** The longest Quick-capture the panel accepts, in characters. */
export const CAPTURE_MAX = 2_000;

/**
 * The Daily Note a tick may touch: `Core/Daily/YYYY-MM-DD.md` and nothing
 * else. The panel lists only that note, so any other path was not offered by
 * the panel and is dropped rather than forwarded.
 */
export const DAILY_PATH = /^Core\/Daily\/\d{4}-\d{2}-\d{2}\.md$/;

/** The text of a Quick-capture, trimmed; `undefined` when empty, too long or not text. */
export function captureText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length === 0 || text.length > CAPTURE_MAX ? undefined : text;
}

/** Narrows a raw port message to one of the extra requests; anything else is dropped. */
export function parseExtraRequest(value: unknown): PanelExtraRequest | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const { type, id } = raw;
  if (typeof id !== "string" || id.length === 0) return undefined;
  if (type === "start") return parseStartRequest(value);
  if (type === "add-task") return parseAddTask(raw);
  if (type === "quick-start" || type === "open-app") return { type, id };
  if (type === "capture") {
    const text = captureText(raw.text);
    return text === undefined ? undefined : { type, id, text };
  }
  if (type === "tick") {
    const { path, line, done } = raw;
    if (typeof path !== "string" || !DAILY_PATH.test(path)) return undefined;
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1) return undefined;
    if (typeof done !== "boolean") return undefined;
    return { type, id, path, line, done };
  }
  return undefined;
}

/** Narrows the answer to `dungeon.quick`. `{ plan: null }` means no earlier Dungeon. */
export function parseQuickPlan(value: unknown): QuickPlan | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const plan = (value as { plan?: unknown }).plan;
  if (typeof plan !== "object" || plan === null) return undefined;
  const raw = plan as Record<string, unknown>;
  const minutes = finite(raw.minutes);
  if (typeof raw.realm !== "string" || minutes === undefined || !Array.isArray(raw.allowlist)) return undefined;
  return {
    realm: raw.realm,
    preset: optionalString(raw.preset),
    minutes,
    allowlist: raw.allowlist.filter((host): host is string => typeof host === "string"),
  };
}

/** Narrows the answer to `daily.tasks` to the lines the panel can tick. */
export function parseTodayTasks(value: unknown): PanelTask[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const tasks = (value as { tasks?: unknown }).tasks;
  if (!Array.isArray(tasks)) return undefined;
  const found: PanelTask[] = [];
  for (const item of tasks) {
    if (typeof item !== "object" || item === null) continue;
    const { path, line, text, indent } = item as Record<string, unknown>;
    if (typeof path !== "string" || !DAILY_PATH.test(path)) continue;
    if (typeof line !== "number" || !Number.isInteger(line) || typeof text !== "string") continue;
    found.push({ path, line, text, indent: typeof indent === "number" && indent > 0 ? Math.floor(indent) : 0 });
  }
  return found;
}

/** The scope and length of the Dungeon the button starts, such as `Coding · Deep · 25 min`. */
export function quickLabel(plan: QuickPlan): string {
  const scope = plan.preset ? `${plan.realm} · ${plan.preset}` : plan.realm;
  return `${scope} · ${plan.minutes} min`;
}

/** How many allowed sites the one-line summary names before it says "and N more". */
const ALLOWLIST_SHOWN = 6;

/**
 * The effective allowlist in one line (ADR-0018). Without a Preset nothing is
 * blocked by the run, which the line says instead of showing an empty list
 * that reads like a lockdown.
 */
export function allowlistLine(plan: Pick<QuickPlan, "preset" | "allowlist">): string {
  if (!plan.preset) return "No Preset: this run blocks nothing beyond the Always-Blocked List.";
  if (plan.allowlist.length === 0) return "Allowed sites: none.";
  const shown = plan.allowlist.slice(0, ALLOWLIST_SHOWN).join(", ");
  const more = plan.allowlist.length - ALLOWLIST_SHOWN;
  return more > 0 ? `Allowed sites: ${shown} and ${more} more.` : `Allowed sites: ${shown}.`;
}

/** A queued capture as one line: its text, its link text or its address. */
export function queueLabel(capture: {
  kind: string;
  text?: string | undefined;
  url?: string | undefined;
  label?: string | undefined;
}): string {
  const text = capture.kind === "text" ? capture.text : capture.label || capture.url;
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** Focus an open app tab, or open one. */
export type OpenAppPlan = { kind: "focus"; tabId: number } | { kind: "open"; url: string };

/** Whether to focus the app's tab or open it; the URL is the Service's own loopback port. */
export function openAppPlan(
  tabs: ReadonlyArray<{ id?: number | undefined; url?: string | undefined }>,
  servicePort: number,
): OpenAppPlan {
  const existing = tabs.find((tab) => tab.id !== undefined && isAppTab(tab.url, servicePort));
  if (existing?.id !== undefined) return { kind: "focus", tabId: existing.id };
  return { kind: "open", url: `http://127.0.0.1:${servicePort}` };
}

/** What a Quick-capture's outcome says to the user. */
export function captureOutcomeText(outcome: string): string {
  switch (outcome) {
    case "saved":
      return "Saved to Inbox.";
    case "queued":
      return "Ascend is not running. Queued until it is.";
    case "full":
      return "Ascend is not running and 50 captures are already queued.";
    default:
      return "Ascend did not accept that capture.";
  }
}
