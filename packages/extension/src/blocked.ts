import { blockedHost, isFramed, isFreshAttempt } from "./page.js";
import { BLOCKED_MESSAGE } from "./rules.js";

/**
 * The page a Hard Block sends a page load to (issue #12). It names the site
 * and reports the load to the service worker, which counts it into the run's
 * `Blocked attempts`.
 *
 * Only a fresh navigation counts. Reloading this page, or coming back to it
 * through history, is not another attempt to reach the site.
 *
 * A framed copy does nothing (issue #50): a web page can embed this one, and
 * its load is not the user trying to reach a blocked site.
 */

if (typeof document !== "undefined" && typeof chrome !== "undefined" && !isFramed(window)) {
  const host = blockedHost(location.search);
  const target = document.getElementById("host");
  // textContent, never innerHTML: the query string is whatever the URL says.
  if (target) target.textContent = host ?? "This site";
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (isFreshAttempt(entry?.type)) {
    void chrome.runtime.sendMessage({ type: BLOCKED_MESSAGE }).catch(() => undefined);
  }
}
