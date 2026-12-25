import {
  HEARTBEAT_INTERVAL_MS,
  isNotice,
  NATIVE_DISCOVER_RESPONSE,
  NOTICE_ACK,
  NOTICE_SHOW,
  type DiscoveryResponse,
  type Notice,
  type ProtectionFault,
} from "@ascend/shared";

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
  /**
   * Whether one of this browser's windows has the OS focus. Each heartbeat
   * reports it, and the Service sends notices to the browser focused last.
   */
  focused?: () => boolean;
  /**
   * Shows a notice the Service chose this browser for. The connection
   * acknowledges it once this resolves, and not at all if it rejects, so the
   * Service offers the notice to another browser.
   */
  onNotice?: (notice: Notice) => Promise<unknown>;
  /**
   * Told the Service's release each time a heartbeat is answered, so the
   * extension can say "update the Service" when the two have drifted apart.
   */
  onServiceVersion?: (version: string) => void;
  /** Told each time a socket opens, after the first heartbeat is sent. */
  onOpen?: () => void;
  /** Told each time a socket that was open closes, so a view of the Service can go dark at once. */
  onClose?: () => void;
  /**
   * Told the Service's port whenever a discovery succeeds. The side panel is
   * switched off on the tab that is the app, which is found by this port.
   */
  onDiscovered?: (port: number) => void;
  /**
   * Handed every other `event` envelope the Service pushes, such as
   * `blocking.rules`. `notice.show` goes to `onNotice` instead, never here.
   */
  onEvent?: (type: string, payload: unknown) => void;
}

/** How long a command waits for its reply before it is given up as lost. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * How long a discovery may take before it is given up as hung. The native
 * host answers in milliseconds, so a wait this long means it is stuck, and
 * without a limit the state would stay `discovering` and `ensureConnected`
 * would never try again (issue #50).
 */
export const DISCOVER_TIMEOUT_MS = 10_000;

/** Where the connection is, for diagnostics and tests. */
export type ConnectionState = "idle" | "discovering" | "connecting" | "open" | "waiting";

/** The handle `background.ts` holds. */
export interface Connection {
  /** Starts an attempt unless one is already under way or open. Safe to call often. */
  ensureConnected(): void;
  state(): ConnectionState;
  /** The last reason an attempt failed, e.g. `service_not_running`. */
  lastError(): string | undefined;
  /**
   * Sends a heartbeat now, out of the 20-second cycle. Called when a window
   * gains focus, so a notice raised a moment later goes to this browser.
   */
  reportFocus(): void;
  /**
   * Sends a command and resolves with its response payload. Rejects when no
   * socket is open, when the Service answers with an error, when the socket
   * closes first, or after `REQUEST_TIMEOUT_MS`, so a half-open socket cannot
   * leave a caller waiting for ever. `id` overrides the random command id.
   */
  request(type: string, payload: Record<string, unknown>, id?: string): Promise<unknown>;
  /**
   * Whether the browser lets the extension run in Incognito windows. Every
   * heartbeat carries it, and the Service records "off" as a Protection Gap.
   */
  reportIncognito(allowed: boolean): void;
  /**
   * Reports an enforcement failure, e.g. `reportFault(DYNAMIC_RULES_FAULT,
   * "Rule count exceeded")` when Chrome refuses the dynamic rules. It rides
   * every heartbeat until `clearFault`, so a reconnect never loses it, and the
   * Service keeps a Protection Gap open meanwhile (issue #22).
   */
  reportFault(code: string, detail?: string): void;
  /** Withdraws a fault once the failure is fixed, which closes its gap. */
  clearFault(code: string): void;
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

/**
 * What a heartbeat reports beside who is sending it: window focus, for
 * notice delivery (#21), and enforcement, for Protection Gaps (#22). A field
 * the browser cannot say is left out, so the Service records nothing for it
 * rather than a guess.
 */
export interface HeartbeatReport {
  focused?: boolean | undefined;
  incognitoAllowed?: boolean | undefined;
  /** Present, the whole list of what is failing now; `[]` means nothing is. */
  faults?: ProtectionFault[] | undefined;
}

/** A heartbeat command in the protocol envelope (IMPLEMENTATION.md §2). The one builder. */
export function heartbeatEnvelope(
  id: string,
  identity: { browser: string; version: string },
  report: HeartbeatReport = {},
): string {
  const payload = {
    ...identity,
    ...(report.focused === undefined ? {} : { focused: report.focused }),
    ...(report.incognitoAllowed === undefined ? {} : { incognitoAllowed: report.incognitoAllowed }),
    ...(report.faults === undefined ? {} : { faults: report.faults }),
  };
  return JSON.stringify({ v: 1, id, kind: "command", type: "extension.heartbeat", payload });
}

/** The acknowledgement of a shown notice. */
export function noticeAckEnvelope(id: string, noticeId: string): string {
  return JSON.stringify({ v: 1, id, kind: "command", type: NOTICE_ACK, payload: { id: noticeId } });
}

/**
 * The notice in a raw socket message, when the message is the Service asking
 * this browser to show one. Every other message is not for this module: the
 * broadcast `notice.raised` is the app's toast, and the extension ignores it.
 */
export function parseNoticeShow(data: string): Notice | undefined {
  return noticeIn(parseEnvelope(data));
}

/** A raw socket message as an object, or `undefined` when it is not one. */
function parseEnvelope(data: string): Record<string, unknown> | undefined {
  let envelope: unknown;
  try {
    envelope = JSON.parse(data);
  } catch {
    return undefined;
  }
  return typeof envelope === "object" && envelope !== null ? (envelope as Record<string, unknown>) : undefined;
}

function noticeIn(envelope: Record<string, unknown> | undefined): Notice | undefined {
  if (envelope?.kind !== "event" || envelope.type !== NOTICE_SHOW) return undefined;
  return isNotice(envelope.payload) ? envelope.payload : undefined;
}

/** Creates the connection. It does nothing until `ensureConnected` is called. */
export function createConnection(deps: ConnectionDeps): Connection {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  let state: ConnectionState = "idle";
  let failures = 0;
  let error: string | undefined;
  let retryTimer: unknown;
  let heartbeatTimer: unknown;
  let openSocket: SocketLike | undefined;
  // Each attempt gets a number, so callbacks from a superseded socket or a
  // late discovery reply cannot act on the current one.
  let attempt = 0;
  // Commands awaiting their reply, by command id.
  const waiting = new Map<string, { resolve: (payload: unknown) => void; reject: (error: Error) => void }>();
  // What the next heartbeat reports about enforcement (issue #22). Unknown
  // Incognito access is left out, so the Service records nothing for it.
  let incognitoAllowed: boolean | undefined;
  const faults = new Map<string, string | undefined>();

  /** Every heartbeat, on the beat or out of it, is built here. */
  const heartbeat = (): string =>
    heartbeatEnvelope(newId(), deps.identity, {
      focused: deps.focused?.(),
      incognitoAllowed,
      faults: [...faults].map(([code, detail]) => ({ code, ...(detail ? { detail } : {}) })),
    });

  /** An out-of-cycle heartbeat, so a change reaches the Service now. */
  const beatNow = (): void => {
    if (state === "open" && openSocket) openSocket.send(heartbeat());
  };

  const rejectWaiting = (reason: string): void => {
    for (const entry of waiting.values()) entry.reject(new Error(reason));
    waiting.clear();
  };

  /** Settles the command a response or error answers. */
  const answer = (envelope: Record<string, unknown>): void => {
    const { id, kind, payload } = envelope;
    if (typeof id !== "string") return;
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    if (kind === "response") {
      entry.resolve(payload);
      return;
    }
    const code = typeof payload === "object" && payload !== null ? (payload as { code?: unknown }).code : undefined;
    entry.reject(new Error(typeof code === "string" ? code : "error"));
  };

  /** Shows a notice and acknowledges it once it is up. */
  const showNotice = (socket: SocketLike, current: number, notice: Notice): void => {
    if (!deps.onNotice) return;
    deps.onNotice(notice).then(
      () => {
        // The socket may have closed while the notification went up.
        // Then nobody hears this ack; the Service offers the notice
        // again and the shown-notice record answers the repeat.
        if (current === attempt && state === "open") socket.send(noticeAckEnvelope(newId(), notice.id));
      },
      (caught: unknown) => {
        // No ack: the Service passes this browser over and asks the next.
        deps.onError?.(`notice_failed: ${caught instanceof Error ? caught.message : String(caught)}`);
      },
    );
  };

  /**
   * The one dispatch for everything the Service sends: replies settle their
   * command, a notice for this browser is shown, and every other event goes
   * to `onEvent`.
   */
  const dispatch = (socket: SocketLike, current: number, data: string): void => {
    const envelope = parseEnvelope(data);
    if (!envelope) return;
    if (envelope.kind === "response" || envelope.kind === "error") {
      // A heartbeat is sent without waiting for its answer, so the answer is
      // read here, where the Service's release rides on it.
      if (envelope.kind === "response" && envelope.type === "extension.heartbeat") {
        const version = (envelope.payload as { serviceVersion?: unknown } | null)?.serviceVersion;
        if (typeof version === "string") deps.onServiceVersion?.(version);
      }
      answer(envelope);
      return;
    }
    if (envelope.kind !== "event" || typeof envelope.type !== "string") return;
    if (envelope.type === NOTICE_SHOW) {
      const notice = noticeIn(envelope);
      if (notice) showNotice(socket, current, notice);
      return;
    }
    deps.onEvent?.(envelope.type, envelope.payload);
  };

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
    socket.send(heartbeat());
    heartbeatTimer = deps.setTimer(() => beat(socket, current), HEARTBEAT_INTERVAL_MS);
  };

  /**
   * `deps.discover()` raced against a timer. A reply that arrives after the
   * timeout finds the promise already rejected and does nothing.
   */
  const discoverWithTimeout = (): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      const timer = deps.setTimer(() => reject(new Error("discover_timeout")), DISCOVER_TIMEOUT_MS);
      deps.discover().then(
        (reply) => {
          deps.clearTimer(timer);
          resolve(reply);
        },
        (caught: unknown) => {
          deps.clearTimer(timer);
          reject(caught);
        },
      );
    });

  const connect = (): void => {
    attempt += 1;
    const current = attempt;
    state = "discovering";
    discoverWithTimeout()
      .then((reply) => {
        if (current !== attempt) return;
        const discovery = parseDiscovery(reply);
        if ("error" in discovery) {
          fail(discovery.error);
          return;
        }
        deps.onDiscovered?.(discovery.port);
        state = "connecting";
        let opened = false;
        const socket = deps.openSocket(socketUrl(discovery), {
          onOpen: () => {
            if (current !== attempt) return;
            opened = true;
            state = "open";
            openSocket = socket;
            failures = 0;
            error = undefined;
            beat(socket, current);
            deps.onOpen?.();
          },
          onClose: () => {
            if (current !== attempt) return;
            if (heartbeatTimer !== undefined) deps.clearTimer(heartbeatTimer);
            heartbeatTimer = undefined;
            openSocket = undefined;
            rejectWaiting("closed");
            if (opened) deps.onClose?.();
            // A socket that opened and then closed is a Service going away,
            // not a failure to reach it: the first retry comes quickly.
            if (opened) failures = 0;
            fail(opened ? "closed" : "refused");
          },
          onMessage: (data) => {
            if (current === attempt) dispatch(socket, current, data);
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
    reportFocus: beatNow,
    reportIncognito(allowed) {
      if (incognitoAllowed === allowed) return;
      incognitoAllowed = allowed;
      beatNow();
    },
    reportFault(code, detail) {
      if (faults.has(code) && faults.get(code) === detail) return;
      faults.set(code, detail);
      beatNow();
    },
    clearFault(code) {
      if (faults.delete(code)) beatNow();
    },
    request(type, payload, commandId) {
      const socket = openSocket;
      if (state !== "open" || socket === undefined) return Promise.reject(new Error("not_connected"));
      // A caller that may resend, such as the outbox, names the id: the
      // Service answers a repeat of a recent id from memory instead of acting
      // twice, so a reply lost with the socket cannot save a capture twice.
      const id = commandId ?? newId();
      return new Promise<unknown>((resolve, reject) => {
        const timer = deps.setTimer(() => {
          if (waiting.delete(id)) reject(new Error("timeout"));
        }, REQUEST_TIMEOUT_MS);
        waiting.set(id, {
          resolve: (value) => {
            deps.clearTimer(timer);
            resolve(value);
          },
          reject: (reason) => {
            deps.clearTimer(timer);
            reject(reason);
          },
        });
        socket.send(JSON.stringify({ v: 1, id, kind: "command", type, payload }));
      });
    },
  };
}
