import { blockedHost, blockedWords, isFreshAttempt } from "./page.js";
import { BLOCKED_MESSAGE } from "./rules.js";

/**
 * The page a Hard Block, or a site on the Always-Blocked List (issue #15),
 * sends a page load to (issue #12). It names the site, says why it is
 * closed, and reports the load to the service worker, which counts it into
 * the run's `Blocked attempts` when a run is in force.
 *
 * Only a fresh navigation counts. Reloading this page, or coming back to it
 * through history, is not another attempt to reach the site.
 */

if (typeof document !== "undefined" && typeof chrome !== "undefined") {
  const host = blockedHost(location.search);
  const target = document.getElementById("host");
  // textContent, never innerHTML: the query string is whatever the URL says.
  if (target) target.textContent = host ?? "This site";
  const words = blockedWords(location.search);
  document.title = words.title;
  for (const id of ["what", "why", "counted"] as const) {
    const element = document.getElementById(id);
    if (element) element.textContent = words[id];
  }
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (isFreshAttempt(entry?.type)) {
    void chrome.runtime.sendMessage({ type: BLOCKED_MESSAGE }).catch(() => undefined);
  }
}
