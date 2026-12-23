import { focusMillis, type SessionEndReason } from "@ascend/shared";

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

/** Worker to panel. */
export type PanelMessage =
  | {
      type: "snapshot";
      /** Whether the worker has a socket to the Service right now. */
      online: boolean;
      /** Always `undefined` while offline: a stale run must not look live. */
      state: PanelState | undefined;
    }
  | { type: "result"; id: string; ok: true }
  | { type: "result"; id: string; ok: false; error: string };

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

/**
 * Whether a tab URL is the Ascend app: loopback on the Service's own port.
 * The panel is switched off there because the app's Dungeon panel already
 * shows the same timer. With no known port nothing counts as the app, so a
 * worker that has not yet found the Service errs towards showing the panel.
 */
export function isAppTab(url: string | undefined, servicePort: number | undefined): boolean {
  if (url === undefined || servicePort === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return false;
  return Number(parsed.port) === servicePort;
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
