// Service worker for the side panel spike (issue #8). Throwaway code.
//
// Every route ends in openPanel(). The rule under test is that chrome.sidePanel.open() must run
// while the browser still considers the call to be "in response to a user gesture", so open() is
// called synchronously inside the listener, before any await. Route "late" deliberately awaits
// first, as a control that shows what losing the gesture looks like.

// The fallback the spec names: clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
  console.error("setPanelBehavior failed", err);
});

/**
 * Opens the side panel for the sender's tab or window and reports the outcome.
 * `target` is "tab" (open({ tabId })) or "window" (open({ windowId })).
 */
function openPanel(sender, target, sendResponse) {
  const tab = sender.tab;
  if (!tab || tab.id === undefined) {
    sendResponse({ ok: false, error: "sender has no tab" });
    return;
  }
  const options = target === "window" ? { windowId: tab.windowId } : { tabId: tab.id };
  const startedAt = performance.now();
  chrome.sidePanel
    .open(options)
    .then(() => sendResponse({ ok: true, options, ms: Math.round(performance.now() - startedAt) }))
    .catch((err) => sendResponse({ ok: false, options, error: String(err && err.message ? err.message : err) }));
}

/** Handles one spike request, from the web page or from the content script. */
function handle(message, sender, sendResponse) {
  if (!message || typeof message !== "object") return false;
  switch (message.type) {
    case "open":
      openPanel(sender, message.target, sendResponse);
      return true;
    case "open-late":
      // Control: one await before open(). Expected to fail with the user-gesture error.
      chrome.tabs.query({ active: true, currentWindow: true }).then(() => {
        openPanel(sender, message.target, sendResponse);
      });
      return true;
    case "set-enabled-here":
      // Story 50: the panel is hidden on the Ascend tab. Tests how that interacts with open().
      chrome.sidePanel
        // A tab-specific entry does not inherit the manifest's default_path, so re-enabling
        // without a path leaves the tab with no panel ("No active side panel for tabId").
        .setOptions({ tabId: sender.tab.id, enabled: message.enabled === true, path: "panel.html" })
        .then(() => sendResponse({ ok: true, enabledOnThisTab: message.enabled === true }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    case "ping":
      sendResponse({ ok: true, version: navigator.userAgent });
      return false;
    default:
      return false;
  }
}

// Route A: the web page calls chrome.runtime.sendMessage(extensionId, …) via externally_connectable.
chrome.runtime.onMessageExternal.addListener(handle);
// Routes B and C: the content script relays a click.
chrome.runtime.onMessage.addListener(handle);
