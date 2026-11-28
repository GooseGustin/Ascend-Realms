/**
 * Which Chromium browser the extension runs in, for the app's "extension
 * connected: Chrome/Edge" line. It is display only: nothing in the Service
 * decides anything on it.
 */

/** The part of `navigator` this reads; tests pass a plain object. */
export interface NavigatorLike {
  userAgent: string;
  userAgentData?: { brands: ReadonlyArray<{ brand: string }> } | undefined;
}

/**
 * Names the browser from its client hints, falling back to the user agent.
 * Edge also lists "Chromium" among its brands, and its user agent also says
 * "Chrome", so Edge is checked first in both.
 */
export function detectBrowser(navigator: NavigatorLike): string {
  const brands = navigator.userAgentData?.brands.map((entry) => entry.brand) ?? [];
  if (brands.includes("Microsoft Edge")) return "Edge";
  if (brands.includes("Brave")) return "Brave";
  if (brands.includes("Opera")) return "Opera";
  if (brands.includes("Google Chrome")) return "Chrome";
  const agent = navigator.userAgent;
  if (/\bEdg\//.test(agent)) return "Edge";
  if (/\bOPR\//.test(agent)) return "Opera";
  if (/\bChrome\//.test(agent)) return brands.includes("Chromium") ? "Chromium" : "Chrome";
  return "Chromium";
}
