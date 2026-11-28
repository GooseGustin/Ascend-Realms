import { APP_PRESENCE, type ProtocolEnvelope } from "@ascend/shared";

/**
 * The app's ear on the Service's WebSocket (IMPLEMENTATION.md §2).
 *
 * The app still does its reading and writing over HTTP; this listens for the
 * events the Service pushes, which is the only way it can learn something
 * happened on the Service's own clock — a Reminder coming due — rather than in
 * answer to a request. The Service owns the clock; the tab only shows it. The
 * one thing it sends besides `hello` is `app.presence`, whether the user is
 * looking at the tab, which decides whether a notice needs a browser
 * notification on top of its toast.
 *
 * Every (re)connect says `hello`. The Service replays the events this tab has
 * not seen when its ring still holds them, so a socket that dropped for a few
 * seconds misses nothing. When the Service has restarted (a new epoch), the
 * tab asks for the new lifetime from its start, because that is where a
 * Reminder missed while the Service was down is fired.
 */

/** The part of a WebSocket the client uses; a fake stands in for it in tests. */
export interface SocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send: (data: string) => void;
  close: () => void;
}

/** How to reach the Service and what to do with what it pushes. */
export interface ServiceEventOptions {
  onEvent: (event: ProtocolEnvelope) => void;
  /** Defaults to `/api/ws` on the page's own host, which the dev proxy carries. */
  url?: string | undefined;
  createSocket?: ((url: string) => SocketLike) | undefined;
  /** The first reconnect delay; it doubles up to `maxRetryMs`. */
  retryMs?: number | undefined;
  maxRetryMs?: number | undefined;
  /**
   * Whether the user is looking at this tab. When given, the client reports it
   * on every (re)connect and whenever it changes, so the Service can let this
   * tab's toast stand in for a browser notification (issue #21).
   */
  presence?: Presence | undefined;
}

/** Where the client learns whether the user is looking at the tab. */
export interface Presence {
  looking: () => boolean;
  /** Calls `onChange` whenever `looking` may have changed; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
}

/**
 * The page's own presence: visible and holding the OS focus. Visible alone is
 * not enough, because a tab can be the selected one in a window the user has
 * left for another program, and then the toast is in front of nobody.
 */
export function documentPresence(): Presence {
  return {
    looking: () => document.visibilityState === "visible" && document.hasFocus(),
    subscribe: (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      window.addEventListener("focus", onChange);
      window.addEventListener("blur", onChange);
      return () => {
        document.removeEventListener("visibilitychange", onChange);
        window.removeEventListener("focus", onChange);
        window.removeEventListener("blur", onChange);
      };
    },
  };
}

function defaultUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}/api/ws`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Connects to the Service's event stream and keeps reconnecting until the
 * returned function is called. Each event is delivered once, in order.
 */
export function connectServiceEvents(options: ServiceEventOptions): () => void {
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
  const url = options.url ?? defaultUrl();
  const firstRetry = options.retryMs ?? 1000;
  const maxRetry = options.maxRetryMs ?? 30_000;

  let epoch: string | undefined;
  let seq = 0;
  let retry = firstRetry;
  let socket: SocketLike | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const command = (type: string, payload: Record<string, unknown>): void => {
    socket?.send(JSON.stringify({ v: 1, id: crypto.randomUUID(), kind: "command", type, payload }));
  };
  const hello = (payload: Record<string, unknown>): void => command("hello", payload);
  // The Service keeps presence per socket and forgets it when the socket
  // closes, so every new socket reports afresh. Only a change is sent between.
  let reported: boolean | undefined;
  let opened = false;
  const reportPresence = (): void => {
    if (!options.presence || !socket || !opened) return;
    const looking = options.presence.looking();
    if (looking === reported) return;
    reported = looking;
    command(APP_PRESENCE, { looking });
  };
  const unsubscribe = options.presence?.subscribe(reportPresence);

  const onHello = (payload: Record<string, unknown>): void => {
    const nextEpoch = typeof payload.epoch === "string" ? payload.epoch : undefined;
    const nextSeq = typeof payload.seq === "number" ? payload.seq : 0;
    if (payload.replay === true) {
      epoch = nextEpoch;
      return;
    }
    if (nextEpoch !== undefined && nextEpoch !== epoch) {
      // A Service lifetime this tab has not heard from: ask for it from the
      // start, which is where anything fired on start-up sits.
      epoch = nextEpoch;
      seq = 0;
      hello({ since: 0, epoch });
      return;
    }
    // The ring no longer reaches back that far. What it lost is gone; carry on
    // from now rather than pretend otherwise.
    seq = Math.max(seq, nextSeq);
  };

  const onMessage = (data: unknown): void => {
    let envelope: unknown;
    try {
      envelope = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!isRecord(envelope)) return;
    if (envelope.kind === "response" && envelope.type === "hello" && isRecord(envelope.payload)) {
      onHello(envelope.payload);
      return;
    }
    if (envelope.kind !== "event" || typeof envelope.type !== "string") return;
    // A live event can also arrive in a replay; the sequence number says which
    // ones this tab already has.
    const id = Number(envelope.id);
    if (!Number.isInteger(id) || id <= seq) return;
    seq = id;
    options.onEvent(envelope as unknown as ProtocolEnvelope);
  };

  const connect = (): void => {
    if (closed) return;
    const current = createSocket(url);
    socket = current;
    current.onopen = () => {
      retry = firstRetry;
      opened = true;
      reported = undefined;
      hello(epoch === undefined ? { since: 0 } : { since: seq, epoch });
      reportPresence();
    };
    current.onmessage = (event) => onMessage(event.data);
    current.onerror = () => undefined;
    current.onclose = () => {
      if (closed || socket !== current) return;
      socket = undefined;
      opened = false;
      timer = setTimeout(connect, retry);
      retry = Math.min(retry * 2, maxRetry);
    };
  };

  connect();
  return () => {
    closed = true;
    unsubscribe?.();
    if (timer !== undefined) clearTimeout(timer);
    socket?.close();
    socket = undefined;
  };
}
