import {
  BLOCKING_MESSAGES,
  DYNAMIC_RULES_FAULT,
  NATIVE_DISCOVER,
  NATIVE_HOST_NAME,
  type Notice,
  parseBlockingRules,
  rulesetFaultCode,
} from "@ascend/shared";
import { detectBrowser } from "./browser.js";
import { createConnection } from "./connection.js";
import { createEnforcer, emptyStore, type EnforcerStore } from "./enforcer.js";
import { showNotice } from "./notices.js";
import { challengeFor, onHosts, requestPass } from "./passes.js";
import { BLOCKED_MESSAGE, BLOCKED_PAGE, CHALLENGE_MESSAGE, CHALLENGE_PAGE, PASS_MESSAGE } from "./rules.js";

/**
 * The extension's service worker: Chrome wiring around `connection.ts`,
 * `notices.ts`, `enforcer.ts` and `passes.ts`, and nothing that needs a test of its own.
 * Every decision is made in those modules; this file only hands them the
 * browser. Later Stage 2 tickets add the side panel here.
 *
 * An MV3 worker is suspended after about 30 seconds of quiet. An open
 * WebSocket that carries a message every 20 seconds keeps it awake (Chrome
 * 116+), which is one reason the heartbeat interval is 20 seconds. While the
 * Service is down there is no socket, the worker may be suspended, and a
 * pending retry timer dies with it; the alarm wakes the worker every 30
 * seconds to try again, so a Service restart is always picked up.
 *
 * Blocking does not need the worker awake. Chrome holds the dynamic rules
 * itself, across suspension and browser restarts, and a second alarm wakes
 * the worker at the run's end time, or when a Soft Block pass closes, to
 * recompile them.
 */

const RECONNECT_ALARM = "ascend-reconnect";
const EXPIRY_ALARM = "ascend-dungeon-end";

/** Where the shown-notice record lives in `chrome.storage.session`. */
const SHOWN_KEY = "shownNotices";

/** Where the blocking rules and unsent blocked attempts live in `chrome.storage.local`. */
const BLOCKING_KEY = "blocking";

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

async function loadBlocking(): Promise<EnforcerStore> {
  try {
    const value = (await chrome.storage.local.get(BLOCKING_KEY))[BLOCKING_KEY];
    if (typeof value !== "object" || value === null) return emptyStore();
    const record = value as { rules?: unknown; pending?: unknown };
    const pending: Record<string, number> = {};
    if (typeof record.pending === "object" && record.pending !== null) {
      for (const [runId, count] of Object.entries(record.pending)) {
        if (typeof count === "number" && count > 0) pending[runId] = Math.floor(count);
      }
    }
    return { rules: parseBlockingRules(record.rules), pending };
  } catch {
    return emptyStore();
  }
}

// Deferred so the enforcer and the connection can each reach the other.
let requestService: (type: string, payload: Record<string, unknown>) => Promise<unknown> = () =>
  Promise.reject(new Error("not_connected"));

const enforcer = createEnforcer({
  load: loadBlocking,
  save: (store) => chrome.storage.local.set({ [BLOCKING_KEY]: store }),
  getRules: () => chrome.declarativeNetRequest.getDynamicRules(),
  updateRules: (removeRuleIds, addRules) =>
    chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules }),
  scheduleExpiry: (at) => {
    // A second past the end, so the compiler sees the run as over when it wakes.
    if (at === undefined) void chrome.alarms.clear(EXPIRY_ALARM);
    else void chrome.alarms.create(EXPIRY_ALARM, { when: at + 1_000 });
  },
  // A tab left open on a site whose pass closed would outlast its ten
  // minutes; reloading it sends the page load through the challenge again.
  passesClosed: (hosts) => {
    void chrome.tabs.query({}).then(
      (tabs) => {
        for (const tab of tabs) {
          if (tab.id !== undefined && onHosts(tab.url, hosts)) void chrome.tabs.reload(tab.id).catch(() => undefined);
        }
      },
      () => undefined,
    );
  },
  request: (type, payload) => requestService(type, payload),
  now: () => Date.now(),
  onError: (message) => console.warn(`Ascend: ${message}`),
  // Chrome refusing the rules is a Protection Gap (issue #22): the fault rides
  // every heartbeat until an update succeeds. Only called after the module
  // has run to the end, by which point `connection` exists.
  reportFault: (detail) => connection.reportFault(DYNAMIC_RULES_FAULT, detail),
  clearFault: () => connection.clearFault(DYNAMIC_RULES_FAULT),
  // The Always-Blocked categories (issue #17) are static rulesets declared
  // in the manifest; only which are switched on changes.
  getEnabledRulesets: () => chrome.declarativeNetRequest.getEnabledRulesets(),
  updateEnabledRulesets: (enableRulesetIds, disableRulesetIds) =>
    chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds }),
  reportRulesetFault: (id, detail) => connection.reportFault(rulesetFaultCode(id), detail),
  clearRulesetFault: (id) => connection.clearFault(rulesetFaultCode(id)),
});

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
  onOpen: () => void enforcer.connected(),
  onEvent: (type, payload) => {
    if (type === BLOCKING_MESSAGES.rules) void enforcer.receive(payload);
  },
});
requestService = (type, payload) => connection.request(type, payload);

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

// The blocked page reports each load. Only the extension's own page is
// believed: a count that any sender could raise would make the Session lie.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (!sender.url?.startsWith(chrome.runtime.getURL(BLOCKED_PAGE.slice(1)))) return;
  if (typeof message !== "object" || message === null) return;
  if ((message as { type?: unknown }).type === BLOCKED_MESSAGE) void enforcer.blocked();
});

// Protection Gaps (issue #22). Incognito access off means a private window is
// unblocked, so every heartbeat says whether it is allowed. Toggling it in the
// browser's extension page restarts the worker, but it is read again on every
// alarm too, because that is cheap.
const checkIncognito = (): void => {
  chrome.extension.isAllowedIncognitoAccess().then(
    (allowed) => connection.reportIncognito(allowed),
    () => undefined,
  );
};

// The challenge page of a Soft Block (issue #13): it reports its load like the
// blocked page, asks what to show, and hands over a typed phrase. Only the
// extension's own challenge page is listened to, for the same reason.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (!sender.url?.startsWith(chrome.runtime.getURL(CHALLENGE_PAGE.slice(1)))) return;
  if (typeof message !== "object" || message === null) return;
  const { type, host, phrase } = message as { type?: unknown; host?: unknown; phrase?: unknown };
  if (type === BLOCKED_MESSAGE) {
    void enforcer.blocked();
    return;
  }
  if (typeof host !== "string") return;
  if (type === CHALLENGE_MESSAGE) {
    void loadBlocking().then((store) => sendResponse(challengeFor(store.rules, host, Date.now())));
    return true;
  }
  if (type === PASS_MESSAGE) {
    void requestPass(
      { request: (kind, payload) => requestService(kind, payload), apply: (rules) => enforcer.receive(rules) },
      host,
      typeof phrase === "string" ? phrase : undefined,
    ).then(sendResponse);
    return true;
  }
  return;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    checkIncognito();
    connection.ensureConnected();
    void enforcer.reconcile();
  }
  if (alarm.name === EXPIRY_ALARM) void enforcer.reconcile();
});
chrome.runtime.onStartup.addListener(() => connection.ensureConnected());
chrome.runtime.onInstalled.addListener(() => connection.ensureConnected());

// Creating an alarm that exists replaces it, so this is safe on every wake.
void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
// Every wake puts the browser's rules right from storage before anything else,
// so a run that ended while the worker slept is cleared at once.
void enforcer.reconcile();
checkIncognito();
connection.ensureConnected();
