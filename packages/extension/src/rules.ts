import { type BlockingRules, coversHost, normaliseHost } from "@ascend/shared";

/**
 * The rule compiler (issue #12, Stage 2 spec "Extension rule compiler"): a
 * pure function from the rules the Service sent, and the time, to the Chrome
 * `declarativeNetRequest` (DNR) dynamic rules that enforce them. The
 * background script applies what this returns and decides nothing itself, so
 * every blocking decision is testable without a browser.
 *
 * It does not resolve precedence between Presets and Realms — the Service did
 * that once, at start, with the one resolver in `@ascend/shared`. It only
 * translates, and it has to translate carefully in one place: DNR's
 * `requestDomains` matches a hostname *and every subdomain of it*. An
 * allowlisted `docs.google.com` under a blocked `google.com` would be blocked
 * if the compiler emitted block rules alone, so "allowed now" is emitted as
 * allow rules that outrank the run's blocks. The Always-Blocked List outranks
 * both, so no allowlist reopens it (ADR-0018 step 1, ADR-0032).
 *
 * Soft Blocks (issue #13) sit below Hard Blocks, and a Soft Block pass sits
 * between the two. The subdomain matching cuts both ways: a pass on
 * `google.com` would otherwise reopen a Hard-blocked `mail.google.com`, and a
 * Soft `m.youtube.com` under a Hard `youtube.com` would turn a site that never
 * loads into one a phrase opens. Hard winning both is the resolver's rule too:
 * an entry that is both is Hard.
 *
 * Priority alone cannot settle a parent and its subdomain in different tiers:
 * an allowed `google.com` at 200 would outrank a Hard `news.google.com` at 100
 * (issue #49). So every rule except the Always-Blocked List's excludes the
 * hosts beneath it that another tier lists, and the most specific entry
 * decides a host, as the resolver says. Priority then only breaks ties
 * between tiers naming the very same host.
 */

/** The DNR resource types blocking applies to: pages and the frames inside them. */
export type ResourceType = "main_frame" | "sub_frame";

/** One DNR rule, as much of the shape as Ascend emits. */
export interface DnrRule {
  id: number;
  priority: number;
  action:
    | { type: "block" }
    | { type: "allow" }
    | { type: "redirect"; redirect: { extensionPath: string } };
  condition: {
    requestDomains: string[];
    /** Subdomains of `requestDomains` the rule leaves to a more specific entry. */
    excludedRequestDomains?: string[];
    resourceTypes: ResourceType[];
  };
}

/**
 * Rule priorities. In DNR the highest priority among an extension's matching
 * rules wins, across its dynamic and static rules alike, so these are the
 * precedence order made concrete. The static category rulesets of the
 * Always-Blocked List (ADR-0033) must use `alwaysBlocked` too.
 */
export const RULE_PRIORITY = {
  alwaysBlocked: 300,
  allowedNow: 200,
  hard: 100,
  passed: 75,
  soft: 50,
} as const;

/** Where a blocked page load is sent instead: a page saying why, which counts the attempt. */
export const BLOCKED_PAGE = "/blocked.html";

/** Where a Soft Block page load is sent: the challenge that takes the Preset's phrase. */
export const CHALLENGE_PAGE = "/challenge.html";

/**
 * The runtime message the blocked page, or the challenge page, sends the
 * service worker when it loads. A Soft Block met is a blocked attempt as much
 * as a Hard one: the user tried to go there mid-run.
 */
export const BLOCKED_MESSAGE = "ascend.blocked";

/** The challenge page asks the worker what to show: `{ type, host }`, answered with a `Challenge`. */
export const CHALLENGE_MESSAGE = "ascend.challenge";

/** The challenge page hands the worker a typed phrase: `{ type, host, phrase }`, answered with a `PassOutcome`. */
export const PASS_MESSAGE = "ascend.pass";

/**
 * Hostnames packed into one rule's `requestDomains`. Chrome counts rules, not
 * hostnames, against its limits; 1,000 is the packing the category research
 * settled on (docs/stage2-adult-blocklist-research.md), safe, not documented.
 */
export const HOSTS_PER_RULE = 1_000;

/**
 * The most hostnames given a redirect rule of their own. Chrome caps
 * redirect rules ("unsafe" dynamic rules) at 5,000; past this many, the rest
 * are still blocked, just without the page that names them.
 */
export const MAX_REDIRECT_HOSTS = 2_000;

/**
 * Keeps only what DNR will accept as a domain. A single malformed entry makes
 * Chrome reject the whole rule update, which would leave the browser
 * enforcing nothing, so a hand-edited typo in `Core/Presets.md` costs that
 * one site rather than every site.
 */
function validHosts(hosts: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const host of hosts) {
    const valid = normaliseHost(host);
    if (valid !== undefined) seen.add(valid);
  }
  return [...seen].sort();
}

function chunks(hosts: string[]): string[][] {
  const out: string[][] = [];
  for (let index = 0; index < hosts.length; index += HOSTS_PER_RULE) {
    out.push(hosts.slice(index, index + HOSTS_PER_RULE));
  }
  return out;
}

/**
 * Compiles the rules in force at `now` into the complete set of dynamic rules
 * the extension should hold. The result replaces whatever the browser holds,
 * so it is always the whole set, never a change to apply.
 *
 * A Dungeon's rules stop at its end time even with no word from the Service:
 * that is how the extension keeps enforcing through a Service that went away,
 * and still lets go when the run was due to end. A Soft Block pass stops at
 * its own `until` the same way, so a pass the Service could not take back
 * still closes after its ten minutes.
 */
export function compileRules(blocking: BlockingRules | undefined, now: number): DnrRule[] {
  const dungeon = blocking?.dungeon;
  if (!dungeon || now >= dungeon.endsAt) return [];

  const always = validHosts(dungeon.rules.alwaysBlocked);
  const alwaysSet = new Set(always);
  const hard = validHosts(dungeon.rules.hard).filter((host) => !alwaysSet.has(host));
  const hardSet = new Set(hard);
  const soft = validHosts(dungeon.rules.soft).filter((host) => !alwaysSet.has(host) && !hardSet.has(host));
  if (always.length === 0 && hard.length === 0 && soft.length === 0) return [];
  const allowed = validHosts(dungeon.rules.allowlist).filter((host) => !alwaysSet.has(host));
  // Only a pass on a site this run challenges opens anything; a pass for any
  // other host would be an allow rule the Service never meant.
  const softSet = new Set(soft);
  const passed = validHosts(
    dungeon.passes.filter((pass) => pass.until > now).map((pass) => pass.host),
  ).filter((host) => softSet.has(host));

  // Every listed host, filed under each of its parents, so a rule can find
  // the hosts beneath it without scanning every list for every rule.
  const beneath = new Map<string, Set<string>>();
  for (const tier of [always, allowed, hard, soft, passed]) {
    for (const host of tier) {
      for (let dot = host.indexOf("."); dot !== -1; dot = host.indexOf(".", dot + 1)) {
        const parent = host.slice(dot + 1);
        const under = beneath.get(parent) ?? new Set<string>();
        under.add(host);
        beneath.set(parent, under);
      }
    }
  }
  // The hosts beneath `hosts` that another tier lists. Hosts of the rule's own
  // tier are never excluded: a packed rule would then stop covering them.
  const excluded = (hosts: string[], own: string[]): string[] => {
    const ownSet = new Set(own);
    const out = new Set<string>();
    for (const host of hosts) {
      for (const under of beneath.get(host) ?? []) {
        if (!ownSet.has(under)) out.add(under);
      }
    }
    return [...out].sort();
  };

  const rules: DnrRule[] = [];
  const add = (rule: Omit<DnrRule, "id">): void => {
    rules.push({ id: rules.length + 1, ...rule });
  };
  // `own` is the tier the hosts come from, whose hosts are never excluded.
  // The Always-Blocked List passes none: no more specific entry reopens it.
  const condition = (hosts: string[], own: string[] | undefined, resourceTypes: ResourceType[]) => {
    const exclude = own === undefined ? [] : excluded(hosts, own);
    return { requestDomains: hosts, ...(exclude.length > 0 ? { excludedRequestDomains: exclude } : {}), resourceTypes };
  };
  const block = (hosts: string[], priority: number, own: string[] | undefined, page = BLOCKED_PAGE): void => {
    // Each page load gets a redirect to the blocked page, which names the site
    // and is how the attempt is counted. Frames are blocked outright: a
    // blocked embed is not a visit the user tried to make.
    const named = hosts.slice(0, MAX_REDIRECT_HOSTS);
    for (const host of named) {
      add({
        priority,
        action: {
          type: "redirect",
          redirect: { extensionPath: `${page}?host=${encodeURIComponent(host)}` },
        },
        condition: condition([host], own, ["main_frame"]),
      });
    }
    for (const group of chunks(hosts.slice(MAX_REDIRECT_HOSTS))) {
      add({ priority, action: { type: "block" }, condition: condition(group, own, ["main_frame"]) });
    }
    for (const group of chunks(hosts)) {
      add({ priority, action: { type: "block" }, condition: condition(group, own, ["sub_frame"]) });
    }
  };

  block(always, RULE_PRIORITY.alwaysBlocked, undefined);
  if (hard.length > 0 || soft.length > 0) {
    for (const group of chunks(allowed)) {
      add({
        priority: RULE_PRIORITY.allowedNow,
        action: { type: "allow" },
        condition: condition(group, allowed, ["main_frame", "sub_frame"]),
      });
    }
    // A Hard Block never leaves a Soft one beneath it to the challenge: the
    // phrase must not open what sits under a site that never loads. The
    // resolver turns such a Soft Block Hard already; this holds for rules
    // that did not come through it.
    block(hard, RULE_PRIORITY.hard, [...hard, ...soft]);
    // One allow rule per pass, never packed: `passedHosts` reads the open
    // passes back out of what the browser holds, one host to a rule.
    for (const host of passed) {
      add({
        priority: RULE_PRIORITY.passed,
        action: { type: "allow" },
        condition: condition([host], passed, ["main_frame", "sub_frame"]),
      });
    }
    // Past the redirect cap a Soft Block is blocked without its challenge,
    // which makes it Hard. That is the closed side, and no Preset lists
    // thousands of sites it means to let through.
    block(soft, RULE_PRIORITY.soft, soft, CHALLENGE_PAGE);
  }
  return rules;
}

/**
 * When the rules `compileRules` returns next change on their own: the run's
 * end, or the first open pass running out, whichever is sooner. `undefined`
 * when nothing is due. The worker sets an alarm for it.
 */
export function nextChange(blocking: BlockingRules | undefined, now: number): number | undefined {
  const dungeon = blocking?.dungeon;
  if (!dungeon || dungeon.endsAt <= now) return undefined;
  let next = dungeon.endsAt;
  for (const pass of dungeon.passes) {
    if (pass.until > now && pass.until < next) next = pass.until;
  }
  return next;
}

/** The hosts a rule set holds open by a Soft Block pass. */
export function passedHosts(rules: readonly DnrRule[]): string[] {
  return rules
    .filter((rule) => rule.priority === RULE_PRIORITY.passed && rule.action.type === "allow")
    .flatMap((rule) => rule.condition.requestDomains);
}

/**
 * Whether a page at `url` loads under `rules`, deciding as DNR does for a
 * main-frame load: a rule matches when one of its `requestDomains` is the
 * page's host or a parent of it and none of its `excludedRequestDomains` is,
 * and the highest priority wins, allow first. Anything not on http or https
 * loads, since no rule here reaches it.
 */
export function pageLoads(rules: readonly DnrRule[], url: string | undefined): boolean {
  if (url === undefined) return true;
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
    host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return true;
  }
  const matches = rules.filter(
    (rule) =>
      rule.condition.resourceTypes.includes("main_frame") &&
      rule.condition.requestDomains.some((domain) => coversHost(domain, host)) &&
      !(rule.condition.excludedRequestDomains ?? []).some((domain) => coversHost(domain, host)),
  );
  if (matches.length === 0) return true;
  const top = Math.max(...matches.map((rule) => rule.priority));
  return matches.some((rule) => rule.priority === top && rule.action.type === "allow");
}

/**
 * Whether a tab at `url` was open under `before` and is shut under `after`.
 * DNR acts only on new page loads, so such a tab is reloaded to meet the
 * blocked page or the challenge (issue #49). Otherwise a tab open when a run
 * starts, on a site the rules newly block, or on a Soft Block whose pass
 * closed, would keep playing. A site that opens, as when a run ends, is left
 * alone.
 */
export function newlyShut(before: readonly DnrRule[], after: readonly DnrRule[], url: string | undefined): boolean {
  return pageLoads(before, url) && !pageLoads(after, url);
}

/** Whether two rule sets are the same, ignoring order, so an unchanged set is not reapplied. */
export function sameRules(a: readonly DnrRule[], b: readonly DnrRule[]): boolean {
  if (a.length !== b.length) return false;
  const key = (rules: readonly DnrRule[]): string =>
    JSON.stringify([...rules].sort((x, y) => x.id - y.id));
  return key(a) === key(b);
}
