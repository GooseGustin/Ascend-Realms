import {
  DUNGEON_STATE_EVENT,
  PANEL_COMMANDS,
  parsePanelRequest,
  parsePanelState,
  type PanelMessage,
  type PanelState,
} from "./panel-model.js";

/**
 * The worker's end of the side panel (issue #18). The panel is a page with no
 * socket of its own; this keeps the last Dungeon state the Service reported,
 * pushes it to every open panel, and runs the three commands the panel may
 * send. Chrome's ports reach it only through `PanelPort`, so it runs under
 * `bun test`.
 *
 * Nothing here times anything. The state is whatever the Service last said,
 * and a closed socket hides it, so the panel never shows a run the worker can
 * no longer vouch for.
 */

/** The port surface this module posts to. */
export interface PanelPort {
  postMessage(message: PanelMessage): void;
}

/** What the bridge needs from the connection. */
export interface PanelBridgeDeps {
  /** Sends a command to the Service and resolves with its response payload. */
  request(type: string, payload: Record<string, unknown>): Promise<unknown>;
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
  /** Any Service event; `dungeon.state` updates the panels, the rest is ignored. */
  receiveEvent(type: string, payload: unknown): void;
}

/** Creates the bridge. It starts offline, with no panel attached. */
export function createPanelBridge(deps: PanelBridgeDeps): PanelBridge {
  const ports = new Set<PanelPort>();
  let online = false;
  let state: PanelState | undefined;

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

  const refresh = (): void => {
    deps.request("dungeon.state", {}).then(accept, () => undefined);
  };

  return {
    attach(port) {
      ports.add(port);
      port.postMessage(snapshot());
      // A worker that was suspended may be behind the Service, so a panel
      // that opens asks again rather than trusting what was kept.
      if (online) refresh();
    },
    detach(port) {
      ports.delete(port);
    },
    receive(port, raw) {
      const request = parsePanelRequest(raw);
      if (!request) return;
      const payload = request.action === "end" && request.phrase !== undefined ? { phrase: request.phrase } : {};
      deps.request(PANEL_COMMANDS[request.action], payload).then(
        (response) => {
          accept(response);
          port.postMessage({ type: "result", id: request.id, ok: true });
        },
        (caught: unknown) => {
          port.postMessage({
            type: "result",
            id: request.id,
            ok: false,
            error: caught instanceof Error ? caught.message : "error",
          });
        },
      );
    },
    setOnline(next) {
      if (online === next) return;
      online = next;
      broadcast();
      if (online) refresh();
    },
    receiveEvent(type, payload) {
      if (type === DUNGEON_STATE_EVENT) accept(payload);
    },
  };
}
