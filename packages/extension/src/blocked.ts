import { BLOCKED_MESSAGE } from "./rules.js";

/**
 * The page a Hard Block sends a page load to (issue #12). It names the site
 * and reports the load to the service worker, which counts it into the run's
 * `Blocked attempts`.
 *
 * Only a fresh navigation counts. Reloading this page, or coming back to it
 * through history, is not another attempt to reach the site.
 */

/** Whether this load of the page is a new attempt rather than a reload or a history step. */
export function isFreshAttempt(navigationType: string | undefined): boolean {
  return navigationType !== "reload" && navigationType !== "back_forward";
}

/** The blocked hostname from the page's query, or `undefined` when there is none. */
export function blockedHost(search: string): string | undefined {
  const host = new URLSearchParams(search).get("host");
  return host && host.length > 0 ? host : undefined;
}

if (typeof document !== "undefined" && typeof chrome !== "undefined") {
  const host = blockedHost(location.search);
  const target = document.getElementById("host");
  // textContent, never innerHTML: the query string is whatever the URL says.
  if (target) target.textContent = host ?? "This site";
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (isFreshAttempt(entry?.type)) {
    void chrome.runtime.sendMessage({ type: BLOCKED_MESSAGE }).catch(() => undefined);
  }
}
