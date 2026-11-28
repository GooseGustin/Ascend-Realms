import { describe, expect, test } from "bun:test";
import { NATIVE_DISCOVER_RESPONSE, NOTICE_SHOW, type Notice } from "@ascend/shared";
import { createConnection, parseNoticeShow, type SocketHandlers } from "../src/connection";
import { SHOWN_MEMORY_MS, showNotice } from "../src/notices";

// Issue #21: the extension shows the notices the Service sends this browser,
// acknowledges each, and never shows the same notice twice.

const notice: Notice = {
  id: "reminder:Core/Daily/2026-11-28.md:4:14:30:1000",
  kind: "reminder",
  title: "Reminder · 14:30",
  body: "Call the bank",
  missed: false,
  createdAt: 1_000,
};

function showEnvelope(payload: unknown = notice): string {
  return JSON.stringify({ v: 1, id: "n1", kind: "event", type: NOTICE_SHOW, payload });
}

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

/** A fake browser: notifications on screen, and the session-storage record. */
function browser(now = 5_000) {
  const onScreen: string[] = [];
  let record: Record<string, number> = {};
  return {
    onScreen,
    record: () => record,
    deps: {
      show: async (item: Notice) => {
        onScreen.push(item.id);
      },
      load: async () => ({ ...record }),
      save: async (next: Record<string, number>) => {
        record = next;
      },
      now: () => now,
    },
  };
}

describe("showNotice", () => {
  test("shows a notice once and treats a resend as a repeat", async () => {
    const fake = browser();
    expect(await showNotice(fake.deps, notice)).toBe("shown");
    expect(await showNotice(fake.deps, notice)).toBe("repeat");
    expect(fake.onScreen).toEqual([notice.id]);
  });

  test("forgets notices once the Service would no longer resend them", async () => {
    const fake = browser(10_000_000);
    await fake.deps.save({ old: 10_000_000 - SHOWN_MEMORY_MS - 1, recent: 10_000_000 - 1_000 });
    await showNotice(fake.deps, notice);
    expect(Object.keys(fake.record()).sort()).toEqual([notice.id, "recent"].sort());
  });

  test("a broken record still lets the notification through", async () => {
    const fake = browser();
    const deps = {
      ...fake.deps,
      load: async () => {
        throw new Error("storage unavailable");
      },
      save: async () => {
        throw new Error("storage unavailable");
      },
    };
    expect(await showNotice(deps, notice)).toBe("shown");
    expect(fake.onScreen).toEqual([notice.id]);
  });
});

describe("parseNoticeShow", () => {
  test("reads notice.show and ignores the broadcast meant for the app", () => {
    expect(parseNoticeShow(showEnvelope())).toEqual(notice);
    expect(parseNoticeShow(JSON.stringify({ v: 1, id: "7", kind: "event", type: "notice.raised", payload: notice }))).toBeUndefined();
    expect(parseNoticeShow(showEnvelope({ id: "x" }))).toBeUndefined();
    expect(parseNoticeShow("not json")).toBeUndefined();
  });
});

describe("the connection and notices", () => {
  function harness(onNotice: (item: Notice) => Promise<unknown>, focused = () => false) {
    const sockets: Array<{ handlers: SocketHandlers; sent: Array<{ type: string; payload: Record<string, unknown> }> }> = [];
    const errors: string[] = [];
    const connection = createConnection({
      discover: async () => ({ type: NATIVE_DISCOVER_RESPONSE, port: 4100, token: "t" }),
      openSocket: (_url, handlers) => {
        const socket = { handlers, sent: [] as Array<{ type: string; payload: Record<string, unknown> }> };
        sockets.push(socket);
        return { send: (data) => socket.sent.push(JSON.parse(data)), close: () => undefined };
      },
      setTimer: () => 0,
      clearTimer: () => undefined,
      identity: { browser: "Chrome", version: "0.1.0" },
      onError: (reason) => errors.push(reason),
      focused,
      onNotice,
    });
    return { connection, sockets, errors };
  }

  async function opened(h: ReturnType<typeof harness>) {
    h.connection.ensureConnected();
    await flush();
    const socket = h.sockets[0]!;
    socket.handlers.onOpen();
    return socket;
  }

  test("shows a notice.show and acknowledges it", async () => {
    const shown: string[] = [];
    const h = harness(async (item) => shown.push(item.id));
    const socket = await opened(h);
    socket.handlers.onMessage(showEnvelope());
    await flush();
    expect(shown).toEqual([notice.id]);
    expect(socket.sent.filter((sent) => sent.type === "notice.ack").map((sent) => sent.payload)).toEqual([{ id: notice.id }]);
  });

  test("a notification that fails is not acknowledged, so the Service asks another browser", async () => {
    const h = harness(async () => {
      throw new Error("notifications blocked");
    });
    const socket = await opened(h);
    socket.handlers.onMessage(showEnvelope());
    await flush();
    expect(socket.sent.some((sent) => sent.type === "notice.ack")).toBe(false);
    expect(h.errors.some((reason) => reason.startsWith("notice_failed"))).toBe(true);
  });

  test("ignores the broadcast notice.raised, which is the app's toast", async () => {
    const shown: string[] = [];
    const h = harness(async (item) => shown.push(item.id));
    const socket = await opened(h);
    socket.handlers.onMessage(JSON.stringify({ v: 1, id: "7", kind: "event", type: "notice.raised", payload: notice }));
    await flush();
    expect(shown).toEqual([]);
  });

  test("heartbeats say whether the browser is focused, and focus sends one at once", async () => {
    let focused = false;
    const h = harness(async () => undefined, () => focused);
    const socket = await opened(h);
    expect(socket.sent[0]).toMatchObject({ type: "extension.heartbeat", payload: { focused: false } });
    focused = true;
    h.connection.reportFocus();
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1]).toMatchObject({ type: "extension.heartbeat", payload: { browser: "Chrome", focused: true } });
  });

  test("reportFocus does nothing while disconnected", async () => {
    const h = harness(async () => undefined, () => true);
    h.connection.reportFocus();
    expect(h.sockets).toHaveLength(0);
  });
});
