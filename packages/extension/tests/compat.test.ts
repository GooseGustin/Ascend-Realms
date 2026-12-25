import { describe, expect, test } from "bun:test";
import path from "node:path";
import { ASCEND_VERSION, NATIVE_DISCOVER_RESPONSE, versionMessage } from "@ascend/shared";
import { createConnection, type SocketHandlers } from "../src/connection";
import { createPanelBridge } from "../src/panel-bridge";
import type { PanelMessage } from "../src/panel-model";

// Issue #165: the Service answers each heartbeat with its release, and the
// extension says "update the Service" when they have drifted apart.

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function heartbeatAnswered(payload: unknown): Promise<string[]> {
  const seen: string[] = [];
  let handlers: SocketHandlers | undefined;
  const connection = createConnection({
    discover: async () => ({ type: NATIVE_DISCOVER_RESPONSE, port: 1234, token: "once" }),
    openSocket: (_url, given) => {
      handlers = given;
      return { send: () => undefined, close: () => undefined };
    },
    setTimer: () => 0,
    clearTimer: () => undefined,
    identity: { browser: "Chrome", version: "0.2.0" },
    onServiceVersion: (version) => seen.push(version),
  });
  connection.ensureConnected();
  await flush();
  handlers?.onOpen();
  handlers?.onMessage(JSON.stringify({ v: 1, id: "h1", kind: "response", type: "extension.heartbeat", payload }));
  return seen;
}

describe("the Service's version in the heartbeat answer", () => {
  test("reaches the extension", async () => {
    expect(await heartbeatAnswered({ ok: true, staleAfterMs: 60000, serviceVersion: "0.1.0" })).toEqual(["0.1.0"]);
  });

  test("is ignored when an older Service does not send it", async () => {
    expect(await heartbeatAnswered({ ok: true, staleAfterMs: 60000 })).toEqual([]);
  });
});

describe("the panel's compat notice", () => {
  function bridge() {
    return createPanelBridge({
      request: async () => ({}),
      capture: async () => "saved",
      loadQueue: async () => [],
      openApp: async () => undefined,
    });
  }

  test("is sent to a panel that is open, and to one that opens later", () => {
    const early: PanelMessage[] = [];
    const late: PanelMessage[] = [];
    const panel = bridge();
    panel.attach({ postMessage: (message) => void early.push(message) });
    panel.setCompat("Update the Service. Run ascend update.");
    panel.attach({ postMessage: (message) => void late.push(message) });

    const notice = { type: "compat" as const, message: "Update the Service. Run ascend update." };
    expect(early).toContainEqual(notice);
    expect(late).toContainEqual(notice);
  });

  test("is cleared when the versions agree again", () => {
    const messages: PanelMessage[] = [];
    const panel = bridge();
    panel.attach({ postMessage: (message) => void messages.push(message) });
    panel.setCompat("Update the Service.");
    panel.setCompat(null);
    expect(messages.filter((message) => message.type === "compat").at(-1)).toEqual({ type: "compat", message: null });
  });

  test("a newer extension tells the user to update the Service", () => {
    expect(versionMessage("0.1.0", "0.2.0", "extension")).toStartWith("Update the Service");
  });
});

describe("release version", () => {
  test("the manifest carries the one version every part of a release shares", async () => {
    const manifest = (await Bun.file(path.join(import.meta.dirname, "..", "manifest.json")).json()) as { version: string };
    expect(manifest.version).toBe(ASCEND_VERSION);
  });
});
