import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  EXTENSION_ORIGIN,
  NOTICE_ACK_TIMEOUT_MS,
  NOTICE_FRESH_MS,
  NOTICE_SHOW,
  type Notice,
  type ProtocolEnvelope,
  type ReminderFired,
  type SessionRecord,
} from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import { createExtensionRegistry, type SocketConnection } from "../src/extensions.js";
import { connectionClosed, createNoticeDispatcher, type NoticeDispatcher, stopNotices } from "../src/notices.js";
import {
  createDedupCache,
  createEventLog,
  ErrorCodes,
  EVENTS,
  type EventLog,
  handleMessage,
  type ProtocolContext,
  publishEvent,
  watchForNotices,
} from "../src/protocol.js";
import { getDatabasePath } from "../src/config.js";
import { SOCKET_PATH, startService, type RunningService } from "../src/server.js";

// Issue #21: a notice goes to one browser, the most recently active, and falls
// back to the next when it is not acknowledged. Driven through handleMessage
// with a hand-run clock, a real vault and an in-memory database.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const CHROME: SocketConnection = { id: "socket-chrome", client: "extension" };
const EDGE: SocketConnection = { id: "socket-edge", client: "extension" };
const APP: SocketConnection = { id: "socket-app", client: "app" };

let root: string;
let database: Database;
let context: ProtocolContext;
let dispatcher: NoticeDispatcher;
let events: EventLog;
let now: number;
let timers: Map<number, { at: number; callback: () => void }>;
let nextHandle: number;
/** Every notice.show the Service sent, by socket id. */
let shown: Array<{ to: string; id: string }>;
/** Sockets that are open; a send to any other fails as it would on a closed socket. */
let open: Set<string>;
let commandId = 0;

function makeDispatcher(): NoticeDispatcher {
  return createNoticeDispatcher({
    database,
    clock: {
      now: () => now,
      setTimer: (callback, delayMs) => {
        nextHandle += 1;
        timers.set(nextHandle, { at: now + delayMs, callback });
        return nextHandle;
      },
      clearTimer: (handle) => {
        timers.delete(handle as number);
      },
    },
    extensions: context.extensions,
    send: (to, envelope: ProtocolEnvelope) => {
      if (!open.has(to)) return false;
      if (envelope.type === NOTICE_SHOW) shown.push({ to, id: (envelope.payload as Notice).id });
      return true;
    },
    broadcast: (notice) => {
      publishEvent(events, EVENTS.noticeRaised, notice);
    },
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-notices-"));
  const vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  now = Date.parse("2026-11-28T14:30:00Z");
  timers = new Map();
  nextHandle = 0;
  shown = [];
  open = new Set([CHROME.id, EDGE.id, APP.id]);
  events = createEventLog();
  context = {
    vault,
    database,
    onChange: () => {},
    logger: { tail: async () => "" },
    events,
    dedup: createDedupCache(),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    extensions: createExtensionRegistry(60_000),
    now: () => now,
  };
  dispatcher = makeDispatcher();
  context.notices = dispatcher;
  watchForNotices(events, dispatcher);
});

afterEach(async () => {
  stopNotices(dispatcher);
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(connection: SocketConnection | undefined, type: string, payload: unknown = {}): Promise<ProtocolEnvelope> {
  commandId += 1;
  const raw = JSON.stringify({ v: 1, id: `c${commandId}`, kind: "command", type, payload });
  const [reply] = await handleMessage(context, raw, connection);
  if (!reply) throw new Error("no reply");
  return reply;
}

function beat(connection: SocketConnection, browser: string, focused?: boolean): Promise<ProtocolEnvelope> {
  return send(connection, "extension.heartbeat", { browser, version: "0.1.0", ...(focused === undefined ? {} : { focused }) });
}

/** Moves the clock, firing every timer that comes due on the way. */
function advance(ms: number): void {
  const until = now + ms;
  for (;;) {
    const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    timers.delete(due[0]);
    now = due[1].at;
    due[1].callback();
  }
  now = until;
}

function reminder(overrides: Partial<ReminderFired> = {}): ReminderFired {
  return {
    path: "Core/Daily/2026-11-28.md",
    line: 4,
    time: "14:30",
    text: "Call the bank",
    blockId: undefined,
    date: "2026-11-28",
    dueAt: now,
    firedAt: now,
    missed: false,
    ...overrides,
  };
}

function fire(overrides: Partial<ReminderFired> = {}): string {
  const fired = reminder(overrides);
  publishEvent(events, EVENTS.reminderFired, fired);
  return `reminder:${fired.path}:${fired.line}:${fired.time}:${fired.firedAt}`;
}

/** Chrome connects first; Edge connects later and is the window the user is in. */
async function bothConnected(): Promise<void> {
  await beat(CHROME, "Chrome");
  now += 1_000;
  await beat(EDGE, "Edge", true);
}

describe("single-recipient delivery", () => {
  test("a notice goes to the most recently active browser only", async () => {
    await bothConnected();
    const id = fire();
    expect(shown).toEqual([{ to: EDGE.id, id }]);
  });

  test("focusing a window moves the next notice to that browser", async () => {
    await bothConnected();
    now += 1_000;
    await beat(CHROME, "Chrome", true);
    const id = fire();
    expect(shown).toEqual([{ to: CHROME.id, id }]);
  });

  test("every app tab gets the notice as a toast event", async () => {
    await bothConnected();
    fire();
    const raised = events.buffer.filter((event) => event.type === EVENTS.noticeRaised);
    expect(raised).toHaveLength(1);
    expect(raised[0]?.payload).toMatchObject({ kind: "reminder", title: "Reminder · 14:30", body: "Call the bank" });
  });

  test("an acknowledged notice is never offered again", async () => {
    await bothConnected();
    const id = fire();
    const reply = await send(EDGE, "notice.ack", { id });
    expect(reply.payload).toEqual({ ok: true, delivered: true });
    advance(NOTICE_ACK_TIMEOUT_MS * 5);
    expect(shown).toEqual([{ to: EDGE.id, id }]);
  });

  test("an unacknowledged notice falls back to the next browser after the timeout", async () => {
    await bothConnected();
    const id = fire();
    advance(NOTICE_ACK_TIMEOUT_MS - 1);
    expect(shown).toHaveLength(1);
    advance(1);
    expect(shown).toEqual([
      { to: EDGE.id, id },
      { to: CHROME.id, id },
    ]);
    await send(CHROME, "notice.ack", { id });
    advance(NOTICE_ACK_TIMEOUT_MS * 5);
    expect(shown).toHaveLength(2);
  });

  test("a socket closing mid-delivery falls back at once", async () => {
    await bothConnected();
    const id = fire();
    open.delete(EDGE.id);
    connectionClosed(dispatcher, EDGE.id);
    expect(shown).toEqual([
      { to: EDGE.id, id },
      { to: CHROME.id, id },
    ]);
  });

  test("a late acknowledgement from a passed-over browser stops the fallback", async () => {
    await bothConnected();
    const id = fire();
    advance(NOTICE_ACK_TIMEOUT_MS);
    expect(shown.at(-1)).toEqual({ to: CHROME.id, id });
    const reply = await send(EDGE, "notice.ack", { id });
    expect(reply.payload).toEqual({ ok: true, delivered: true });
    // Chrome answering afterwards changes nothing: it is already delivered.
    expect((await send(CHROME, "notice.ack", { id })).payload).toEqual({ ok: true, delivered: false });
  });

  test("a send that fails passes straight to the next browser", async () => {
    await bothConnected();
    open.delete(EDGE.id);
    const id = fire();
    expect(shown).toEqual([{ to: CHROME.id, id }]);
  });

  test("with no browser connected the notice waits for the first to connect", async () => {
    const id = fire();
    expect(shown).toEqual([]);
    now += 60_000;
    await beat(CHROME, "Chrome");
    expect(shown).toEqual([{ to: CHROME.id, id }]);
  });

  test("after every browser is passed over, a reconnect gets it", async () => {
    await bothConnected();
    const id = fire();
    advance(NOTICE_ACK_TIMEOUT_MS * 2);
    expect(shown).toHaveLength(2);
    advance(NOTICE_ACK_TIMEOUT_MS * 5);
    expect(shown).toHaveLength(2);
    const reconnected: SocketConnection = { id: "socket-edge-2", client: "extension" };
    open.add(reconnected.id);
    await beat(reconnected, "Edge");
    expect(shown.at(-1)).toEqual({ to: reconnected.id, id });
  });

  test("a stale notice is not offered to a browser that connects too late", async () => {
    fire();
    now += NOTICE_FRESH_MS + 1;
    await beat(CHROME, "Chrome");
    expect(shown).toEqual([]);
  });

  test("the same notice raised twice rings once", async () => {
    await bothConnected();
    const fired = reminder();
    publishEvent(events, EVENTS.reminderFired, fired);
    publishEvent(events, EVENTS.reminderFired, fired);
    expect(shown).toHaveLength(1);
    expect(events.buffer.filter((event) => event.type === EVENTS.noticeRaised)).toHaveLength(1);
  });
});

describe("no duplicate after a reconnect or a restart", () => {
  test("a delivered notice is not offered to a browser that reconnects", async () => {
    await bothConnected();
    const id = fire();
    await send(EDGE, "notice.ack", { id });
    const reconnected: SocketConnection = { id: "socket-edge-2", client: "extension" };
    open.add(reconnected.id);
    open.delete(EDGE.id);
    connectionClosed(dispatcher, EDGE.id);
    await beat(reconnected, "Edge", true);
    expect(shown).toEqual([{ to: EDGE.id, id }]);
  });

  test("a restart offers what was undelivered and nothing that was delivered", async () => {
    const delivered = fire({ line: 4 });
    const pending = fire({ line: 5, time: "14:31" });
    await beat(CHROME, "Chrome");
    // Chrome was offered both; it acknowledges only the first before the Service stops.
    await send(CHROME, "notice.ack", { id: delivered });
    stopNotices(dispatcher);

    // A new Service lifetime: same database, fresh registry and sockets.
    shown = [];
    context.extensions = createExtensionRegistry(60_000);
    dispatcher = makeDispatcher();
    context.notices = dispatcher;
    now += 30_000;
    await beat(EDGE, "Edge");
    expect(shown).toEqual([{ to: EDGE.id, id: pending }]);
  });
});

describe("the app tab", () => {
  test("while the user is looking at an app tab, its toast is the delivery", async () => {
    await bothConnected();
    expect((await send(APP, "app.presence", { looking: true })).payload).toEqual({ ok: true });
    fire();
    expect(shown).toEqual([]);
    expect(events.buffer.filter((event) => event.type === EVENTS.noticeRaised)).toHaveLength(1);
  });

  test("an app tab in the background does not stop the notification", async () => {
    await bothConnected();
    await send(APP, "app.presence", { looking: true });
    await send(APP, "app.presence", { looking: false });
    const id = fire();
    expect(shown).toEqual([{ to: EDGE.id, id }]);
  });

  test("a closed app tab stops counting as watched", async () => {
    await bothConnected();
    await send(APP, "app.presence", { looking: true });
    connectionClosed(dispatcher, APP.id);
    const id = fire();
    expect(shown).toEqual([{ to: EDGE.id, id }]);
  });

  test("only the extension acknowledges and only the app reports presence", async () => {
    const ack = await send(APP, "notice.ack", { id: "x" });
    expect(ack.kind).toBe("error");
    expect((ack.payload as { code: string }).code).toBe(ErrorCodes.forbidden);
    const presence = await send(CHROME, "app.presence", { looking: true });
    expect((presence.payload as { code: string }).code).toBe(ErrorCodes.forbidden);
    const missing = await send(APP, "app.presence", {});
    expect((missing.payload as { code: string }).code).toBe(ErrorCodes.invalidPayload);
  });
});

describe("Dungeon-ended notices", () => {
  function session(reason: SessionRecord["reason"]): SessionRecord {
    return {
      id: `run-${reason}`,
      realm: "Coding",
      preset: "Deep Work",
      startedAt: now - 25 * 60_000,
      endedAt: now,
      focusMinutes: 25,
      interruptions: 0,
      overrides: 0,
      blockedAttempts: 0,
      reason,
      path: "Core/Sessions/2026-11-28.md",
    };
  }

  test("a run that ended on its own notifies one browser", async () => {
    await bothConnected();
    publishEvent(events, "session.written", session("completed"));
    expect(shown).toEqual([{ to: EDGE.id, id: "dungeon-ended:run-completed" }]);
    const raised = events.buffer.find((event) => event.type === EVENTS.noticeRaised);
    expect(raised?.payload).toMatchObject({ title: "Dungeon ended", body: "Coding · Deep Work: 25 focus minutes" });
  });

  test("a run closed by a restart is announced too", async () => {
    await bothConnected();
    publishEvent(events, "session.written", session("recovered"));
    expect(shown).toEqual([{ to: EDGE.id, id: "dungeon-ended:run-recovered" }]);
  });

  test("ending early raises no notice", async () => {
    await bothConnected();
    publishEvent(events, "session.written", session("ended-early"));
    expect(shown).toEqual([]);
    expect(events.buffer.some((event) => event.type === EVENTS.noticeRaised)).toBe(false);
  });
});

describe("over a real socket", () => {
  let service: RunningService | undefined;

  afterEach(async () => {
    await service?.stop();
    service = undefined;
  });

  async function mintToken(running: RunningService): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${running.server.port}/api/handshake/token`, {
      method: "POST",
      headers: { "x-ascend-token": running.token },
    });
    return ((await response.json()) as { token: string }).token;
  }

  async function openSocket(
    running: RunningService,
    origin: string,
    token?: string,
  ): Promise<{ socket: WebSocket; received: ProtocolEnvelope[] }> {
    const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
    const query = token === undefined ? "" : `?token=${encodeURIComponent(token)}`;
    const socket = new BunWebSocket(`ws://127.0.0.1:${running.server.port}${SOCKET_PATH}${query}`, {
      headers: { origin },
    });
    const received: ProtocolEnvelope[] = [];
    socket.addEventListener("message", (message) => received.push(JSON.parse(String(message.data)) as ProtocolEnvelope));
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("refused")));
    });
    return { socket, received };
  }

  async function until(check: () => boolean): Promise<void> {
    for (let tries = 0; tries < 100 && !check(); tries += 1) await Bun.sleep(20);
  }

  async function closeSocket(socket: WebSocket): Promise<void> {
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
    socket.close();
    await closed;
    await Bun.sleep(20);
  }

  function beatOver(socket: WebSocket, id: string, browser: string, focused: boolean): void {
    socket.send(
      JSON.stringify({ v: 1, id, kind: "command", type: "extension.heartbeat", payload: { browser, version: "0.1.0", focused } }),
    );
  }

  test("a pending notice goes to one extension, never the app, and is recorded delivered", async () => {
    const running = await startService({
      vault: path.join(root, "real-vault"),
      configDir: path.join(root, "real-config"),
      environment: "development",
    });
    service = running;
    // A notice an earlier lifetime left undelivered, as after a restart.
    const notice: Notice = {
      id: "reminder:Core/Daily/x.md:1:14:30:1",
      kind: "reminder",
      title: "Reminder · 14:30",
      body: "Call the bank",
      missed: false,
      createdAt: Date.now(),
    };
    const side = new Database(getDatabasePath(running.vault, "development"));
    side.run("INSERT INTO notices(id, notice_json, created_at) VALUES (?, ?, ?)", [
      notice.id,
      JSON.stringify(notice),
      notice.createdAt,
    ]);

    // The app side needs a credential too; the CLI token stands in for its session cookie.
    const app = await openSocket(running, `http://127.0.0.1:${running.server.port}`, running.token);
    const edge = await openSocket(running, EXTENSION_ORIGIN, await mintToken(running));
    beatOver(edge.socket, "b1", "Edge", true);
    await until(() => edge.received.some((envelope) => envelope.type === NOTICE_SHOW));
    expect(edge.received.find((envelope) => envelope.type === NOTICE_SHOW)?.payload).toEqual(notice);

    edge.socket.send(JSON.stringify({ v: 1, id: "a1", kind: "command", type: "notice.ack", payload: { id: notice.id } }));
    await until(() => edge.received.some((envelope) => envelope.id === "a1"));
    expect(edge.received.find((envelope) => envelope.id === "a1")?.payload).toEqual({ ok: true, delivered: true });
    const row = side.query("SELECT delivered_to FROM notices WHERE id = ?").get(notice.id) as { delivered_to: string };
    expect(row.delivered_to).toBe("Edge");
    side.close();

    // A second browser connecting afterwards is not offered what Edge showed.
    const chrome = await openSocket(running, EXTENSION_ORIGIN, await mintToken(running));
    beatOver(chrome.socket, "b2", "Chrome", false);
    await until(() => chrome.received.some((envelope) => envelope.id === "b2"));
    expect(chrome.received.some((envelope) => envelope.type === NOTICE_SHOW)).toBe(false);
    expect(app.received.some((envelope) => envelope.type === NOTICE_SHOW)).toBe(false);

    for (const client of [app, edge, chrome]) await closeSocket(client.socket);
  });
});
