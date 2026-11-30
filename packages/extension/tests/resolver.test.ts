import { describe, expect, test } from "bun:test";
import { normaliseHost, type Preset, presetBlocks, resolveEffectiveRules } from "@ascend/shared";
import { compileRules, type DnrRule } from "../src/rules";

// Subdomain overlaps between the tiers (issue #49), through the resolver and
// the compiler together: what a Preset and a Realm allowlist say in, what a
// page load meets out. The rule is that the most specific listed entry decides
// a host. Priority only settles two tiers naming the very same host, and the
// Always-Blocked List, which nothing reopens.

const NOW = 1_000_000;
const ENDS = NOW + 50 * 60_000;

function preset(lists: Partial<Pick<Preset, "allowlist" | "blocklist" | "hard" | "soft">>): Preset {
  return {
    name: "Deep",
    allowlist: [],
    blocklist: [],
    hard: [],
    soft: [],
    phrase: undefined,
    suggestedMinutes: undefined,
    ...lists,
  };
}

function compiled(realmAllowlist: string[], chosen: Preset, alwaysBlocked: string[] = [], passes: string[] = []) {
  const rules = resolveEffectiveRules(realmAllowlist, chosen, alwaysBlocked);
  return compileRules(
    {
      dungeon: {
        runId: "run-1",
        endsAt: ENDS,
        rules,
        realm: "Coding",
        preset: "Deep",
        needsPhrase: true,
        passes: passes.map((host) => ({ host, until: ENDS })),
      },
    },
    NOW,
  );
}

/**
 * What a main-frame load of `host` meets, deciding as DNR does: a rule matches
 * when one of its `requestDomains` is the host or a parent of it and none of
 * its `excludedRequestDomains` is; the highest priority wins, allow first.
 */
function outcome(rules: DnrRule[], host: string): string {
  const covers = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  const matches = rules.filter(
    (rule) =>
      rule.condition.resourceTypes.includes("main_frame") &&
      rule.condition.requestDomains.some(covers) &&
      !(rule.condition.excludedRequestDomains ?? []).some(covers),
  );
  if (matches.length === 0) return "loads";
  const top = Math.max(...matches.map((rule) => rule.priority));
  const winners = matches.filter((rule) => rule.priority === top);
  if (winners.some((rule) => rule.action.type === "allow")) return "loads";
  const redirect = winners.find((rule) => rule.action.type === "redirect");
  if (redirect && redirect.action.type === "redirect") return redirect.action.redirect.extensionPath;
  return "blocked";
}

describe("subdomain overlaps", () => {
  test("a broad allow never reopens a narrower Hard Block", () => {
    const rules = compiled(["google.com"], preset({ hard: ["news.google.com"] }));
    expect(outcome(rules, "google.com")).toBe("loads");
    expect(outcome(rules, "mail.google.com")).toBe("loads");
    expect(outcome(rules, "news.google.com")).toBe("/blocked.html?host=news.google.com");
    expect(outcome(rules, "eu.news.google.com")).toBe("/blocked.html?host=news.google.com");
  });

  test("a broad allow never reopens a narrower Soft Block, which keeps its challenge", () => {
    const rules = compiled([], preset({ allowlist: ["google.com"], soft: ["news.google.com"] }));
    expect(outcome(rules, "news.google.com")).toBe("/challenge.html?host=news.google.com");
    expect(outcome(rules, "docs.google.com")).toBe("loads");
  });

  test("a broad allow never reopens a narrower always-blocked site", () => {
    const rules = compiled(["example.com"], preset({ hard: ["x.org"] }), ["ads.example.com"]);
    expect(outcome(rules, "ads.example.com")).toBe("/blocked.html?host=ads.example.com");
    expect(outcome(rules, "example.com")).toBe("loads");
  });

  test("a narrower allow still opens a subdomain of a Hard or Soft Block", () => {
    const rules = compiled(["docs.google.com", "old.reddit.com"], preset({ hard: ["google.com"], soft: ["reddit.com"] }));
    expect(outcome(rules, "docs.google.com")).toBe("loads");
    expect(outcome(rules, "old.reddit.com")).toBe("loads");
    expect(outcome(rules, "google.com")).toBe("/blocked.html?host=google.com");
    expect(outcome(rules, "reddit.com")).toBe("/challenge.html?host=reddit.com");
  });

  test("Hard, allowed, Hard again: each level is decided by the entry nearest it", () => {
    const rules = compiled(["docs.google.com"], preset({ hard: ["google.com", "x.docs.google.com"] }));
    expect(outcome(rules, "google.com")).toBe("/blocked.html?host=google.com");
    expect(outcome(rules, "docs.google.com")).toBe("loads");
    expect(outcome(rules, "x.docs.google.com")).toBe("/blocked.html?host=x.docs.google.com");
  });

  test("a Soft Block nested under a Hard one becomes Hard, so it is never labelled Soft", () => {
    const resolved = resolveEffectiveRules([], preset({ hard: ["youtube.com"], soft: ["music.youtube.com"] }));
    expect(resolved.hard).toEqual(["music.youtube.com", "youtube.com"]);
    expect(resolved.soft).toEqual([]);
    const rules = compiled([], preset({ hard: ["youtube.com"], soft: ["music.youtube.com"] }));
    expect(outcome(rules, "music.youtube.com")).toBe("/blocked.html?host=music.youtube.com");
  });

  test("a Soft Block under an always-blocked site becomes Hard too", () => {
    const resolved = resolveEffectiveRules([], preset({ soft: ["m.example.com"] }), ["example.com"]);
    expect(resolved.soft).toEqual([]);
    expect(resolved.hard).toEqual(["m.example.com"]);
  });

  test("a Soft Block under an allowed site under a Hard Block stays Soft: its nearest entry is the allow", () => {
    const chosen = preset({ hard: ["google.com"], soft: ["x.docs.google.com"] });
    expect(resolveEffectiveRules(["docs.google.com"], chosen).soft).toEqual(["x.docs.google.com"]);
    const rules = compiled(["docs.google.com"], chosen);
    expect(outcome(rules, "x.docs.google.com")).toBe("/challenge.html?host=x.docs.google.com");
  });

  test("a Hard Block under a Soft one stays Hard, and a pass on the parent does not open it", () => {
    const rules = compiled([], preset({ soft: ["google.com"], hard: ["mail.google.com"] }), [], ["google.com"]);
    expect(outcome(rules, "google.com")).toBe("loads");
    expect(outcome(rules, "mail.google.com")).toBe("/blocked.html?host=mail.google.com");
  });

  test("an allowlisted site that is always blocked, or under one, is dropped from the allowlist", () => {
    const resolved = resolveEffectiveRules(["example.com", "docs.example.com", "github.com"], preset({}), ["example.com"]);
    expect(resolved.allowlist).toEqual(["github.com"]);
  });

  test("the same host in two tiers is settled by priority: allowed now wins over a block", () => {
    const resolved = resolveEffectiveRules(["reddit.com"], preset({ hard: ["reddit.com", "x.com"] }));
    expect(resolved.hard).toEqual(["x.com"]);
  });
});

describe("one host normalisation", () => {
  test("normaliseHost drops a leading www., so a pasted URL blocks the whole site", () => {
    expect(normaliseHost("https://www.reddit.com/r/all")).toBe("reddit.com");
    expect(normaliseHost("WWW.YouTube.com/")).toBe("youtube.com");
    expect(normaliseHost("www2.example.com")).toBe("www2.example.com");
    // A bare www.<tld> keeps its www: stripping it would leave a public suffix.
    expect(normaliseHost("www.com")).toBe("www.com");
  });

  test("the resolver reads hand-edited entries in the same form the compiler enforces", () => {
    const resolved = resolveEffectiveRules(
      ["https://www.GitHub.com/me"],
      preset({ blocklist: ["YouTube.com/", " www.reddit.com "], soft: ["www.reddit.com"], hard: ["not a site"] }),
    );
    expect(resolved.allowlist).toEqual(["github.com"]);
    expect(resolved.hard).toEqual(["youtube.com"]);
    expect(resolved.soft).toEqual(["reddit.com"]);
    expect(presetBlocks(preset({ hard: ["www.x.com"], soft: ["X.com"] }))).toEqual([{ host: "x.com", kind: "hard" }]);
  });

  test("a pasted www. host blocks the bare site and every subdomain", () => {
    const rules = compiled([], preset({ hard: ["https://www.reddit.com/r/all"] }));
    expect(outcome(rules, "reddit.com")).toBe("/blocked.html?host=reddit.com");
    expect(outcome(rules, "www.reddit.com")).toBe("/blocked.html?host=reddit.com");
    expect(outcome(rules, "old.reddit.com")).toBe("/blocked.html?host=reddit.com");
  });
});
