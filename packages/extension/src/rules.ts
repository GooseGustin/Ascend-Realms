import { type BlockingRules, normaliseHost } from "@ascend/shared";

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
} as const;

/** Where a blocked page load is sent instead: a page saying why, which counts the attempt. */
export const BLOCKED_PAGE = "/blocked.html";

/** The runtime message the blocked page sends the service worker when it loads. */
export const BLOCKED_MESSAGE = "ascend.blocked";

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
 * and still lets go when the run was due to end. Soft Blocks are not compiled
 * yet; their challenge page arrives with issue #13, and until then a Soft
 * Block site loads.
 */
export function compileRules(blocking: BlockingRules | undefined, now: number): DnrRule[] {
  const dungeon = blocking?.dungeon;
  if (!dungeon || now >= dungeon.endsAt) return [];

  const always = validHosts(dungeon.rules.alwaysBlocked);
  const alwaysSet = new Set(always);
  const hard = validHosts(dungeon.rules.hard).filter((host) => !alwaysSet.has(host));
  if (always.length === 0 && hard.length === 0) return [];
  const allowed = validHosts(dungeon.rules.allowlist).filter((host) => !alwaysSet.has(host));

  const rules: DnrRule[] = [];
  const add = (rule: Omit<DnrRule, "id">): void => {
    rules.push({ id: rules.length + 1, ...rule });
  };
  const block = (hosts: string[], priority: number): void => {
    // Each page load gets a redirect to the blocked page, which names the site
    // and is how the attempt is counted. Frames are blocked outright: a
    // blocked embed is not a visit the user tried to make.
    const named = hosts.slice(0, MAX_REDIRECT_HOSTS);
    for (const host of named) {
      add({
        priority,
        action: {
          type: "redirect",
          redirect: { extensionPath: `${BLOCKED_PAGE}?host=${encodeURIComponent(host)}` },
        },
        condition: { requestDomains: [host], resourceTypes: ["main_frame"] },
      });
    }
    for (const group of chunks(hosts.slice(MAX_REDIRECT_HOSTS))) {
      add({ priority, action: { type: "block" }, condition: { requestDomains: group, resourceTypes: ["main_frame"] } });
    }
    for (const group of chunks(hosts)) {
      add({ priority, action: { type: "block" }, condition: { requestDomains: group, resourceTypes: ["sub_frame"] } });
    }
  };

  block(always, RULE_PRIORITY.alwaysBlocked);
  if (hard.length > 0) {
    for (const group of chunks(allowed)) {
      add({
        priority: RULE_PRIORITY.allowedNow,
        action: { type: "allow" },
        condition: { requestDomains: group, resourceTypes: ["main_frame", "sub_frame"] },
      });
    }
    block(hard, RULE_PRIORITY.hard);
  }
  return rules;
}

/** Whether two rule sets are the same, ignoring order, so an unchanged set is not reapplied. */
export function sameRules(a: readonly DnrRule[], b: readonly DnrRule[]): boolean {
  if (a.length !== b.length) return false;
  const key = (rules: readonly DnrRule[]): string =>
    JSON.stringify([...rules].sort((x, y) => x.id - y.id));
  return key(a) === key(b);
}
