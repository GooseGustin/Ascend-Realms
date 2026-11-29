import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { EXTENSION_ORIGIN, type ProtocolEnvelope } from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import {
  connectedExtensions,
  createExtensionRegistry,
  forgetConnection,
  type SocketConnection,
} from "../src/extensions.js";
import {
  createDedupCache,
  createEventLog,
  ErrorCodes,
  EVENTS,
  handleMessage,
  type ProtocolContext,
} from "../src/protocol.js";
import { SOCKET_PATH, startService, type RunningService } from "../src/server.js";

// Issue #10: the extension connects over the socket and sends heartbeats; the
// app learns which browsers are connected.

setDefaultTimeout(30_000);

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const CHROME: SocketConnection = { id: "socket-chrome", client: "extension" };
const EDGE: SocketConnection = { id: "socket-edge", client: "extension" };

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-extension-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function command(id: string, type: string, payload: unknown = {}): string {
  return JSON.stringify({ v: 1, id, kind: "command", type, payload });
}

describe("heartbeat at the protocol seam", () => {
  let database: Database;
  let context: ProtocolContext;
  let clock: number;

  beforeEach(async () => {
    const vault = path.join(root, "vault");
    await bootstrapVault(vault);
    database = new Database(":memory:");
    await migrateDatabase(database, SCHEMA_DIR);
    clock = Date.parse("2026-11-28T09:00:00Z");
    context = {
      vault,
      database,
      onChange: () => {},
      logger: { tail: async () => "" },
      events: createEventLog(),
      dedup: createDedupCache(),
      describe: () => ({ vault, environment: "development", port: 0 }),
      snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
      extensions: createExtensionRegistry(60_000),
      now: () => clock,
    };
  });

  afterEach(() => database.close());

  async function beat(id: string, connection: SocketConnection | undefined, browser = "Chrome"): Promise<ProtocolEnvelope> {
    const replies = await handleMessage(
      context,
      command(id, "extension.heartbeat", { browser, version: "0.1.0" }),
      connection,
    );
    expect(replies).toHaveLength(1);
    return replies[0]!;
  }

  function changeEvents(): ProtocolEnvelope[] {
    return context.events.buffer.filter((event) => event.type === EVENTS.extensionsChanged);
  }

  test("a heartbeat from the extension's socket counts its browser as connected", async () => {
    const reply = await beat("h1", CHROME);

    expect(reply).toMatchObject({ v: 1, id: "h1", kind: "response", type: "extension.heartbeat", payload: { ok: true } });
    expect(connectedExtensions(context.extensions, clock)).toEqual([
      {
        browser: "Chrome",
        version: "0.1.0",
        connectedAt: "2026-11-28T09:00:00.000Z",
        lastHeartbeatAt: "2026-11-28T09:00:00.000Z",
      },
    ]);
  });

  test("only the first heartbeat on a socket tells the app", async () => {
    await beat("h1", CHROME);
    clock += 20_000;
    await beat("h2", CHROME);

    expect(changeEvents()).toHaveLength(1);
    expect(changeEvents()[0]!.payload).toMatchObject({ extensions: [{ browser: "Chrome" }] });
    // The later beat moves lastHeartbeatAt but keeps the original connection time.
    expect(connectedExtensions(context.extensions, clock)[0]).toMatchObject({
      connectedAt: "2026-11-28T09:00:00.000Z",
      lastHeartbeatAt: "2026-11-28T09:00:20.000Z",
    });
  });

  test("lists Chrome and Edge side by side", async () => {
    await beat("h1", EDGE, "Edge");
    await beat("h2", CHROME, "Chrome");

    expect(connectedExtensions(context.extensions, clock).map((entry) => entry.browser)).toEqual(["Chrome", "Edge"]);
  });

  test("a socket that stops beating stops counting, and counts again when it resumes", async () => {
    await beat("h1", CHROME);
    clock += 60_001;
    expect(connectedExtensions(context.extensions, clock)).toEqual([]);

    await beat("h2", CHROME);
    expect(connectedExtensions(context.extensions, clock)).toHaveLength(1);
    expect(changeEvents()).toHaveLength(2);
  });

  test("a closed socket is forgotten", async () => {
    await beat("h1", CHROME);
    expect(forgetConnection(context.extensions, CHROME.id, clock)).toBe(true);
    expect(connectedExtensions(context.extensions, clock)).toEqual([]);
    expect(forgetConnection(context.extensions, CHROME.id, clock)).toBe(false);
  });

  test("the app's socket, or no socket at all, may not send a heartbeat", async () => {
    const fromApp = await beat("h1", { id: "socket-app", client: "app" });
    const fromNobody = await beat("h2", undefined);

    expect(fromApp).toMatchObject({ kind: "error", payload: { code: ErrorCodes.forbidden } });
    expect(fromNobody).toMatchObject({ kind: "error", payload: { code: ErrorCodes.forbidden } });
    expect(connectedExtensions(context.extensions, clock)).toEqual([]);
  });

  test("a heartbeat needs a browser name", async () => {
    const replies = await handleMessage(context, command("h1", "extension.heartbeat", {}), CHROME);
    expect(replies[0]).toMatchObject({ kind: "error", payload: { code: ErrorCodes.invalidPayload } });
  });

  test("an unknown browser name is shown as Chromium, not refused", async () => {
    await beat("h1", CHROME, "<script>");
    expect(connectedExtensions(context.extensions, clock)[0]!.browser).toBe("Chromium");
  });
});

describe("the extension over a real socket", () => {
  let service: RunningService | undefined;
  const configDir = (): string => path.join(root, "config");

  afterEach(async () => {
    await service?.stop();
    service = undefined;
  });

  async function start(): Promise<RunningService> {
    service = await startService({ vault: path.join(root, "vault"), configDir: configDir(), environment: "development" });
    return service;
  }

  /** What the native host does for the extension: spend the CLI credential on a one-time token. */
  async function mintToken(running: RunningService): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${running.server.port}/api/handshake/token`, {
      method: "POST",
      headers: { "x-ascend-token": running.token },
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { token: string }).token;
  }

  function openSocket(running: RunningService, origin: string, token: string | undefined): WebSocket {
    const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
    const query = token === undefined ? "" : `?token=${encodeURIComponent(token)}`;
    return new BunWebSocket(`ws://127.0.0.1:${running.server.port}${SOCKET_PATH}${query}`, { headers: { origin } });
  }

  function outcome(socket: WebSocket): Promise<"open" | "refused"> {
    return new Promise((resolve) => {
      socket.addEventListener("open", () => resolve("open"));
      socket.addEventListener("error", () => resolve("refused"));
      socket.addEventListener("close", () => resolve("refused"));
    });
  }

  function nextMessage(socket: WebSocket, id: string): Promise<ProtocolEnvelope> {
    return new Promise((resolve) => {
      const listener = (message: MessageEvent): void => {
        const envelope = JSON.parse(String(message.data)) as ProtocolEnvelope;
        if (envelope.id !== id) return;
        socket.removeEventListener("message", listener);
        resolve(envelope);
      };
      socket.addEventListener("message", listener);
    });
  }

  async function close(socket: WebSocket): Promise<void> {
    if (socket.readyState === WebSocket.CLOSED) return;
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
    socket.close();
    await closed;
    await Bun.sleep(20);
  }

  async function listed(running: RunningService): Promise<string[]> {
    const response = await fetch(`http://127.0.0.1:${running.server.port}/api/extensions`, {
      headers: { "x-ascend-token": running.token },
    });
    const body = (await response.json()) as { extensions: Array<{ browser: string }> };
    return body.extensions.map((entry) => entry.browser);
  }

  test("connects with a minted token, heartbeats, and shows up in /api/extensions", async () => {
    const running = await start();
    const socket = openSocket(running, EXTENSION_ORIGIN, await mintToken(running));
    expect(await outcome(socket)).toBe("open");

    const reply = nextMessage(socket, "beat-1");
    socket.send(command("beat-1", "extension.heartbeat", { browser: "Edge", version: "0.1.0" }));
    expect(await reply).toMatchObject({ kind: "response", payload: { ok: true } });
    expect(await listed(running)).toEqual(["Edge"]);

    await close(socket);
    expect(await listed(running)).toEqual([]);
  });

  test("refuses the extension's origin without a token, or with a spent one", async () => {
    const running = await start();
    const token = await mintToken(running);

    expect(await outcome(openSocket(running, EXTENSION_ORIGIN, undefined))).toBe("refused");
    const first = openSocket(running, EXTENSION_ORIGIN, token);
    expect(await outcome(first)).toBe("open");
    await close(first);
    expect(await outcome(openSocket(running, EXTENSION_ORIGIN, token))).toBe("refused");
  });

  test("does not accept the CLI credential in place of a minted token", async () => {
    const running = await start();
    expect(await outcome(openSocket(running, EXTENSION_ORIGIN, running.token))).toBe("refused");
  });

  test("refuses every other extension origin, even with a valid token", async () => {
    const running = await start();
    const other = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    expect(await outcome(openSocket(running, other, await mintToken(running)))).toBe("refused");
    const preflight = await fetch(`http://127.0.0.1:${running.server.port}/api/status`, {
      method: "OPTIONS",
      headers: { origin: other },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    const allowed = await fetch(`http://127.0.0.1:${running.server.port}/api/status`, {
      method: "OPTIONS",
      headers: { origin: EXTENSION_ORIGIN },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe(EXTENSION_ORIGIN);
  });

  test("an app socket may not pose as the extension", async () => {
    const running = await start();
    // The app side needs a credential too; the CLI token stands in for its session cookie.
    const socket = openSocket(running, `http://127.0.0.1:${running.server.port}`, running.token);
    expect(await outcome(socket)).toBe("open");

    const reply = nextMessage(socket, "beat-1");
    socket.send(command("beat-1", "extension.heartbeat", { browser: "Chrome" }));
    expect(await reply).toMatchObject({ kind: "error", payload: { code: ErrorCodes.forbidden } });
    expect(await listed(running)).toEqual([]);
    await close(socket);
  });

  test("after a Service restart, a fresh discovery connects again", async () => {
    // The first Service never finishes stopping (below), so its database stays
    // open and Windows will not delete its directory. It lives outside `root`
    // and is left for the OS to clean up with the rest of the temp directory.
    const firstRoot = await mkdtemp(path.join(tmpdir(), "ascend-extension-first-"));
    const first = await startService({
      vault: path.join(firstRoot, "vault"),
      configDir: path.join(firstRoot, "config"),
      environment: "development",
    });
    const socket = openSocket(first, EXTENSION_ORIGIN, await mintToken(first));
    expect(await outcome(socket)).toBe("open");
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
    // Not awaited: with the client socket in the same process, Bun's graceful
    // server.stop() stops listening but never settles once the Service has
    // closed an open socket. Across two processes, as in real use, it does.
    void first.stop();
    await closed;

    // A new lifetime with another port, as after a real restart.
    const second = await start();
    expect(second.server.port).not.toBe(first.server.port);
    const again = openSocket(second, EXTENSION_ORIGIN, await mintToken(second));
    expect(await outcome(again)).toBe("open");
    await close(again);
  });
});
