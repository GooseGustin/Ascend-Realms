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

/** What the blocked page says: its tab title, what the site is, and why it is closed. */
export interface BlockedWords {
  title: string;
  what: string;
  why: string;
  counted: string;
}

/**
 * The blocked page's words, from its query. The rule compiler adds
 * `list=always` for a site on the Always-Blocked List, which no Dungeon
 * opens or closes, so the page must not tell the user that ending one would
 * help. A category's static ruleset (issue #17) adds `category=<name>`
 * instead of a host, since one of its rules covers a thousand hostnames.
 */
export function blockedWords(search: string): BlockedWords {
  const query = new URLSearchParams(search);
  if (query.get("list") === "always") {
    const category = query.get("category");
    return {
      title: "Always blocked",
      what: category
        ? `is in the ${category} category of your Always-Blocked List`
        : "is on your Always-Blocked List",
      why: "It stays closed at all times, in or out of a Dungeon, and no Preset or Realm allowlist reopens it.",
      counted: "If a Dungeon is running, this attempt is counted in its Session.",
    };
  }
  return {
    title: "Blocked during your Dungeon",
    what: "is a Hard Block",
    why: "It stays closed until your Dungeon ends. The only way to it is ending the Dungeon early, from Ascend.",
    counted: "This attempt is counted in your Session.",
  };
}
