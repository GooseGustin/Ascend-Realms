import { NATIVE_DISCOVER, NATIVE_HOST_NAME, type Notice } from "@ascend/shared";
import { detectBrowser } from "./browser.js";
import { createConnection } from "./connection.js";
import { showNotice } from "./notices.js";

/**
 * The extension's service worker: Chrome wiring around `connection.ts` and
 * `notices.ts`, and nothing that needs a test of its own. Later Stage 2
 * tickets add blocking and the side panel here; so far it connects,
 * heartbeats, and shows the notices the Service sends this browser.
 *
 * An MV3 worker is suspended after about 30 seconds of quiet. An open
 * WebSocket that carries a message every 20 seconds keeps it awake (Chrome
 * 116+), which is one reason the heartbeat interval is 20 seconds. While the
 * Service is down there is no socket, the worker may be suspended, and a
 * pending retry timer dies with it; the alarm wakes the worker every 30
 * seconds to try again, so a Service restart is always picked up.
 */

const RECONNECT_ALARM = "ascend-reconnect";

/** Where the shown-notice record lives in `chrome.storage.session`. */
const SHOWN_KEY = "shownNotices";

/**
 * Whether a window of this browser has the OS focus. It starts false and is
 * corrected by the first focus query; the Service treats a browser that has
 * never been focused by its connection time, so a wrong first beat is harmless.
 */
let focused = false;

/** Notices are shown one at a time, so two arriving together cannot race on the shown record. */
let showing: Promise<unknown> = Promise.resolve();

function show(notice: Notice): Promise<unknown> {
  const next = showing.then(() =>
    showNotice(
      {
        show: async (item) => {
          await chrome.notifications.create(item.id, {
            type: "basic",
            iconUrl: chrome.runtime.getURL("icon-128.png"),
            title: item.title,
            message: item.body,
            priority: 2,
            // A Reminder exists to interrupt; one that slid away on its own
            // while the user was in another window would have rung for nobody.
            requireInteraction: item.kind === "reminder",
          });
        },
        load: async () => {
          const stored = (await chrome.storage.session.get(SHOWN_KEY))[SHOWN_KEY];
          return typeof stored === "object" && stored !== null ? (stored as Record<string, number>) : {};
        },
        save: (record) => chrome.storage.session.set({ [SHOWN_KEY]: record }),
        now: Date.now,
      },
      notice,
    ),
  );
  // The chain carries on past a failure; the failure still reaches the caller.
  showing = next.catch(() => undefined);
  return next;
}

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
  focused: () => focused,
  onNotice: show,
});

// The Service sends each notice to the browser focused last, so a window
// gaining focus is reported at once rather than at the next heartbeat.
chrome.windows.onFocusChanged.addListener((windowId) => {
  focused = windowId !== chrome.windows.WINDOW_ID_NONE;
  if (focused) connection.reportFocus();
});
void chrome.windows.getLastFocused().then(
  (window) => {
    focused = window.focused;
    if (focused) connection.reportFocus();
  },
  () => undefined,
);

// Clicking a notification dismisses it; there is nothing further to open yet.
chrome.notifications.onClicked.addListener((id) => void chrome.notifications.clear(id));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) connection.ensureConnected();
});
chrome.runtime.onStartup.addListener(() => connection.ensureConnected());
chrome.runtime.onInstalled.addListener(() => connection.ensureConnected());

// Creating an alarm that exists replaces it, so this is safe on every wake.
void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
connection.ensureConnected();
