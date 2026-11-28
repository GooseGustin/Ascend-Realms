import { HEARTBEAT_INTERVAL_MS, NATIVE_DISCOVER_RESPONSE, type DiscoveryResponse } from "@ascend/shared";

/**
 * The extension's one connection to the Service (issue #10, ADR-0019).
 *
 * Each attempt starts from scratch: ask the native host for `{ port, token }`,
 * open `ws://127.0.0.1:<port>/api/ws?token=<token>`, and heartbeat every 20
 * seconds. The token is single-use and the port changes with every Service
 * start, so a reconnect always rediscovers; there is nothing worth caching.
 * When the socket closes or discovery fails, the next attempt waits on a
 * backoff, so a Service restart is picked up without the user doing anything.
 *
 * Chrome is reached only through `ConnectionDeps`, so this file runs under
 * `bun test` with fakes. `background.ts` supplies the real thing.
 */

/** The socket surface this module uses; a browser `WebSocket` satisfies it. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
}

/** Callbacks a socket reports to. */
export interface SocketHandlers {
  onOpen(): void;
  onClose(): void;
  onMessage(data: string): void;
}

/** Everything the connection needs from the browser. */
export interface ConnectionDeps {
  /** Sends `ascend.discover` to the native host and resolves with its raw reply. */
  discover(): Promise<unknown>;
  /** Opens a WebSocket to `url`, reporting to `handlers`. */
  openSocket(url: string, handlers: SocketHandlers): SocketLike;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** What the heartbeat reports, e.g. `{ browser: "Edge", version: "0.1.0" }`. */
  identity: { browser: string; version: string };
  /** Defaults to a fresh random id per command. */
  newId?: () => string;
  /**
   * Told why an attempt failed, before the retry is scheduled. Without it a
   * failed discovery leaves no trace in the worker's console.
   */
  onError?: (reason: string) => void;
}

/** Where the connection is, for diagnostics and tests. */
export type ConnectionState = "idle" | "discovering" | "connecting" | "open" | "waiting";

/** The handle `background.ts` holds. */
export interface Connection {
  /** Starts an attempt unless one is already under way or open. Safe to call often. */
  ensureConnected(): void;
  state(): ConnectionState;
  /** The last reason an attempt failed, e.g. `service_not_running`. */
  lastError(): string | undefined;
}

/**
 * How long to wait before the next attempt, by consecutive failures. It stops
 * growing at 30 seconds, which is also what the alarm in `background.ts`
 * guarantees when the service worker has been suspended in between.
 */
export const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;

/** The wait before attempt `failures + 1`. */
export function backoffDelay(failures: number): number {
  return BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 30_000;
}

/**
 * Narrows the native host's reply. Anything but a well-formed discovery
 * response is an error, named by the host's `error` field when it has one.
 */
export function parseDiscovery(reply: unknown): DiscoveryResponse | { error: string } {
  if (typeof reply !== "object" || reply === null) return { error: "no_reply" };
  const value = reply as Record<string, unknown>;
  if (
    value.type === NATIVE_DISCOVER_RESPONSE &&
    typeof value.port === "number" &&
    Number.isInteger(value.port) &&
    value.port > 0 &&
    value.port < 65_536 &&
    typeof value.token === "string" &&
    value.token.length > 0
  ) {
    return { type: NATIVE_DISCOVER_RESPONSE, port: value.port, token: value.token };
  }
  return { error: typeof value.error === "string" ? value.error : "bad_reply" };
}

/**
 * The socket URL for a discovery. Always loopback: the port came from the
 * native host, but the host is never taken from anywhere.
 */
export function socketUrl(discovery: DiscoveryResponse): string {
  return `ws://127.0.0.1:${discovery.port}/api/ws?token=${encodeURIComponent(discovery.token)}`;
}

/** A heartbeat command in the protocol envelope (IMPLEMENTATION.md §2). */
export function heartbeatEnvelope(id: string, identity: { browser: string; version: string }): string {
  return JSON.stringify({ v: 1, id, kind: "command", type: "extension.heartbeat", payload: identity });
}

/** Creates the connection. It does nothing until `ensureConnected` is called. */
export function createConnection(deps: ConnectionDeps): Connection {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  let state: ConnectionState = "idle";
  let failures = 0;
  let error: string | undefined;
  let retryTimer: unknown;
  let heartbeatTimer: unknown;
  // Each attempt gets a number, so callbacks from a superseded socket or a
  // late discovery reply cannot act on the current one.
  let attempt = 0;

  const scheduleRetry = (): void => {
    state = "waiting";
    const delay = backoffDelay(failures);
    failures += 1;
    retryTimer = deps.setTimer(() => {
      retryTimer = undefined;
      state = "idle";
      connect();
    }, delay);
  };

  const fail = (reason: string): void => {
    error = reason;
    deps.onError?.(reason);
    scheduleRetry();
  };

  const beat = (socket: SocketLike, current: number): void => {
    if (current !== attempt || state !== "open") return;
    socket.send(heartbeatEnvelope(newId(), deps.identity));
    heartbeatTimer = deps.setTimer(() => beat(socket, current), HEARTBEAT_INTERVAL_MS);
  };

  const connect = (): void => {
    attempt += 1;
    const current = attempt;
    state = "discovering";
    deps
      .discover()
      .then((reply) => {
        if (current !== attempt) return;
        const discovery = parseDiscovery(reply);
        if ("error" in discovery) {
          fail(discovery.error);
          return;
        }
        state = "connecting";
        let opened = false;
        const socket = deps.openSocket(socketUrl(discovery), {
          onOpen: () => {
            if (current !== attempt) return;
            opened = true;
            state = "open";
            failures = 0;
            error = undefined;
            beat(socket, current);
          },
          onClose: () => {
            if (current !== attempt) return;
            if (heartbeatTimer !== undefined) deps.clearTimer(heartbeatTimer);
            heartbeatTimer = undefined;
            // A socket that opened and then closed is a Service going away,
            // not a failure to reach it: the first retry comes quickly.
            if (opened) failures = 0;
            fail(opened ? "closed" : "refused");
          },
          onMessage: () => {
            // Nothing to act on yet: blocking rules and notices arrive in later tickets.
          },
        });
      })
      .catch((caught: unknown) => {
        if (current !== attempt) return;
        fail(caught instanceof Error ? caught.message : "native_host_unavailable");
      });
  };

  return {
    ensureConnected() {
      if (state === "discovering" || state === "connecting" || state === "open") return;
      if (retryTimer !== undefined) {
        deps.clearTimer(retryTimer);
        retryTimer = undefined;
      }
      connect();
    },
    state: () => state,
    lastError: () => error,
  };
}
