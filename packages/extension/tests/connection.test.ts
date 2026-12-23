import { describe, expect, test } from "bun:test";
import { HEARTBEAT_INTERVAL_MS, NATIVE_DISCOVER_RESPONSE } from "@ascend/shared";
import {
  backoffDelay,
  createConnection,
  DISCOVER_TIMEOUT_MS,
  heartbeatEnvelope,
  parseDiscovery,
  socketUrl,
  type SocketHandlers,
} from "../src/connection";

// A hand-run clock and fake browser: timers fire only when the test says so,
// and every socket the connection opens is recorded with what it sent.

interface FakeSocket {
  url: string;
  sent: Array<{ type: string; payload: unknown; kind: string }>;
  handlers: SocketHandlers;
  closed: boolean;
}

/** A reply that never comes, like a native host that hangs. */
const HANG = Symbol("hang");

function harness(replies: unknown[]) {
  let now = 0;
  let nextHandle = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const sockets: FakeSocket[] = [];
  const errors: string[] = [];
  let discoveries = 0;

  const connection = createConnection({
    discover: async () => {
      discoveries += 1;
      const reply = replies.shift();
      if (reply === HANG) return new Promise<unknown>(() => undefined);
      if (reply instanceof Error) throw reply;
      return reply;
    },
    openSocket: (url, handlers) => {
      const socket: FakeSocket = { url, sent: [], handlers, closed: false };
      sockets.push(socket);
      return {
        send: (data) => socket.sent.push(JSON.parse(data)),
        close: () => {
          socket.closed = true;
        },
      };
    },
    setTimer: (callback, ms) => {
      nextHandle += 1;
      timers.set(nextHandle, { at: now + ms, callback });
      return nextHandle;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    identity: { browser: "Edge", version: "0.1.0" },
    onError: (reason) => errors.push(reason),
  });

  /** Moves the clock, firing due timers in order, and lets promises settle. */
  async function advance(ms: number): Promise<void> {
    const until = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].callback();
      await flush();
    }
    now = until;
  }

  return { connection, sockets, errors, advance, discoveries: () => discoveries };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

const discovery = (port: number, token: string) => ({ type: NATIVE_DISCOVER_RESPONSE, port, token }) as const;

describe("parseDiscovery", () => {
  test("accepts a well-formed reply and names the host's error otherwise", () => {
    expect(parseDiscovery(discovery(4100, "t"))).toEqual(discovery(4100, "t"));
    expect(parseDiscovery({ type: "error", error: "service_not_running" })).toEqual({ error: "service_not_running" });
    expect(parseDiscovery({ type: NATIVE_DISCOVER_RESPONSE, port: 0, token: "t" })).toEqual({ error: "bad_reply" });
    expect(parseDiscovery(undefined)).toEqual({ error: "no_reply" });
  });

  test("the socket URL is always loopback, with the token in the query", () => {
    expect(socketUrl(discovery(4100, "a b"))).toBe("ws://127.0.0.1:4100/api/ws?token=a%20b");
  });
});

describe("connection", () => {
  test("discovers, opens the socket and heartbeats every 20 seconds", async () => {
    const { connection, sockets, advance } = harness([discovery(4100, "one-time")]);

    connection.ensureConnected();
    await flush();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe("ws://127.0.0.1:4100/api/ws?token=one-time");

    sockets[0]!.handlers.onOpen();
    expect(connection.state()).toBe("open");
    expect(sockets[0]!.sent).toHaveLength(1);
    expect(sockets[0]!.sent[0]).toMatchObject({
      v: 1,
      kind: "command",
      type: "extension.heartbeat",
      payload: { browser: "Edge", version: "0.1.0" },
    });

    await advance(HEARTBEAT_INTERVAL_MS * 3);
    expect(sockets[0]!.sent).toHaveLength(4);
    // Every command carries its own id, so the Service's dedup never swallows a beat.
    expect(new Set(sockets[0]!.sent.map((envelope) => (envelope as unknown as { id: string }).id)).size).toBe(4);
  });

  test("reconnects after a Service restart, rediscovering the new port and token", async () => {
    const { connection, sockets, advance } = harness([discovery(4100, "first"), discovery(4200, "second")]);
    connection.ensureConnected();
    await flush();
    sockets[0]!.handlers.onOpen();

    sockets[0]!.handlers.onClose();
    expect(connection.state()).toBe("waiting");
    await advance(backoffDelay(0));

    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.url).toBe("ws://127.0.0.1:4200/api/ws?token=second");
    sockets[1]!.handlers.onOpen();
    expect(connection.state()).toBe("open");
    // The old socket's heartbeat stopped with it.
    const before = sockets[0]!.sent.length;
    await advance(HEARTBEAT_INTERVAL_MS * 2);
    expect(sockets[0]!.sent).toHaveLength(before);
  });

  test("keeps retrying with backoff while the Service is down", async () => {
    const down = { type: "error", error: "service_not_running" };
    const { connection, sockets, advance, discoveries } = harness([down, down, down, discovery(4100, "t")]);

    connection.ensureConnected();
    await flush();
    expect(connection.lastError()).toBe("service_not_running");
    await advance(1_000);
    await advance(2_000);
    expect(discoveries()).toBe(3);
    expect(sockets).toHaveLength(0);
    await advance(5_000);

    expect(discoveries()).toBe(4);
    expect(sockets).toHaveLength(1);
  });

  test("a native host that never answers times out and is retried with backoff", async () => {
    const { connection, sockets, advance, discoveries, errors } = harness([HANG, HANG, discovery(4100, "t")]);
    connection.ensureConnected();
    await flush();
    expect(connection.state()).toBe("discovering");

    await advance(DISCOVER_TIMEOUT_MS);
    expect(connection.state()).toBe("waiting");
    expect(connection.lastError()).toBe("discover_timeout");
    expect(errors).toEqual(["discover_timeout"]);

    // The wait is the backoff's first step; the second attempt hangs too, and
    // the wait after it is the second step.
    await advance(1_000);
    expect(discoveries()).toBe(2);
    await advance(DISCOVER_TIMEOUT_MS);
    await advance(2_000);
    expect(discoveries()).toBe(3);
    expect(sockets).toHaveLength(1);
  });

  test("a discovery that answers after its timeout is ignored", async () => {
    let answerLate: (reply: unknown) => void = () => undefined;
    let calls = 0;
    const urls: string[] = [];
    let fireTimeout: (() => void) | undefined;
    const connection = createConnection({
      discover: () => {
        calls += 1;
        return calls === 1
          ? new Promise<unknown>((resolve) => (answerLate = resolve))
          : new Promise<unknown>(() => undefined);
      },
      openSocket: (url) => {
        urls.push(url);
        return { send: () => undefined, close: () => undefined };
      },
      setTimer: (callback) => {
        fireTimeout = callback;
        return 1;
      },
      clearTimer: () => undefined,
      identity: { browser: "Edge", version: "0.1.0" },
    });
    connection.ensureConnected();
    await flush();
    fireTimeout?.();
    await flush();
    answerLate(discovery(4100, "t"));
    await flush();
    expect(urls).toEqual([]);
  });

  test("a missing native host counts as a failure, not a crash", async () => {
    const { connection, advance, sockets, errors } = harness([new Error("Specified native messaging host not found."), discovery(4100, "t")]);
    connection.ensureConnected();
    await flush();
    expect(connection.state()).toBe("waiting");
    expect(connection.lastError()).toContain("native messaging host");
    // The reason is reported, so the worker's console shows why it is retrying.
    expect(errors).toEqual(["Specified native messaging host not found."]);
    await advance(1_000);
    expect(sockets).toHaveLength(1);
  });

  test("ensureConnected is a no-op while connected, and cuts a wait short", async () => {
    const down = { type: "error", error: "service_not_running" };
    const { connection, sockets, discoveries } = harness([down, discovery(4100, "t")]);
    connection.ensureConnected();
    await flush();
    expect(connection.state()).toBe("waiting");

    // The alarm firing during a backoff wait tries at once.
    connection.ensureConnected();
    await flush();
    expect(sockets).toHaveLength(1);
    sockets[0]!.handlers.onOpen();
    connection.ensureConnected();
    await flush();
    expect(discoveries()).toBe(2);
  });
});

// Issue #22: the heartbeat is also the extension's report on its own
// enforcement, which the Service turns into Protection Gaps.
describe("protection report", () => {
  test("one heartbeat builder carries focus, Incognito access and faults together", () => {
    const envelope = JSON.parse(
      heartbeatEnvelope(
        "h1",
        { browser: "Chrome", version: "0.1.0" },
        { focused: true, incognitoAllowed: false, faults: [{ code: "dnr:dynamic", detail: "Rule count exceeded" }] },
      ),
    );
    expect(envelope).toEqual({
      v: 1,
      id: "h1",
      kind: "command",
      type: "extension.heartbeat",
      payload: {
        browser: "Chrome",
        version: "0.1.0",
        focused: true,
        incognitoAllowed: false,
        faults: [{ code: "dnr:dynamic", detail: "Rule count exceeded" }],
      },
    });
    // What the browser cannot say is left out, not guessed.
    expect(JSON.parse(heartbeatEnvelope("h2", { browser: "Edge", version: "" })).payload).toEqual({
      browser: "Edge",
      version: "",
    });
  });

  test("a focus heartbeat carries the current faults too", async () => {
    const { connection, sockets } = harness([discovery(4100, "t")]);
    connection.ensureConnected();
    await flush();
    sockets[0]!.handlers.onOpen();
    connection.reportFault("dnr:dynamic", "Rule count exceeded");
    connection.reportFocus();
    expect(sockets[0]!.sent.at(-1)!.payload).toMatchObject({ faults: [{ code: "dnr:dynamic" }] });
  });

  test("Incognito access and faults ride every heartbeat until cleared", async () => {
    const { connection, sockets, advance } = harness([discovery(4100, "t")]);
    connection.reportIncognito(false);
    connection.reportFault("ruleset:adult", "Rule count limit exceeded");
    connection.ensureConnected();
    await flush();
    sockets[0]!.handlers.onOpen();

    expect(sockets[0]!.sent[0]!.payload).toEqual({
      browser: "Edge",
      version: "0.1.0",
      incognitoAllowed: false,
      faults: [{ code: "ruleset:adult", detail: "Rule count limit exceeded" }],
    });
    await advance(HEARTBEAT_INTERVAL_MS);
    expect(sockets[0]!.sent[1]!.payload).toMatchObject({ faults: [{ code: "ruleset:adult" }] });

    connection.clearFault("ruleset:adult");
    expect(sockets[0]!.sent).toHaveLength(3);
    expect(sockets[0]!.sent[2]!.payload).toMatchObject({ incognitoAllowed: false, faults: [] });
  });

  test("a change goes out at once while open, and only when something changed", async () => {
    const { connection, sockets } = harness([discovery(4100, "t")]);
    connection.ensureConnected();
    await flush();
    sockets[0]!.handlers.onOpen();
    // Unknown Incognito access is left out rather than guessed.
    expect(sockets[0]!.sent[0]!.payload).not.toHaveProperty("incognitoAllowed");

    connection.reportIncognito(true);
    connection.reportIncognito(true);
    expect(sockets[0]!.sent).toHaveLength(2);
    expect(sockets[0]!.sent[1]!.payload).toMatchObject({ incognitoAllowed: true });
  });

  test("a report made while disconnected waits for the next socket", async () => {
    const { connection, sockets, advance } = harness([discovery(4100, "a"), discovery(4200, "b")]);
    connection.ensureConnected();
    await flush();
    sockets[0]!.handlers.onOpen();
    sockets[0]!.handlers.onClose();
    connection.reportFault("ruleset:adult");
    expect(sockets[0]!.sent).toHaveLength(1);

    await advance(backoffDelay(0));
    sockets[1]!.handlers.onOpen();
    expect(sockets[1]!.sent[0]!.payload).toMatchObject({ faults: [{ code: "ruleset:adult" }] });
  });
});
