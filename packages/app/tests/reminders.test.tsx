import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProtocolEnvelope, ReminderFired } from "@ascend/shared";
import { renderMarkdown } from "../src/panels/markdown";
import { addToast, reminderToast, Toasts, TOAST_FRESH_MS } from "../src/Toasts";
import { connectServiceEvents, type SocketLike } from "../src/events";

afterEach(cleanup);

describe("the reading view", () => {
  const DAILY = [
    "- [ ] 14:30 call the bank",
    "- [ ] @1600 pick up the parcel",
    "- [ ] 2024 review",
    "- [x] 11:00 already done",
  ].join("\n");

  function highlighted(html: string): string[] {
    const host = document.createElement("div");
    host.innerHTML = html;
    return [...host.querySelectorAll(".asc-reminder")].map((node) => node.textContent ?? "");
  }

  test("highlights the leading time of an open task in today's Daily Note", () => {
    const html = renderMarkdown(DAILY, { reminders: true });
    expect(highlighted(html)).toEqual(["14:30", "@1600"]);
    expect(html).toContain("call the bank");
  });

  test("highlights nothing in any other note", () => {
    expect(highlighted(renderMarkdown(DAILY))).toEqual([]);
  });

  test("still escapes what follows the time", () => {
    const html = renderMarkdown("- [ ] 09:00 <script>alert(1)</script>", { reminders: true });
    expect(html).not.toContain("<script>");
    expect(highlighted(html)).toEqual(["09:00"]);
  });
});

const fired = (overrides: Partial<ReminderFired> = {}): ReminderFired => ({
  path: "Core/Daily/2026-11-28.md",
  line: 4,
  time: "14:30",
  text: "call the bank",
  blockId: undefined,
  date: "2026-11-28",
  dueAt: 1_000,
  firedAt: 1_000,
  missed: false,
  ...overrides,
});

describe("Reminder toasts", () => {
  test("say the time, and say 'missed at' when the firing was late", () => {
    expect(reminderToast(fired(), 1_000)).toMatchObject({
      title: "Reminder · 14:30",
      body: "call the bank",
      missed: false,
    });
    expect(reminderToast(fired({ missed: true }), 1_000)?.title).toBe("Missed at 14:30");
  });

  test("are not raised for a firing long past, such as a replay to a tab opened later", () => {
    expect(reminderToast(fired(), 1_000 + TOAST_FRESH_MS + 1)).toBeUndefined();
  });

  test("a replayed firing does not stack a second toast", () => {
    const toast = reminderToast(fired(), 1_000);
    if (!toast) throw new Error("expected a toast");
    expect(addToast(addToast([], toast), toast)).toHaveLength(1);
  });

  test("render in the corner and dismiss on request", () => {
    const toast = reminderToast(fired({ missed: true }), 1_000);
    if (!toast) throw new Error("expected a toast");
    const onDismiss = mock((_id: string) => undefined);
    render(<Toasts toasts={[toast]} onDismiss={onDismiss} />);

    expect(screen.getByRole("status").textContent).toContain("Missed at 14:30");
    expect(screen.getByRole("status").textContent).toContain("call the bank");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss: Missed at 14:30" }));
    expect(onDismiss).toHaveBeenCalledWith(toast.id);
  });
});

/** A socket the test drives by hand. */
function fakeSockets() {
  const sockets: Array<SocketLike & { sent: unknown[]; push: (message: unknown) => void }> = [];
  const createSocket = (): SocketLike => {
    const socket = {
      onopen: null as SocketLike["onopen"],
      onmessage: null as SocketLike["onmessage"],
      onclose: null as SocketLike["onclose"],
      onerror: null as SocketLike["onerror"],
      sent: [] as unknown[],
      send(data: string) {
        socket.sent.push(JSON.parse(data));
      },
      close() {
        socket.onclose?.({});
      },
      push(message: unknown) {
        socket.onmessage?.({ data: JSON.stringify(message) });
      },
    };
    sockets.push(socket);
    return socket;
  };
  return { sockets, createSocket };
}

const event = (id: number, type = "reminder.fired"): ProtocolEnvelope => ({
  v: 1,
  id: String(id),
  kind: "event",
  type,
  payload: {},
});

const helloReply = (payload: Record<string, unknown>) => ({
  v: 1,
  id: "x",
  kind: "response",
  type: "hello",
  payload,
});

describe("the Service event client", () => {
  test("says hello on open and delivers each event once", () => {
    const { sockets, createSocket } = fakeSockets();
    const received: string[] = [];
    const stop = connectServiceEvents({ url: "ws://test", createSocket, onEvent: (e) => received.push(e.id) });
    const socket = sockets[0]!;
    socket.onopen?.({});
    expect(socket.sent[0]).toMatchObject({ kind: "command", type: "hello", payload: { since: 0 } });

    socket.push(helloReply({ epoch: "e1", seq: 2, replay: true }));
    socket.push(event(1));
    socket.push(event(2));
    socket.push(event(2)); // the same event live and in the replay
    socket.push(event(3));
    expect(received).toEqual(["1", "2", "3"]);
    stop();
  });

  test("after a Service restart, asks the new lifetime from its start", async () => {
    const { sockets, createSocket } = fakeSockets();
    const received: string[] = [];
    const stop = connectServiceEvents({
      url: "ws://test",
      createSocket,
      retryMs: 1,
      onEvent: (e) => received.push(e.id),
    });
    const first = sockets[0]!;
    first.onopen?.({});
    first.push(helloReply({ epoch: "e1", seq: 0, replay: true }));
    first.push(event(1));
    first.onclose?.({});

    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = sockets[1]!;
    second.onopen?.({});
    expect(second.sent[0]).toMatchObject({ payload: { since: 1, epoch: "e1" } });
    // The Service is a new lifetime, so it cannot replay; the client asks again from 0.
    second.push(helloReply({ epoch: "e2", seq: 1, replay: false }));
    expect(second.sent[1]).toMatchObject({ payload: { since: 0, epoch: "e2" } });
    second.push(helloReply({ epoch: "e2", seq: 1, replay: true }));
    // Its event 1 is the missed Reminder fired on start-up, not a repeat of e1's.
    second.push(event(1));
    expect(received).toEqual(["1", "1"]);
    stop();
  });
});
