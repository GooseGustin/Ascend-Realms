// Content script for the side panel spike (issue #8). Throwaway code.

// Hand the extension ID to the page so route A needs no copy-paste. Load-unpacked IDs depend on
// the folder path, so the page cannot hard-code one.
document.documentElement.dataset.ascendSpikeExtId = chrome.runtime.id;
window.postMessage({ source: "ascend-spike-cs", type: "ready", extId: chrome.runtime.id }, location.origin);

function report(route, response) {
  const err = chrome.runtime.lastError;
  window.postMessage(
    { source: "ascend-spike-cs", type: "result", route, response: err ? { ok: false, error: err.message } : response },
    location.origin,
  );
}

// Route B: a button the content script itself owns, in a closed shadow root so the page cannot
// script it. The click lands in the content script's world.
const host = document.createElement("div");
host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647";
const shadow = host.attachShadow({ mode: "closed" });
const button = document.createElement("button");
button.textContent = "B: content-script button";
button.style.cssText = "font:14px system-ui;padding:10px 14px;border:2px solid #7c3aed;border-radius:8px;background:#f5f3ff;cursor:pointer";
button.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "open", target: "tab" }, (r) => report("B", r));
});
shadow.append(button);
document.documentElement.append(host);

// Route C: the page posts a window message on click, and this script relays it. This is the
// route the real app would use if externally_connectable were not available.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== "ascend-spike-page" || data.type !== "relay") return;
  const activation = navigator.userActivation ? navigator.userActivation.isActive : "n/a";
  chrome.runtime.sendMessage({ type: "open", target: data.target }, (r) =>
    report("C", { ...(r || {}), csSawActivation: activation }),
  );
});
