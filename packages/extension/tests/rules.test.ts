import { describe, expect, test } from "bun:test";
import {
  type BlockingRules,
  type EffectiveRules,
  type Preset,
  resolveEffectiveRules,
  type SoftPass,
} from "@ascend/shared";
import {
  closedPasses,
  compileRules,
  type DnrRule,
  HOSTS_PER_RULE,
  MAX_REDIRECT_HOSTS,
  nextChange,
  passedHosts,
  RULE_PRIORITY,
  sameRules,
} from "../src/rules";

// The rule compiler through its one seam: the rules the Service sent and a
// time in, Chrome's dynamic rules out. What is asserted is what a page load
// would meet — whether a host is blocked, redirected or allowed, and which
// rule wins — never how the list was built.

const NOW = 1_000_000;
const ENDS = NOW + 50 * 60_000;

function blocking(
  rules: Partial<EffectiveRules>,
  endsAt = ENDS,
  passes: SoftPass[] = [],
  always: string[] = [],
): BlockingRules {
  return {
    alwaysBlocked: { sites: always, categories: [] },
    dungeon: {
      runId: "run-1",
      endsAt,
      rules: { alwaysBlocked: [], allowlist: [], hard: [], soft: [], ...rules },
      realm: "Coding",
      preset: "Deep",
      needsPhrase: true,
      passes,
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
    expect(outcome(rules, "example.com")).toBe("/blocked.html?host=example.com&list=always");
    expect(outcome(rules, "docs.example.com")).toBe("/blocked.html?host=example.com&list=always");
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


  test("applies no per-run blocking for a Dungeon with no Preset", () => {
    const rules = compileRules(blocking(resolveEffectiveRules(["github.com"], undefined)), NOW);
    expect(rules).toEqual([]);
  });

  test("is empty with no Dungeon, and with nothing to block", () => {
    expect(compileRules(undefined, NOW)).toEqual([]);
    expect(compileRules({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined }, NOW)).toEqual([]);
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

describe("Soft Blocks and their passes", () => {
  const PASS_ENDS = NOW + 10 * 60_000;

  test("send each Soft Block page load to the challenge page, naming the site", () => {
    const rules = compileRules(blocking({ soft: ["reddit.com", "x.com"] }), NOW);
    expect(outcome(rules, "www.reddit.com")).toBe("/challenge.html?host=reddit.com");
    expect(outcome(rules, "x.com")).toBe("/challenge.html?host=x.com");
    expect(outcome(rules, "x.com", "sub_frame")).toBe("blocked");
    expect(outcome(rules, "github.com")).toBe("loads");
  });

  test("a pass opens the site, frames and subdomains too, until its time", () => {
    const passes = [{ host: "reddit.com", until: PASS_ENDS }];
    const open = compileRules(blocking({ soft: ["reddit.com", "x.com"] }, ENDS, passes), NOW);
    expect(outcome(open, "reddit.com")).toBe("loads");
    expect(outcome(open, "old.reddit.com")).toBe("loads");
    expect(outcome(open, "reddit.com", "sub_frame")).toBe("loads");
    // Only the site passed: the other Soft Block is still challenged.
    expect(outcome(open, "x.com")).toBe("/challenge.html?host=x.com");

    // The pass closes at its own time, with or without a word from the Service.
    expect(outcome(compileRules(blocking({ soft: ["reddit.com"] }, ENDS, passes), PASS_ENDS - 1), "reddit.com")).toBe(
      "loads",
    );
    const closed = compileRules(blocking({ soft: ["reddit.com"] }, ENDS, passes), PASS_ENDS);
    expect(outcome(closed, "reddit.com")).toBe("/challenge.html?host=reddit.com");
  });

  test("a pass never reopens a Hard Block beneath it, or an always-blocked site", () => {
    const passes = [{ host: "google.com", until: PASS_ENDS }];
    const rules = compileRules(
      blocking({ soft: ["google.com"], hard: ["mail.google.com"], alwaysBlocked: ["ads.google.com"] }, ENDS, passes),
      NOW,
    );
    expect(outcome(rules, "google.com")).toBe("loads");
    expect(outcome(rules, "mail.google.com")).toBe("/blocked.html?host=mail.google.com");
    expect(outcome(rules, "ads.google.com")).toBe("/blocked.html?host=ads.google.com&list=always");
  });

  test("a Hard Block outranks a Soft Block on its subdomain, so no phrase opens it", () => {
    const rules = compileRules(blocking({ hard: ["youtube.com"], soft: ["m.youtube.com"] }), NOW);
    expect(outcome(rules, "m.youtube.com")).toBe("/blocked.html?host=youtube.com");
  });

  test("allowed now still outranks a Soft Block, as it does a Hard one", () => {
    const rules = compileRules(blocking({ soft: ["google.com"], allowlist: ["docs.google.com"] }), NOW);
    expect(outcome(rules, "docs.google.com")).toBe("loads");
    expect(outcome(rules, "google.com")).toBe("/challenge.html?host=google.com");
  });

  test("a pass for a site the run does not challenge opens nothing", () => {
    const passes = [{ host: "facebook.com", until: PASS_ENDS }, { host: "github.com", until: PASS_ENDS }];
    const rules = compileRules(blocking({ hard: ["facebook.com"], soft: ["x.com"] }, ENDS, passes), NOW);
    expect(outcome(rules, "facebook.com")).toBe("/blocked.html?host=facebook.com");
    expect(passedHosts(rules)).toEqual([]);
  });

  test("every rule lets go at the run's end, passes included", () => {
    const passes = [{ host: "x.com", until: ENDS + 60_000 }];
    expect(compileRules(blocking({ soft: ["x.com"] }, ENDS, passes), ENDS)).toEqual([]);
  });

  test("nextChange is the first pass to close, or the run's end", () => {
    const passes = [
      { host: "x.com", until: NOW + 7 * 60_000 },
      { host: "reddit.com", until: NOW + 3 * 60_000 },
      { host: "old.com", until: NOW - 1 },
    ];
    expect(nextChange(blocking({ soft: ["x.com", "reddit.com"] }, ENDS, passes), NOW)).toBe(NOW + 3 * 60_000);
    expect(nextChange(blocking({ soft: ["x.com"] }, ENDS), NOW)).toBe(ENDS);
    expect(nextChange(blocking({ soft: ["x.com"] }, NOW + 60_000, [{ host: "x.com", until: ENDS }]), NOW)).toBe(
      NOW + 60_000,
    );
    expect(nextChange(blocking({}, NOW), NOW)).toBeUndefined();
    expect(nextChange(undefined, NOW)).toBeUndefined();
  });

  test("closedPasses names a pass taken back while its challenge stays, not one that ended with the run", () => {
    const passes = [{ host: "reddit.com", until: PASS_ENDS }];
    const open = compileRules(blocking({ soft: ["reddit.com", "x.com"] }, ENDS, passes), NOW);
    const shut = compileRules(blocking({ soft: ["reddit.com", "x.com"] }, ENDS, passes), PASS_ENDS);
    expect(passedHosts(open)).toEqual(["reddit.com"]);
    expect(closedPasses(open, shut)).toEqual(["reddit.com"]);
    expect(closedPasses(open, open)).toEqual([]);
    expect(closedPasses(open, [])).toEqual([]);
  });
});

describe("the Always-Blocked List", () => {
  const listOnly = (sites: string[]): BlockingRules => ({ alwaysBlocked: { sites, categories: [] }, dungeon: undefined });

  test("blocks its sites with no Dungeon running, naming the list on the blocked page", () => {
    const rules = compileRules(listOnly(["reddit.com"]), NOW);
    expect(outcome(rules, "reddit.com")).toBe("/blocked.html?host=reddit.com&list=always");
    expect(outcome(rules, "old.reddit.com")).toBe("/blocked.html?host=reddit.com&list=always");
    expect(outcome(rules, "reddit.com", "sub_frame")).toBe("blocked");
    expect(outcome(rules, "github.com")).toBe("loads");
    expect(rules.every((rule) => rule.priority === RULE_PRIORITY.alwaysBlocked)).toBe(true);
  });

  test("has no end time: it is still in force long after any run would have ended", () => {
    const far = NOW + 365 * 24 * 60 * 60_000;
    expect(outcome(compileRules(listOnly(["reddit.com"]), far), "reddit.com")).toBe(
      "/blocked.html?host=reddit.com&list=always",
    );
    expect(nextChange(listOnly(["reddit.com"]), NOW)).toBeUndefined();
    // A run that has ended lets its own rules go, and the list stays.
    const ended = compileRules(blocking({ hard: ["facebook.com"] }, ENDS, [], ["reddit.com"]), ENDS + 1);
    expect(outcome(ended, "facebook.com")).toBe("loads");
    expect(outcome(ended, "reddit.com")).toBe("/blocked.html?host=reddit.com&list=always");
  });

  test("comes ahead of any allowlist, even one naming a subdomain or the site itself", () => {
    const rules = compileRules(
      blocking({ allowlist: ["youtube.com", "music.youtube.com"], hard: ["x.com"] }, ENDS, [], ["youtube.com"]),
      NOW,
    );
    expect(outcome(rules, "youtube.com")).toBe("/blocked.html?host=youtube.com&list=always");
    expect(outcome(rules, "music.youtube.com")).toBe("/blocked.html?host=youtube.com&list=always");
  });

  test("outranks a Soft Block's challenge and an open pass on the same site", () => {
    const passes = [{ host: "reddit.com", until: NOW + 10 * 60_000 }];
    const rules = compileRules(blocking({ soft: ["reddit.com"] }, ENDS, passes, ["reddit.com"]), NOW);
    expect(outcome(rules, "reddit.com")).toBe("/blocked.html?host=reddit.com&list=always");
  });

  test("a site on both the list and the run is compiled once, at the list's priority", () => {
    const rules = compileRules(blocking({ alwaysBlocked: ["reddit.com"] }, ENDS, [], ["reddit.com"]), NOW);
    const main = rules.filter(
      (rule) => rule.condition.resourceTypes.includes("main_frame") && rule.condition.requestDomains.includes("reddit.com"),
    );
    expect(main).toHaveLength(1);
  });

  test("an empty list with no Dungeon compiles to nothing", () => {
    expect(compileRules(listOnly([]), NOW)).toEqual([]);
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
