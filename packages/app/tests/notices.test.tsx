import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { dungeonEndedNotice, type SessionRecord } from "@ascend/shared";
import { noticeToast, Toasts, TOAST_FRESH_MS } from "../src/Toasts";
import { connectServiceEvents, type Presence, type SocketLike } from "../src/events";

// Issue #21: the toast half of a notice, and the tab telling the Service
// whether the user is looking at it.

afterEach(cleanup);

const session = (reason: SessionRecord["reason"]): SessionRecord => ({
  id: "run-1",
  realm: "Writing",
  preset: undefined,
  startedAt: 0,
  endedAt: 50 * 60_000,
  focusMinutes: 50,
  interruptions: 1,
  overrides: 0,
  blockedAttempts: 2,
  reason,
  path: "Core/Sessions/2026-11-28.md",
});

describe("Dungeon-ended toasts", () => {
  test("say the run ended, with its Realm and focus minutes", () => {
    const notice = dungeonEndedNotice(session("completed"), 1_000);
    if (!notice) throw new Error("expected a notice");
    const toast = noticeToast(notice, 1_000);
    if (!toast) throw new Error("expected a toast");
    render(<Toasts toasts={[toast]} onDismiss={() => undefined} />);
    expect(screen.getByRole("status").textContent).toContain("Dungeon ended");
    expect(screen.getByRole("status").textContent).toContain("Writing: 50 focus minutes");
  });

  test("are not raised for a run the user ended early", () => {
    expect(dungeonEndedNotice(session("ended-early"), 1_000)).toBeUndefined();
  });

  test("are not shown long after the run ended", () => {
    const notice = dungeonEndedNotice(session("completed"), 1_000);
    if (!notice) throw new Error("expected a notice");
    expect(noticeToast(notice, 1_000 + TOAST_FRESH_MS + 1)).toBeUndefined();
  });
});

describe("presence", () => {
  function fakePresence(initial: boolean) {
    let looking = initial;
    let listener: (() => void) | undefined;
    const presence: Presence = {
      looking: () => looking,
      subscribe: (onChange) => {
        listener = onChange;
        return () => {
          listener = undefined;
        };
      },
    };
    return {
      presence,
      set(value: boolean) {
        looking = value;
        listener?.();
      },
      subscribed: () => listener !== undefined,
    };
  }

  function fakeSockets() {
    const sockets: Array<SocketLike & { sent: Array<{ type: string; payload: unknown }> }> = [];
    const createSocket = (): SocketLike => {
      const socket = {
        onopen: null as SocketLike["onopen"],
        onmessage: null as SocketLike["onmessage"],
        onclose: null as SocketLike["onclose"],
        onerror: null as SocketLike["onerror"],
        sent: [] as Array<{ type: string; payload: unknown }>,
        send(data: string) {
          socket.sent.push(JSON.parse(data));
        },
        close() {
          socket.onclose?.({});
        },
      };
      sockets.push(socket);
      return socket;
    };
    return { sockets, createSocket };
  }

  const reports = (socket: { sent: Array<{ type: string; payload: unknown }> }) =>
    socket.sent.filter((sent) => sent.type === "app.presence").map((sent) => sent.payload);

  test("reports on open, then only when it changes", () => {
    const fake = fakePresence(true);
    const { sockets, createSocket } = fakeSockets();
    const stop = connectServiceEvents({ url: "ws://test", createSocket, onEvent: () => undefined, presence: fake.presence });
    const socket = sockets[0]!;
    // Nothing goes out before the socket is open.
    fake.set(false);
    expect(socket.sent).toEqual([]);
    socket.onopen?.({});
    expect(reports(socket)).toEqual([{ looking: false }]);
    fake.set(false);
    fake.set(true);
    expect(reports(socket)).toEqual([{ looking: false }, { looking: true }]);
    stop();
    expect(fake.subscribed()).toBe(false);
  });

  test("a reconnect reports afresh, because the Service forgot the old socket", async () => {
    const fake = fakePresence(true);
    const { sockets, createSocket } = fakeSockets();
    const stop = connectServiceEvents({
      url: "ws://test",
      createSocket,
      retryMs: 1,
      onEvent: () => undefined,
      presence: fake.presence,
    });
    sockets[0]!.onopen?.({});
    sockets[0]!.onclose?.({});
    await new Promise((resolve) => setTimeout(resolve, 10));
    sockets[1]!.onopen?.({});
    expect(reports(sockets[1]!)).toEqual([{ looking: true }]);
    stop();
  });
});
