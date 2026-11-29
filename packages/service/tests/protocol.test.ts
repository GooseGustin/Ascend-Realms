import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { ProtocolEnvelope } from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex } from "../src/indexer.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import {
  createDedupCache,
  createEventLog,
  ErrorCodes,
  handleMessage,
  publishEvent,
  publishObservation,
  type ProtocolContext,
} from "../src/protocol.js";
import { SOCKET_PATH, startService, type RunningService } from "../src/server.js";
import { createExtensionRegistry } from "../src/extensions.js";

// The socket-transport tests start a real Service, which under a loaded
// full-suite run can pass Bun's 5 s default; see bootstrap.test.ts.
setDefaultTimeout(30_000);

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let clock: number;
let changes: string[][];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-protocol-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  clock = 1_000_000;
  changes = [];
  context = {
    vault,
    database,
    onChange: (paths) => changes.push(paths),
    logger: { tail: async (count) => `last ${count}` },
    events: createEventLog(5),
    dedup: createDedupCache(60_000),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () =>
      serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    extensions: createExtensionRegistry(),
    now: () => clock,
  };
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

function command(id: string, type: string, payload: unknown = {}): string {
  return JSON.stringify({ v: 1, id, kind: "command", type, payload });
}

async function send(raw: string): Promise<ProtocolEnvelope[]> {
  return handleMessage(context, raw);
}

async function only(raw: string): Promise<ProtocolEnvelope> {
  const replies = await send(raw);
  expect(replies).toHaveLength(1);
  return replies[0]!;
}

function codeOf(envelope: ProtocolEnvelope): unknown {
  return (envelope.payload as { code?: unknown }).code;
}

describe("envelope validation", () => {
  test("rejects text that is not JSON", async () => {
    const reply = await only("{not json");

    expect(reply.kind).toBe("error");
    expect(codeOf(reply)).toBe(ErrorCodes.invalidJson);
  });

  test("rejects an envelope without an id", async () => {
    const reply = await only(JSON.stringify({ v: 1, kind: "command", type: "realm.list", payload: {} }));

    expect(reply.kind).toBe("error");
    expect(codeOf(reply)).toBe(ErrorCodes.invalidEnvelope);
  });

  test("rejects a kind other than command", async () => {
    const reply = await only(JSON.stringify({ v: 1, id: "a", kind: "event", type: "realm.list", payload: {} }));

    expect(codeOf(reply)).toBe(ErrorCodes.invalidEnvelope);
    expect(reply.id).toBe("a");
  });

  test("rejects another protocol version", async () => {
    const reply = await only(JSON.stringify({ v: 2, id: "a", kind: "command", type: "realm.list", payload: {} }));

    expect(codeOf(reply)).toBe(ErrorCodes.unsupportedVersion);
  });

  test("rejects an unknown command", async () => {
    const reply = await only(command("a", "vault.explode"));

    expect(reply).toMatchObject({ v: 1, id: "a", kind: "error", type: "vault.explode" });
    expect(codeOf(reply)).toBe(ErrorCodes.unknownCommand);
  });

  test("rejects a payload missing a required field", async () => {
    const reply = await only(command("a", "note.read", {}));

    expect(codeOf(reply)).toBe(ErrorCodes.invalidPayload);
  });

  test("reports a missing note as not_found", async () => {
    const reply = await only(command("a", "note.read", { path: "Core/Nowhere.md" }));

    expect(codeOf(reply)).toBe(ErrorCodes.notFound);
  });
});

describe("commands", () => {
  test("realm.list answers from the index", async () => {
    const reply = await only(command("a", "realm.list"));

    expect(reply).toMatchObject({ v: 1, id: "a", kind: "response", type: "realm.list" });
    const { realms } = reply.payload as { realms: { path: string }[] };
    expect(realms.map((realm) => realm.path)).toContain("Core");
  });

  test("note.save writes the file, reindexes it and reports the change", async () => {
    const reply = await only(command("a", "note.save", { path: "Core/Socket.md", content: "# Socket\n\nbody\n" }));

    expect(reply.kind).toBe("response");
    expect(await readFile(path.join(vault, "Core", "Socket.md"), "utf8")).toContain("body");
    expect(changes).toEqual([["Core/Socket.md"]]);

    const read = await only(command("b", "note.read", { path: "Core/Socket.md" }));
    expect((read.payload as { content: string }).content).toContain("body");
  });

  test("task.create then task.complete goes through the shared operations", async () => {
    const created = await only(command("a", "task.create", { realm: "Core", text: "Socket task" }));
    expect(created.kind).toBe("response");
    const task = created.payload as { path: string; line: number };
    expect(task.path).toBe("Core/Tasks.md");

    const completed = await only(command("b", "task.complete", { path: task.path, line: task.line }));
    expect(completed.payload).toMatchObject({ ok: true });
    expect(await readFile(path.join(vault, "Core", "Tasks.md"), "utf8")).toContain("- [x] Socket task");
  });

  test("task.create refuses a destination outside the two task homes", async () => {
    const reply = await only(command("a", "task.create", { realm: "Core", path: "Core/Elsewhere.md", text: "x" }));

    expect(codeOf(reply)).toBe("invalid_destination");
  });

  test("logs.tail clamps its line count", async () => {
    const reply = await only(command("a", "logs.tail", { lines: 9999 }));

    expect(reply.payload).toEqual({ logs: "last 500" });
  });
});

describe("deduplication", () => {
  test("a repeated id inside 60 seconds acts once and gets the same reply", async () => {
    const raw = command("retry-1", "task.create", { realm: "Core", text: "Only once" });

    const first = await send(raw);
    clock += 59_000;
    const second = await send(raw);

    expect(second).toEqual(first);
    const tasks = await readFile(path.join(vault, "Core", "Tasks.md"), "utf8");
    expect(tasks.match(/Only once/g)).toHaveLength(1);
    expect(changes).toHaveLength(1);
  });

  test("concurrent duplicates still act once", async () => {
    const raw = command("retry-2", "task.create", { realm: "Core", text: "Raced" });

    await Promise.all([send(raw), send(raw), send(raw)]);

    const tasks = await readFile(path.join(vault, "Core", "Tasks.md"), "utf8");
    expect(tasks.match(/Raced/g)).toHaveLength(1);
  });

  test("the same id after 60 seconds is a new command", async () => {
    const raw = command("retry-3", "task.create", { realm: "Core", text: "Twice" });

    await send(raw);
    clock += 60_001;
    await send(raw);

    const tasks = await readFile(path.join(vault, "Core", "Tasks.md"), "utf8");
    expect(tasks.match(/Twice/g)).toHaveLength(2);
  });
});

describe("hello", () => {
  test("replays the events after since", async () => {
    for (const n of [1, 2, 3]) publishEvent(context.events, "index.changed", { n });

    const replies = await send(command("h", "hello", { since: 1, epoch: context.events.epoch }));

    expect(replies[0]).toMatchObject({ kind: "response", type: "hello" });
    expect(replies[0]!.payload).toMatchObject({ replay: true, replayed: 2, seq: 3 });
    expect(replies.slice(1).map((event) => [event.kind, event.id])).toEqual([
      ["event", "2"],
      ["event", "3"],
    ]);
  });

  test("replays nothing when the client is up to date", async () => {
    publishEvent(context.events, "index.changed", {});

    const replies = await send(command("h", "hello", { since: 1 }));

    expect(replies).toHaveLength(1);
    expect(replies[0]!.payload).toMatchObject({ replay: true, replayed: 0 });
  });

  test("sends a snapshot when the missed events have left the ring", async () => {
    for (let n = 0; n < 8; n += 1) publishEvent(context.events, "index.changed", { n });

    const replies = await send(command("h", "hello", { since: 1 }));

    expect(replies).toHaveLength(1);
    const payload = replies[0]!.payload as { replay: boolean; snapshot: { realms: unknown[]; vault: string } };
    expect(payload.replay).toBe(false);
    expect(payload.snapshot.vault).toBe(vault);
    expect(payload.snapshot.realms.length).toBeGreaterThan(0);
  });

  test("sends a snapshot to a client from another Service lifetime", async () => {
    publishEvent(context.events, "index.changed", {});

    const replies = await send(command("h", "hello", { since: 0, epoch: "some-other-epoch" }));

    expect(replies[0]!.payload).toMatchObject({ replay: false });
  });

  test("sends a snapshot when since is absent", async () => {
    const replies = await send(command("h", "hello"));

    expect(replies[0]!.payload).toMatchObject({ replay: false });
  });

  test("is never deduplicated", async () => {
    publishEvent(context.events, "index.changed", {});
    await send(command("h", "hello", { since: 0 }));
    publishEvent(context.events, "index.changed", {});

    const replies = await send(command("h", "hello", { since: 0 }));

    expect(replies).toHaveLength(3);
  });
});

describe("observation", () => {
  test("pushes index, git and rollover events, but not on the first tick", () => {
    const log = context.events;
    publishObservation(log, undefined, { gitState: "clean", date: "2026-11-24" }, { changed: 0, removed: 0 });
    expect(log.seq).toBe(0);

    publishObservation(
      log,
      { gitState: "clean", date: "2026-11-24" },
      { gitState: "2", date: "2026-11-25" },
      { changed: 1, removed: 0 },
    );

    expect(log.buffer.map((event) => event.type)).toEqual([
      "index.changed",
      "git.state.changed",
      "daily.rollover",
    ]);
    expect(log.buffer[2]!.payload).toEqual({ date: "2026-11-25", previous: "2026-11-24" });
  });
});

describe("socket transport", () => {
  let service: RunningService | undefined;

  afterEach(async () => {
    await service?.stop();
    service = undefined;
  });

  async function start(): Promise<RunningService> {
    service = await startService({
      vault: path.join(root, "served"),
      configDir: path.join(root, "config"),
      environment: "development",
      bootstrap: true,
    });
    return service;
  }

  // Bun's WebSocket client accepts headers, which a browser's does not; that is
  // how a test stands in for a page on another origin.
  function openSocket(running: RunningService, origin: string, cookie?: string): WebSocket {
    // The DOM lib's constructor signature shadows Bun's, which takes options.
    const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
    const headers = cookie === undefined ? { origin } : { origin, cookie };
    return new BunWebSocket(`ws://127.0.0.1:${running.server.port}${SOCKET_PATH}`, { headers });
  }

  /** The app tab's session cookie, handed out by a handshake that presents the CLI credential. */
  async function sessionCookie(running: RunningService): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${running.server.port}/api/handshake`, {
      method: "POST",
      headers: { "x-ascend-token": running.token },
    });
    return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  }

  test("refuses the upgrade to a hostile origin", async () => {
    const running = await start();
    const response = await fetch(`http://127.0.0.1:${running.server.port}${SOCKET_PATH}`, {
      headers: {
        origin: "https://evil.example",
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("never opens a socket for a hostile origin", async () => {
    const running = await start();
    const socket = openSocket(running, "https://evil.example");

    const outcome = await new Promise<string>((resolve) => {
      socket.addEventListener("open", () => resolve("open"));
      socket.addEventListener("error", () => resolve("error"));
      socket.addEventListener("close", () => resolve("close"));
    });

    expect(outcome).not.toBe("open");
  });

  test("answers hello over a real socket from the app's origin", async () => {
    const running = await start();
    const port = running.server.port;
    const socket = openSocket(running, `http://127.0.0.1:${port}`, await sessionCookie(running));

    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("socket failed to open")));
    });
    const reply = new Promise<ProtocolEnvelope>((resolve) => {
      socket.addEventListener("message", (message) => resolve(JSON.parse(String(message.data)) as ProtocolEnvelope));
    });
    socket.send(command("h", "hello"));

    expect(await reply).toMatchObject({ v: 1, id: "h", kind: "response", type: "hello" });
    // Wait for the close to land before afterEach stops the Service: stopping
    // the server inside the client's own close dispatch never settles in Bun.
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
    socket.close();
    await closed;
    await Bun.sleep(20);
  });
});
