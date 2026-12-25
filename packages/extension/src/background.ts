import {
  BLOCKING_MESSAGES,
  DYNAMIC_RULES_FAULT,
  NATIVE_DISCOVER,
  NATIVE_HOST_NAME,
  type Notice,
  parseBlockingRules,
  versionMessage,
} from "@ascend/shared";
import { detectBrowser } from "./browser.js";
import { createConnection } from "./connection.js";
import { createEnforcer, emptyStore, type EnforcerStore } from "./enforcer.js";
import { showNotice } from "./notices.js";
import { isOwnPage, isTopLevelLoad } from "./page.js";
import { challengeFor, requestPass } from "./passes.js";
import { CAPTURE_MENU, captureFromClick } from "./capture.js";
import { createOutbox, parseQueue } from "./outbox.js";
import { createPanelBridge, type PanelPort } from "./panel-bridge.js";
import { openAppPlan, PANEL_PAGE, PANEL_PORT, panelOptionsFor, queueLabel } from "./panel-model.js";
import { BLOCKED_MESSAGE, BLOCKED_PAGE, CHALLENGE_MESSAGE, CHALLENGE_PAGE, PASS_MESSAGE } from "./rules.js";

/**
 * The extension's service worker: Chrome wiring around `connection.ts`,
 * `notices.ts`, `enforcer.ts` and `passes.ts`, and nothing that needs a test of its own.
 * Every decision is made in those modules; this file only hands them the
 * browser. The side panel (issue #18) is wired at the bottom: the worker owns
 * the socket, so the panel page talks to it over a port and never to the Service.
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

/** Where captures waiting for the Service live in `chrome.storage.local`: at most 50, emptied on send. */
const OUTBOX_KEY = "outbox";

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
  // A tab left open on a site the new rules shut would keep playing: a run
  // starting with it open, or a pass closing. Reloading it sends the page
  // load through the blocked page or the challenge.
  reloadShut: (shut) => {
    void chrome.tabs.query({}).then(
      (tabs) => {
        for (const tab of tabs) {
          if (tab.id !== undefined && shut(tab.url)) void chrome.tabs.reload(tab.id).catch(() => undefined);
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
});

const outbox = createOutbox({
  load: async () => {
    try {
      return parseQueue((await chrome.storage.local.get(OUTBOX_KEY))[OUTBOX_KEY]);
    } catch {
      return [];
    }
  },
  save: (queue) => chrome.storage.local.set({ [OUTBOX_KEY]: queue }),
  request: (type, payload, id) => connection.request(type, payload, id),
  notify: (message) => {
    // A fresh id each time, so a second capture is not folded into the first's notification.
    void chrome.notifications
      .create(`capture-${crypto.randomUUID()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon-128.png"),
        title: "Ascend Realms",
        message,
      })
      .catch(() => undefined);
  },
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
});

// The Service's port, once discovered. The side panel is switched off on the
// tab that is the app, which is the loopback tab on this port.
let servicePort: number | undefined;

const panelBridge = createPanelBridge({
  request: (type, payload) => requestService(type, payload),
  // The panel's Quick-capture shares the right-click path: same outbox, same
  // command, same entry format. Silent because the panel prints its own result.
  capture: (text) => outbox.capture({ kind: "text", text }, { silent: true }),
  loadQueue: async () => (await outbox.pending()).map((item) => ({ id: item.id, label: queueLabel(item.capture) })),
  openApp: async () => {
    if (servicePort === undefined) throw new Error("not_connected");
    const plan = openAppPlan(await chrome.tabs.query({}), servicePort);
    if (plan.kind === "open") {
      await chrome.tabs.create({ url: plan.url, active: true });
      return;
    }
    const tab = await chrome.tabs.update(plan.tabId, { active: true });
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
  },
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
  onServiceVersion: (version) =>
    panelBridge.setCompat(versionMessage(version, chrome.runtime.getManifest().version, "extension") ?? null),
  onNotice: show,
  onOpen: () => {
    void enforcer.connected();
    // Whatever was captured while the Service was away goes now.
    void outbox
      .flush()
      .catch(() => undefined)
      .then(() => panelBridge.queueChanged());
    panelBridge.setOnline(true);
  },
  onClose: () => panelBridge.setOnline(false),
  onDiscovered: (port) => {
    if (servicePort === port) return;
    servicePort = port;
    void applyPanelOptions();
  },
  onEvent: (type, payload) => {
    if (type === BLOCKING_MESSAGES.rules) void enforcer.receive(payload);
    panelBridge.receiveEvent(type, payload);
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
  if (!isOwnPage(sender.url, BLOCKED_PAGE) || !isTopLevelLoad(sender)) return;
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
  if (!isOwnPage(sender.url, CHALLENGE_PAGE) || !isTopLevelLoad(sender)) return;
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
chrome.runtime.onInstalled.addListener(() => {
  connection.ensureConnected();
  // Menu items persist across worker restarts, so they are made once, here.
  // removeAll first, so an update that renames an item leaves no stale one.
  void chrome.contextMenus.removeAll().then(() => {
    for (const item of CAPTURE_MENU) {
      chrome.contextMenus.create({ id: item.id, title: item.title, contexts: [...item.contexts] });
    }
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const capture = captureFromClick(info, tab);
  if (capture) void outbox.capture(capture).catch((caught: unknown) => console.warn("Ascend: capture failed", caught));
});

// ---------------------------------------------------------------- side panel
// The toolbar icon opens the panel (`openPanelOnActionClick`). The panel is on
// for every tab except the Ascend app's own, where the app's Dungeon panel
// already shows the timer. Both are set on every wake: they are cheap, and a
// browser restart keeps the per-tab options only as long as the tab lives.

// DIRECT OPEN (issue #8) WOULD GO HERE. It is deliberately absent: whether a
// click in a web page may open the side panel is unproven, and until a human
// has tried it in Chrome and Edge the app only tells the user to click the
// toolbar icon. If #8 says yes, the worker handles the app's message here and
// calls `chrome.sidePanel.open({ tabId })` synchronously, before any `await`,
// because a user gesture does not survive one. See spike/sidepanel/README.md.

/** Puts the panel's default and each tab's on/off right: off on the app tab, on elsewhere. */
async function applyPanelOptions(): Promise<void> {
  try {
    await chrome.sidePanel.setOptions({ path: PANEL_PAGE, enabled: true });
    for (const tab of await chrome.tabs.query({})) {
      const options = panelOptionsFor(tab, servicePort);
      if (options) await chrome.sidePanel.setOptions(options);
    }
  } catch (caught) {
    console.warn("Ascend: side panel options failed", caught);
  }
}

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
void applyPanelOptions();
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.url === undefined) return;
  const options = panelOptionsFor(tab, servicePort);
  if (options) void chrome.sidePanel.setOptions(options).catch(() => undefined);
});

// Only the extension's own panel page may open this port.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT || port.sender?.id !== chrome.runtime.id) return;
  if (!port.sender.url?.startsWith(chrome.runtime.getURL(PANEL_PAGE))) return;
  const panel: PanelPort = { postMessage: (message) => port.postMessage(message) };
  panelBridge.attach(panel);
  port.onMessage.addListener((message) => panelBridge.receive(panel, message));
  port.onDisconnect.addListener(() => panelBridge.detach(panel));
});

// Creating an alarm that exists replaces it, so this is safe on every wake.
void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
// Every wake puts the browser's rules right from storage before anything else,
// so a run that ended while the worker slept is cleared at once.
void enforcer.reconcile();
checkIncognito();
connection.ensureConnected();
