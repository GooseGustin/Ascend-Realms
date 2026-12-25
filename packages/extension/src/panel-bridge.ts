import {
  DUNGEON_STATE_EVENT,
  PANEL_COMMANDS,
  PANEL_QUERIES,
  parseExtraRequest,
  parsePanelRequest,
  parsePanelState,
  parseQuickPlan,
  parseTodayTasks,
  QUICK_START_COMMAND,
  TICK_COMMAND,
  type PanelMessage,
  type PanelState,
  type QueuedItem,
} from "./panel-model.js";
import { parseFilesRequest, runFiles } from "./panel-files.js";
import { parsePanelContext, type PanelRealm } from "./panel-theme.js";
import { ADD_TASK_COMMAND, parseOthers } from "./panel-today.js";
import {
  parseStartPresets,
  parseStartRealms,
  START_COMMAND_TYPE,
  START_QUERIES,
  startPayload,
  type StartOptions,
} from "./panel-shell.js";

/**
 * The worker's end of the side panel (issues #18 and #19). The panel is a page
 * with no socket of its own; this keeps the last Dungeon state the Service
 * reported, pushes it to every open panel, and runs the few commands the panel
 * may send: pause, resume and end; start the last Dungeon; tick a Task of
 * today's Daily Note; Quick-capture; and open the app tab. Everything else a
 * panel says is dropped here, and the panel never names a Service command or
 * builds a payload: this module does both. Chrome's ports reach it only
 * through `PanelPort`, so it runs under `bun test`.
 *
 * Nothing here times anything. The state is whatever the Service last said,
 * and a closed socket hides it, so the panel never shows a run the worker can
 * no longer vouch for.
 */

/** The port surface this module posts to. */
export interface PanelPort {
  postMessage(message: PanelMessage): void;
}

/** What the bridge needs from the connection and the browser. */
export interface PanelBridgeDeps {
  /** Sends a command to the Service and resolves with its response payload. */
  request(type: string, payload: Record<string, unknown>): Promise<unknown>;
  /**
   * Quick-capture one line of text through the outbox: the same path as the
   * right-click menu. Resolves with the outbox's outcome (`saved`, `queued`,
   * `full` or `refused`).
   */
  capture(text: string): Promise<string>;
  /** The captures waiting in the outbox, oldest first. */
  loadQueue(): Promise<QueuedItem[]>;
  /** Focuses the app's tab, or opens it. Rejects with `not_connected` when the port is unknown. */
  openApp(): Promise<void>;
}

/** The handle `background.ts` holds. */
export interface PanelBridge {
  /** A panel opened its port: it is sent the current snapshot at once. */
  attach(port: PanelPort): void;
  /** The panel closed. */
  detach(port: PanelPort): void;
  /** A raw message from a panel's port. Unknown shapes are ignored. */
  receive(port: PanelPort, raw: unknown): void;
  /** The socket to the Service opened or closed. Opening asks for the state. */
  setOnline(online: boolean): void;
  /** Any Service event; `dungeon.state` and `index.changed` refresh the panels, the rest is ignored. */
  receiveEvent(type: string, payload: unknown): void;
  /** The outbox changed (a flush ran): panels are sent the queue again. */
  queueChanged(): void;
  /** What to tell the user about a release mismatch with the Service, or `null` when they agree. */
  setCompat(message: string | null): void;
}

/** The event the Service pushes when notes changed on disk or through a command. */
const INDEX_CHANGED_EVENT = "index.changed";

/** The event the Service pushes when the app's Realm in front changes; the payload is a `PanelContext`. */
const PANEL_CONTEXT_EVENT = "panel.context.changed";

/** Creates the bridge. It starts offline, with no panel attached. */
export function createPanelBridge(deps: PanelBridgeDeps): PanelBridge {
  const ports = new Set<PanelPort>();
  let online = false;
  let state: PanelState | undefined;
  // Only the newest refresh may post, so a slow answer never overwrites a newer one.
  let generation = 0;

  const snapshot = (): PanelMessage => ({ type: "snapshot", online, state: online ? state : undefined });

  const broadcast = (): void => {
    for (const port of ports) port.postMessage(snapshot());
  };

  const accept = (payload: unknown): void => {
    const next = parsePanelState(payload);
    if (!next) return;
    state = next;
    broadcast();
  };

  /** Reads what sits beside the timer and pushes it. Offline, only the outbox is known. */
  const refreshExtras = (): void => {
    if (ports.size === 0) return;
    const mine = ++generation;
    const queue = deps.loadQueue().catch((): QueuedItem[] => []);
    const quick = online
      ? deps.request(PANEL_QUERIES.quick, {}).then(parseQuickPlan, () => undefined)
      : Promise.resolve(undefined);
    // One answer feeds both the list and the "+N in other Realms" count.
    const todayReply = online
      ? deps.request(PANEL_QUERIES.today, {}).then((reply) => reply, () => undefined)
      : Promise.resolve(undefined);
    const today = todayReply.then(parseTodayTasks);
    // The picker lists the current Realm's Presets, so it needs both lists; either failing hides it.
    const start: Promise<StartOptions | undefined> = online
      ? Promise.all([deps.request(START_QUERIES.presets, {}), deps.request(START_QUERIES.realms, {})]).then(
          ([presets, realms]) => {
            const found = parseStartPresets(presets);
            const configs = parseStartRealms(realms);
            return found && configs ? { presets: found, realms: configs } : undefined;
          },
          () => undefined,
        )
      : Promise.resolve(undefined);
    void Promise.all([queue, quick, today, todayReply, start]).then(([queued, plan, tasks, reply, options]) => {
      if (mine !== generation) return;
      for (const port of ports) {
        port.postMessage({
          type: "extras",
          quick: plan,
          today: tasks,
          others: parseOthers(reply),
          queue: queued,
          start: options,
        });
      }
    });
  };

  // The Realm the Service says is in front. Kept apart from the Dungeon state
  // so the theme never rides on the timer's messages; offline it is none.
  let realm: PanelRealm | null = null;
  const sendContext = (port?: PanelPort): void => {
    // A panel starts neutral, so with no Realm there is nothing to say.
    if (realm === null) return;
    const message: PanelMessage = { type: "context", realm: online ? realm : null };
    if (port) port.postMessage(message);
    else for (const each of ports) each.postMessage(message);
  };
  const acceptContext = (payload: unknown): void => {
    const next = parsePanelContext(payload);
    if (next === undefined) return;
    const was = realm;
    realm = next;
    // The one case "nothing to say" is wrong: the Realm just went away.
    if (next === null && was !== null) for (const each of ports) each.postMessage({ type: "context", realm: null });
    else sendContext();
  };
  const refreshContext = (): void => {
    if (ports.size === 0 || !online) return;
    deps.request(PANEL_QUERIES.context, {}).then(acceptContext, () => undefined);
  };

  const refresh = (): void => {
    deps.request("dungeon.state", {}).then(accept, () => undefined);
    refreshExtras();
    refreshContext();
  };

  const reply = (port: PanelPort, id: string, work: Promise<unknown>, after?: () => void): void => {
    work.then(
      (response) => {
        accept(response);
        port.postMessage({ type: "result", id, ok: true });
        after?.();
      },
      (caught: unknown) => {
        port.postMessage({ type: "result", id, ok: false, error: caught instanceof Error ? caught.message : "error" });
      },
    );
  };

  const receiveExtra = (port: PanelPort, raw: unknown): void => {
    const request = parseExtraRequest(raw);
    if (!request) return;
    switch (request.type) {
      case "quick-start":
        reply(port, request.id, deps.request(QUICK_START_COMMAND, {}), refreshExtras);
        return;
      case "start":
        reply(port, request.id, deps.request(START_COMMAND_TYPE, startPayload(request)), refreshExtras);
        return;
      case "tick":
        reply(
          port,
          request.id,
          deps.request(TICK_COMMAND, { path: request.path, line: request.line, done: request.done }),
          refreshExtras,
        );
        return;
      case "add-task":
        reply(port, request.id, deps.request(ADD_TASK_COMMAND, { text: request.text }), refreshExtras);
        return;
      case "open-app":
        reply(port, request.id, deps.openApp());
        return;
      case "capture":
        deps.capture(request.text).then(
          (outcome) => {
            const saved = outcome === "saved" || outcome === "queued";
            port.postMessage(
              saved
                ? { type: "result", id: request.id, ok: true, outcome }
                : { type: "result", id: request.id, ok: false, error: outcome, outcome },
            );
            refreshExtras();
          },
          () => port.postMessage({ type: "result", id: request.id, ok: false, error: "error", outcome: "refused" }),
        );
        return;
    }
  };

  // The release mismatch notice, kept so a panel opened later still sees it.
  let compat: string | null = null;

  return {
    setCompat(message) {
      if (message === compat) return;
      compat = message;
      for (const each of ports) each.postMessage({ type: "compat", message });
    },
    attach(port) {
      ports.add(port);
      port.postMessage(snapshot());
      if (compat !== null) port.postMessage({ type: "compat", message: compat });
      sendContext(port);
      // A worker that was suspended may be behind the Service, so a panel
      // that opens asks again rather than trusting what was kept.
      if (online) refresh();
      else refreshExtras();
    },
    detach(port) {
      ports.delete(port);
    },
    receive(port, raw) {
      // The files feature (#129) has its own module; the Service enforces its limits.
      const files = parseFilesRequest(raw);
      if (files) {
        void runFiles(deps.request, files).then((answer) => port.postMessage(answer));
        return;
      }
      const request = parsePanelRequest(raw);
      if (!request) {
        receiveExtra(port, raw);
        return;
      }
      const payload = request.action === "end" && request.phrase !== undefined ? { phrase: request.phrase } : {};
      reply(port, request.id, deps.request(PANEL_COMMANDS[request.action], payload));
    },
    setOnline(next) {
      if (online === next) return;
      online = next;
      broadcast();
      sendContext();
      if (online) refresh();
      else refreshExtras();
    },
    receiveEvent(type, payload) {
      if (type === DUNGEON_STATE_EVENT) {
        accept(payload);
        refreshExtras();
      } else if (type === INDEX_CHANGED_EVENT) {
        refreshExtras();
        // The open note may have changed: the panel re-reads it only if it has no unsaved text (#130).
        for (const each of ports) each.postMessage({ type: "files-changed" });
        // A Realm's theme is edited in `.realm.md`, which arrives as an index change.
        refreshContext();
      } else if (type === PANEL_CONTEXT_EVENT) {
        acceptContext(payload);
      }
    },
    queueChanged: refreshExtras,
  };
}
