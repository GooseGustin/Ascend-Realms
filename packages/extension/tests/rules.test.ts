import { describe, expect, test } from "bun:test";
import { type BlockingRules, type EffectiveRules, type Preset, resolveEffectiveRules } from "@ascend/shared";
import {
  compileRules,
  type DnrRule,
  HOSTS_PER_RULE,
  MAX_REDIRECT_HOSTS,
  RULE_PRIORITY,
  sameRules,
} from "../src/rules";

// The rule compiler through its one seam: the rules the Service sent and a
// time in, Chrome's dynamic rules out. What is asserted is what a page load
// would meet — whether a host is blocked, redirected or allowed, and which
// rule wins — never how the list was built.

const NOW = 1_000_000;
const ENDS = NOW + 50 * 60_000;

function blocking(rules: Partial<EffectiveRules>, endsAt = ENDS): BlockingRules {
  return {
    dungeon: {
      runId: "run-1",
      endsAt,
      rules: { alwaysBlocked: [], allowlist: [], hard: [], soft: [], ...rules },
    },
  };
}

/**
 * What a main-frame load of `host` meets, deciding as DNR does: every rule
 * whose `requestDomains` lists the host or a parent of it matches, and the
 * highest priority wins (allow beats block at equal priority).
 */
function outcome(rules: DnrRule[], host: string, type: "main_frame" | "sub_frame" = "main_frame") {
  const matches = rules.filter(
    (rule) =>
      rule.condition.resourceTypes.includes(type) &&
      rule.condition.requestDomains.some((domain) => host === domain || host.endsWith(`.${domain}`)),
  );
  if (matches.length === 0) return "loads";
  const top = Math.max(...matches.map((rule) => rule.priority));
  const winners = matches.filter((rule) => rule.priority === top);
  if (winners.some((rule) => rule.action.type === "allow")) return "loads";
  const redirect = winners.find((rule) => rule.action.type === "redirect");
  if (redirect && redirect.action.type === "redirect") return redirect.action.redirect.extensionPath;
  return "blocked";
}

describe("compileRules", () => {
  test("sends each Hard Block page load to the blocked page, naming the site", () => {
    const rules = compileRules(blocking({ hard: ["facebook.com", "youtube.com"] }), NOW);
    expect(outcome(rules, "facebook.com")).toBe("/blocked.html?host=facebook.com");
    expect(outcome(rules, "www.youtube.com")).toBe("/blocked.html?host=youtube.com");
    expect(outcome(rules, "github.com")).toBe("loads");
  });

  test("blocks a Hard Block in a frame outright", () => {
    const rules = compileRules(blocking({ hard: ["youtube.com"] }), NOW);
    expect(outcome(rules, "www.youtube.com", "sub_frame")).toBe("blocked");
  });

  test("lets an allowlisted subdomain through a blocked parent, since allowed now comes first", () => {
    const rules = compileRules(blocking({ hard: ["google.com"], allowlist: ["docs.google.com"] }), NOW);
    expect(outcome(rules, "docs.google.com")).toBe("loads");
    expect(outcome(rules, "mail.google.com")).toBe("/blocked.html?host=google.com");
  });

  test("never lets an allowlist reopen an always-blocked site, even through a subdomain", () => {
    const rules = compileRules(
      blocking({ alwaysBlocked: ["example.com"], allowlist: ["docs.example.com", "example.com"], hard: ["x.org"] }),
      NOW,
    );
    expect(outcome(rules, "example.com")).toBe("/blocked.html?host=example.com");
    expect(outcome(rules, "docs.example.com")).toBe("/blocked.html?host=example.com");
    const always = rules.filter((rule) => rule.condition.requestDomains.includes("example.com"));
    expect(always.every((rule) => rule.priority === RULE_PRIORITY.alwaysBlocked)).toBe(true);
  });

  test("compiles the resolver's output end to end: a Realm's tools stay open under the Preset", () => {
    const preset: Preset = {
      name: "Deep",
      allowlist: ["docs.rs"],
      blocklist: ["reddit.com", "youtube.com"],
      hard: ["reddit.com"],
      soft: ["x.com"],
      phrase: undefined,
      suggestedMinutes: 50,
    };
    const effective = resolveEffectiveRules(["old.reddit.com"], preset);
    const rules = compileRules(blocking(effective), NOW);
    expect(outcome(rules, "old.reddit.com")).toBe("loads");
    expect(outcome(rules, "www.reddit.com")).toBe("/blocked.html?host=reddit.com");
    expect(outcome(rules, "youtube.com")).toBe("/blocked.html?host=youtube.com");
    expect(outcome(rules, "docs.rs")).toBe("loads");
  });

  test("leaves Soft Blocks loading until their challenge page exists", () => {
    const rules = compileRules(blocking({ soft: ["x.com"] }), NOW);
    expect(rules).toEqual([]);
  });

  test("applies no per-run blocking for a Dungeon with no Preset", () => {
    const rules = compileRules(blocking(resolveEffectiveRules(["github.com"], undefined)), NOW);
    expect(rules).toEqual([]);
  });

  test("is empty with no Dungeon, and with nothing to block", () => {
    expect(compileRules(undefined, NOW)).toEqual([]);
    expect(compileRules({ dungeon: undefined }, NOW)).toEqual([]);
    expect(compileRules(blocking({ allowlist: ["github.com"] }), NOW)).toEqual([]);
  });

  test("lets the run's rules go at its end time, with or without a word from the Service", () => {
    const sent = blocking({ hard: ["facebook.com"] });
    expect(compileRules(sent, ENDS - 1)).not.toEqual([]);
    expect(compileRules(sent, ENDS)).toEqual([]);
    expect(compileRules(sent, ENDS + 60_000)).toEqual([]);
  });

  test("drops an entry DNR would reject rather than lose the whole update to it", () => {
    const rules = compileRules(blocking({ hard: ["facebook.com", "not a host", "https://YouTube.com/watch"] }), NOW);
    const domains = rules.flatMap((rule) => rule.condition.requestDomains);
    expect(domains).not.toContain("not a host");
    expect(outcome(rules, "youtube.com")).toBe("/blocked.html?host=youtube.com");
    expect(outcome(rules, "facebook.com")).toBe("/blocked.html?host=facebook.com");
  });

  test("gives every rule a unique id from 1", () => {
    const rules = compileRules(blocking({ hard: ["a.com", "b.com"], allowlist: ["c.com"] }), NOW);
    expect(rules.map((rule) => rule.id)).toEqual(rules.map((_, index) => index + 1));
  });

  test("packs hostnames past the redirect cap into block rules, so a long list stays within Chrome's limits", () => {
    const hosts = Array.from({ length: MAX_REDIRECT_HOSTS + 1_500 }, (_, index) => `site${index}.com`);
    const rules = compileRules(blocking({ hard: hosts }), NOW);
    const redirects = rules.filter((rule) => rule.action.type === "redirect");
    expect(redirects).toHaveLength(MAX_REDIRECT_HOSTS);
    for (const rule of rules) expect(rule.condition.requestDomains.length).toBeLessThanOrEqual(HOSTS_PER_RULE);
    // Every host is still blocked as a page, named or not.
    for (const host of hosts) expect(outcome(rules, host)).not.toBe("loads");
  });
});

describe("sameRules", () => {
  test("ignores order but not content", () => {
    const rules = compileRules(blocking({ hard: ["a.com", "b.com"] }), NOW);
    expect(sameRules(rules, [...rules].reverse())).toBe(true);
    expect(sameRules(rules, rules.slice(1))).toBe(false);
    expect(sameRules(rules, compileRules(blocking({ hard: ["a.com", "c.com"] }), NOW))).toBe(false);
  });
});
