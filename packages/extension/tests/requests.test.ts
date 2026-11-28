import { describe, expect, test } from "bun:test";
import { NATIVE_DISCOVER_RESPONSE } from "@ascend/shared";
import { createConnection, type ConnectionDeps, REQUEST_TIMEOUT_MS, type SocketHandlers } from "../src/connection";

// Commands and events over the connection: what the enforcer relies on to ask
// for the rules and to report blocked attempts. A fake socket records what
// was sent; the test plays the Service's replies into it.

interface FakeSocket {
  sent: Array<{ id: string; type: string; kind: string; payload: unknown }>;
  handlers: SocketHandlers;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

async function open(extra: Partial<ConnectionDeps> = {}) {
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, () => void>();
  let handle = 0;
  const connection = createConnection({
    discover: async () => ({ type: NATIVE_DISCOVER_RESPONSE, port: 4100, token: "t" }),
    openSocket: (_url, handlers) => {
      const socket: FakeSocket = { sent: [], handlers };
      sockets.push(socket);
      return { send: (data) => socket.sent.push(JSON.parse(data)), close: () => undefined };
    },
    setTimer: (callback, ms) => {
      handle += 1;
      // Only the request timeout is fired by hand; the heartbeat is left alone.
      if (ms === REQUEST_TIMEOUT_MS) timers.set(handle, callback);
      return handle;
    },
    clearTimer: (id) => {
      timers.delete(id as number);
    },
    identity: { browser: "Chrome", version: "0.1.0" },
    ...extra,
  });
  connection.ensureConnected();
  await settle();
  sockets[0]!.handlers.onOpen();
  const reply = (kind: string, payload: unknown): void => {
    const sent = sockets[0]!.sent.at(-1)!;
    sockets[0]!.handlers.onMessage(JSON.stringify({ v: 1, id: sent.id, kind, type: sent.type, payload }));
  };
  const timeOut = (): void => {
    for (const callback of [...timers.values()]) callback();
    timers.clear();
  };
  return { connection, socket: sockets[0]!, reply, timeOut };
}

describe("requests", () => {
  test("resolve with the Service's response", async () => {
    const { connection, socket, reply } = await open();
    const answer = connection.request("blocking.rules", {});
    expect(socket.sent.at(-1)).toMatchObject({ v: 1, kind: "command", type: "blocking.rules", payload: {} });
    reply("response", { dungeon: null });
    expect(await answer).toEqual({ dungeon: null });
  });

  test("reject with the error code the Service answers with", async () => {
    const { connection, reply } = await open();
    const answer = connection.request("blocking.attempts", { runId: "r", count: 1 });
    reply("error", { code: "forbidden", message: "no" });
    await expect(answer).rejects.toThrow("forbidden");
  });

  test("reject when the socket closes first", async () => {
    const { connection, socket } = await open();
    const answer = connection.request("blocking.rules", {});
    socket.handlers.onClose();
    await expect(answer).rejects.toThrow("closed");
  });

  test("reject when no reply comes, so a half-open socket cannot hang a caller", async () => {
    const { connection, timeOut } = await open();
    const answer = connection.request("blocking.rules", {});
    timeOut();
    await expect(answer).rejects.toThrow("timeout");
  });

  test("reject at once when no socket is open", async () => {
    const connection = createConnection({
      discover: () => new Promise(() => undefined),
      openSocket: () => ({ send: () => undefined, close: () => undefined }),
      setTimer: () => 0,
      clearTimer: () => undefined,
      identity: { browser: "Chrome", version: "0.1.0" },
    });
    await expect(connection.request("blocking.rules", {})).rejects.toThrow("not_connected");
  });
});

describe("events", () => {
  test("are handed on, and each open is announced", async () => {
    const events: Array<{ type: string; payload: unknown }> = [];
    let opened = 0;
    const { socket } = await open({
      onEvent: (type, payload) => events.push({ type, payload }),
      onOpen: () => {
        opened += 1;
      },
    });
    expect(opened).toBe(1);
    socket.handlers.onMessage(
      JSON.stringify({ v: 1, id: "9", kind: "event", type: "blocking.rules", payload: { dungeon: null } }),
    );
    socket.handlers.onMessage("not json");
    // A notice for this browser goes to the notice handler, not to onEvent.
    socket.handlers.onMessage(JSON.stringify({ v: 1, id: "10", kind: "event", type: "notice.show", payload: {} }));
    expect(events).toEqual([{ type: "blocking.rules", payload: { dungeon: null } }]);
  });
});
