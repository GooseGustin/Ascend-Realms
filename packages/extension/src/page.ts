/**
 * What the two pages a blocked load lands on share: the blocked page of a
 * Hard Block and the challenge page of a Soft Block. They live here rather
 * than in either page's script, because importing a page script runs it.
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
