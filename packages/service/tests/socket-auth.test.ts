import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXTENSION_ORIGIN } from "@ascend/shared";
import { SOCKET_PATH, startService, type RunningService } from "../src/server.js";

// Issue #55: the WebSocket upgrade follows the HTTP rule. An allowed Origin
// narrows who may connect; a credential is still required.

setDefaultTimeout(30_000);

let root: string;
let service: RunningService | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-socket-auth-"));
});

afterEach(async () => {
  await service?.stop();
  service = undefined;
  await rm(root, { recursive: true, force: true });
});

async function start(): Promise<RunningService> {
  service = await startService({
    vault: path.join(root, "vault"),
    configDir: path.join(root, "config"),
    environment: "development",
    bootstrap: true,
  });
  return service;
}

/** The session cookie, obtained the way the CLI-credentialed handshake hands it out. */
async function sessionCookie(running: RunningService): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${running.server.port}/api/handshake`, {
    method: "POST",
    headers: { "x-ascend-token": running.token },
  });
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

/** Asks for an upgrade over plain HTTP, so the refusal's status is visible. */
function upgrade(running: RunningService, headers: Record<string, string>, query = ""): Promise<Response> {
  return fetch(`http://127.0.0.1:${running.server.port}${SOCKET_PATH}${query}`, {
    headers: {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      ...headers,
    },
  });
}

/**
 * Opens a real socket; Bun's client accepts headers, which a browser's does
 * not. An opened socket is closed again, and the close is awaited, before the
 * outcome is reported: stopping the Service inside the client's own close
 * dispatch never settles in Bun.
 */
async function outcome(running: RunningService, headers: Record<string, string>): Promise<"open" | "refused"> {
  const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
  const socket = new BunWebSocket(`ws://127.0.0.1:${running.server.port}${SOCKET_PATH}`, { headers });
  const result = await new Promise<"open" | "refused">((resolve) => {
    socket.addEventListener("open", () => resolve("open"));
    socket.addEventListener("error", () => resolve("refused"));
    socket.addEventListener("close", () => resolve("refused"));
  });
  if (result === "open") {
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
    socket.close();
    await closed;
    await Bun.sleep(20);
  }
  return result;
}

describe("the WebSocket upgrade", () => {
  test("refuses the app's origin without a session", async () => {
    const running = await start();
    const response = await upgrade(running, { origin: `http://127.0.0.1:${running.server.port}` });
    expect(response.status).toBe(401);
  });

  test("never opens a socket for the app's origin without a session", async () => {
    const running = await start();
    expect(await outcome(running, { origin: `http://127.0.0.1:${running.server.port}` })).toBe("refused");
  });

  test("opens for the app's origin with its session cookie", async () => {
    const running = await start();
    const cookie = await sessionCookie(running);
    expect(await outcome(running, { origin: `http://127.0.0.1:${running.server.port}`, cookie })).toBe("open");
  });

  test("refuses the session cookie from a hostile origin", async () => {
    const running = await start();
    const cookie = await sessionCookie(running);
    const response = await upgrade(running, { origin: "https://evil.example", cookie });
    expect(response.status).toBe(401);
  });

  test("refuses the extension's origin without a minted token", async () => {
    const running = await start();
    const response = await upgrade(running, { origin: EXTENSION_ORIGIN });
    expect(response.status).toBe(401);
  });

  test("refuses another Host, even with a minted token", async () => {
    const running = await start();
    const minted = await fetch(`http://127.0.0.1:${running.server.port}/api/handshake/token`, {
      method: "POST",
      headers: { "x-ascend-token": running.token },
    });
    const { token } = (await minted.json()) as { token: string };
    const response = await upgrade(
      running,
      { origin: EXTENSION_ORIGIN, host: `attacker.example:${running.server.port}` },
      `?token=${encodeURIComponent(token)}`,
    );
    expect(response.status).toBe(401);
  });
});

describe("the HTTP routes on a running Service", () => {
  test("refuse another Host header", async () => {
    const running = await start();
    const response = await fetch(`http://127.0.0.1:${running.server.port}/api/status`, {
      headers: { host: `attacker.example:${running.server.port}`, "x-ascend-token": running.token },
    });
    expect(response.status).toBe(403);
  });

  test("refuse an allowed origin with no credential", async () => {
    const running = await start();
    const response = await fetch(`http://127.0.0.1:${running.server.port}/api/status`, {
      headers: { origin: `http://127.0.0.1:${running.server.port}` },
    });
    expect(response.status).toBe(401);
  });
});
