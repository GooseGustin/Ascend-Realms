/**
 * What the two pages a blocked load lands on share: the blocked page of a
 * Hard Block and the challenge page of a Soft Block. They live here rather
 * than in either page's script, because importing a page script runs it.
 */

/**
 * Whether a message sender is a tab's own top-level document. Any web page can
 * frame an extension page that is web-accessible, and the frame would send the
 * same messages with the same sender URL; only `frameId === 0` inside a tab
 * means the user's navigation really landed here.
 */
export function isTopLevelLoad(sender: { tab?: unknown; frameId?: number | undefined }): boolean {
  return sender.tab !== undefined && sender.frameId === 0;
}

/**
 * Whether a sender URL is the extension page at `path` (e.g. `/blocked.html`).
 * Matched by scheme and path rather than by `chrome.runtime.getURL`, because a
 * `use_dynamic_url` resource may load from a per-session extension id.
 */
export function isOwnPage(senderUrl: string | undefined, path: string): boolean {
  if (senderUrl === undefined) return false;
  try {
    const url = new URL(senderUrl);
    return url.protocol === "chrome-extension:" && url.pathname === path;
  } catch {
    return false;
  }
}

/**
 * Whether the page is inside a frame. The pages refuse to run then, so a site
 * cannot embed the challenge form under a decoy and have the user fill it in.
 */
export function isFramed(win: { top: unknown; self: unknown }): boolean {
  return win.top !== win.self;
}

/** Whether this load of the page is a new attempt rather than a reload or a history step. */
export function isFreshAttempt(navigationType: string | undefined): boolean {
  return navigationType !== "reload" && navigationType !== "back_forward";
}

/** The blocked hostname from the page's query, or `undefined` when there is none. */
export function blockedHost(search: string): string | undefined {
  const host = new URLSearchParams(search).get("host");
  return host && host.length > 0 ? host : undefined;
}
