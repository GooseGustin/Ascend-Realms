import {
  ALWAYS_BLOCKED_CATEGORIES,
  type AlwaysBlockedCategory,
  isAlwaysBlockedCategory,
  normaliseHost,
} from "@ascend/shared";
import { ALWAYS_BLOCKED_QUERY, BLOCKED_PAGE, type DnrRule, HOSTS_PER_RULE, RULE_PRIORITY } from "./rules.js";

/**
 * The categories of the Always-Blocked List (issue #17, ADR-0033): each one a
 * static `declarativeNetRequest` ruleset bundled in the extension, compiled
 * at build time from a vendored list and switched on while the category is
 * on the list the Service enforces.
 *
 * A category is static, not dynamic, for two reasons. Its tens of thousands
 * of hostnames would crowd the 30,000 dynamic rules a Dungeon needs, and a
 * static ruleset needs no network and no Service to keep blocking, which is
 * what "fail closed" asks of a list with no end time.
 *
 * Everything here is a pure function, so the conversion and the decision to
 * enable or disable a ruleset are tested without a browser. `build.ts` runs
 * the conversion; `enforcer.ts` runs the decision.
 */

/**
 * The static ruleset each category is enforced by, keyed by the name
 * `Core/Blocklist.md` uses. `manifest.json` declares every one with
 * `"enabled": false` at `rulesets/<id>.json`.
 */
export const CATEGORY_RULESETS: Readonly<Record<AlwaysBlockedCategory, string>> = { adult: "adult" };

/** The query the blocked page reads to say which category closed the load. */
export function categoryQuery(category: string): string {
  return `${ALWAYS_BLOCKED_QUERY}&category=${encodeURIComponent(category)}`;
}

/**
 * The hostnames a hosts file blocks: every `0.0.0.0 <host>` or
 * `127.0.0.1 <host>` line, lowercased and deduplicated. Comments, blank lines
 * and the loopback names a hosts file always carries are dropped, and so is
 * anything DNR would refuse as a domain: one malformed entry would make
 * Chrome reject the whole ruleset, which would block nothing.
 */
export function parseHostsFile(text: string): string[] {
  const hosts = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [address, name] = line.split(/\s+/);
    if ((address !== "0.0.0.0" && address !== "127.0.0.1") || name === undefined) continue;
    const host = normaliseHost(name);
    if (!host || host === "localhost" || host === "0.0.0.0" || !host.includes(".")) continue;
    hosts.add(host);
  }
  return [...hosts].sort();
}

/**
 * The hostnames an exclusion file names: the first word of each line, with
 * `#` comments and blank lines ignored. Each line should give its reason in
 * a comment; see `rulesets/adult/exclude.txt`.
 */
export function parseExclusions(text: string): string[] {
  const hosts = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const word = raw.replace(/#.*$/, "").trim().split(/\s+/)[0];
    const host = word ? normaliseHost(word) : undefined;
    if (host) hosts.add(host);
  }
  return [...hosts].sort();
}

/**
 * The hostnames a category's ruleset lists, after the reviewed exclusions.
 *
 * DNR's `requestDomains` matches a hostname and every subdomain of it, while
 * a hosts file means only the exact name. Two things follow. An excluded
 * hostname is dropped exactly, so a listed subdomain of it stays blocked.
 * And a hostname whose parent is listed adds nothing, so it is dropped to
 * keep the ruleset small. Exclusion runs first, so dropping `fc2.com` does
 * not drop the `*.fc2.com` entries it would otherwise have covered.
 */
export function categoryHosts(listed: readonly string[], excluded: readonly string[] = []): string[] {
  const skip = new Set(excluded);
  const kept = new Set(listed.filter((host) => !skip.has(host)));
  const covered = (host: string): boolean => {
    for (let dot = host.indexOf("."); dot !== -1; dot = host.indexOf(".", dot + 1)) {
      if (kept.has(host.slice(dot + 1))) return true;
    }
    return false;
  };
  return [...kept].filter((host) => !covered(host)).sort();
}

/**
 * Compiles a category's hostnames into the rules of its static ruleset.
 *
 * Every rule sits at the Always-Blocked priority, so no allowlist reopens a
 * site in the category (ADR-0032). A page load is redirected to the blocked
 * page, which says the category closed it and counts the attempt; a frame
 * is blocked outright, as the dynamic rules do. Hostnames are packed
 * `HOSTS_PER_RULE` to a rule, because Chrome's limits count rules: the adult
 * list's 76,000-odd hostnames make about 150 rules, far inside the 30,000
 * static rules every extension is guaranteed (ADR-0033). The redirect cannot
 * name the host, since one rule covers a thousand of them.
 */
export function compileCategoryRuleset(category: string, hosts: readonly string[]): DnrRule[] {
  const groups: string[][] = [];
  for (let index = 0; index < hosts.length; index += HOSTS_PER_RULE) {
    groups.push(hosts.slice(index, index + HOSTS_PER_RULE));
  }
  const rules: DnrRule[] = [];
  const extensionPath = `${BLOCKED_PAGE}?${categoryQuery(category).slice(1)}`;
  for (const requestDomains of groups) {
    rules.push({
      id: rules.length + 1,
      priority: RULE_PRIORITY.alwaysBlocked,
      action: { type: "redirect", redirect: { extensionPath } },
      condition: { requestDomains, resourceTypes: ["main_frame"] },
    });
  }
  for (const requestDomains of groups) {
    rules.push({
      id: rules.length + 1,
      priority: RULE_PRIORITY.alwaysBlocked,
      action: { type: "block" },
      condition: { requestDomains, resourceTypes: ["sub_frame"] },
    });
  }
  return rules;
}

/** Every category ruleset this build of the extension bundles. */
export function bundledRulesets(): string[] {
  return ALWAYS_BLOCKED_CATEGORIES.map((category) => CATEGORY_RULESETS[category]);
}

/** The rulesets the enforced categories need on. A category this build has no ruleset for is skipped. */
export function wantedRulesets(categories: readonly string[]): string[] {
  const wanted = new Set<string>();
  for (const category of categories) {
    if (isAlwaysBlockedCategory(category)) wanted.add(CATEGORY_RULESETS[category]);
  }
  return [...wanted].sort();
}

/** What to ask Chrome for: the rulesets to switch on, and those to switch off. */
export interface RulesetChanges {
  enable: string[];
  disable: string[];
}

/**
 * The change that takes the enabled category rulesets from `enabled` to
 * `wanted`. Only bundled category rulesets are ever disabled, so a ruleset
 * that is not a category's is never touched. Empty lists mean the browser is
 * already right.
 */
export function rulesetChanges(wanted: readonly string[], enabled: readonly string[]): RulesetChanges {
  const on = new Set(enabled);
  const want = new Set(wanted);
  return {
    enable: [...want].filter((id) => !on.has(id)).sort(),
    disable: bundledRulesets()
      .filter((id) => on.has(id) && !want.has(id))
      .sort(),
  };
}
