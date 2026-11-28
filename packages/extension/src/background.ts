import { NATIVE_DISCOVER, NATIVE_HOST_NAME } from "@ascend/shared";
import { detectBrowser } from "./browser.js";
import { createConnection } from "./connection.js";

/**
 * The extension's service worker: Chrome wiring around `connection.ts`, and
 * nothing that needs a test of its own. Stage 2 tickets add blocking, the side
 * panel and notifications here; this one only connects and heartbeats.
 *
 * An MV3 worker is suspended after about 30 seconds of quiet. An open
 * WebSocket that carries a message every 20 seconds keeps it awake (Chrome
 * 116+), which is one reason the heartbeat interval is 20 seconds. While the
 * Service is down there is no socket, the worker may be suspended, and a
 * pending retry timer dies with it; the alarm wakes the worker every 30
 * seconds to try again, so a Service restart is always picked up.
 */

const RECONNECT_ALARM = "ascend-reconnect";

const connection = createConnection({
  discover: () => chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: NATIVE_DISCOVER }),
  openSocket: (url, handlers) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => handlers.onOpen());
    socket.addEventListener("close", () => handlers.onClose());
    socket.addEventListener("message", (event) => handlers.onMessage(String(event.data)));
    return socket;
  },
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  identity: { browser: detectBrowser(navigator), version: chrome.runtime.getManifest().version },
  // A socket closing because the Service stopped is routine; any other failure
  // is worth seeing in the service worker's console.
  onError: (reason) => {
    if (reason !== "closed") console.warn(`Ascend: connection attempt failed: ${reason}`);
  },
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) connection.ensureConnected();
});
chrome.runtime.onStartup.addListener(() => connection.ensureConnected());
chrome.runtime.onInstalled.addListener(() => connection.ensureConnected());

// Creating an alarm that exists replaces it, so this is safe on every wake.
void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
connection.ensureConnected();
