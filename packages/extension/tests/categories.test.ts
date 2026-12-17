import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ALWAYS_BLOCKED_CATEGORIES } from "@ascend/shared";
import {
  CATEGORY_RULESETS,
  categoryHosts,
  compileCategoryRuleset,
  parseExclusions,
  parseHostsFile,
  rulesetChanges,
  wantedRulesets,
} from "../src/categories";
import { HOSTS_PER_RULE, RULE_PRIORITY } from "../src/rules";
import { buildCategory, compileCategory, readCategorySource, snapshotHash } from "../scripts/rulesets";

// The Always-Blocked categories (issue #17, ADR-0033): converting a vendored
// hosts file into a static DNR ruleset, and deciding which rulesets a browser
// should have switched on. Both are pure; the last block runs the real build
// step over the committed snapshot, with no network.

const ROOT = path.join(import.meta.dirname, "..");

describe("converting a hosts file", () => {
  test("keeps the blocked hostnames, lowercased and deduplicated, and drops the rest", () => {
    const text = [
      "# Title: a list",
      "127.0.0.1 localhost",
      "0.0.0.0 0.0.0.0",
      "0.0.0.0 Example-Adult.test",
      "0.0.0.0 example-adult.test # a trailing comment",
      "127.0.0.1 other.test",
      "0.0.0.0 bad_name.test",
      "0.0.0.0 nodot",
      "1.2.3.4 not-a-block.test",
      "",
    ].join("\r\n");
    expect(parseHostsFile(text)).toEqual(["example-adult.test", "other.test"]);
  });

  test("reads an exclusion file's first word per line, ignoring comments", () => {
    expect(parseExclusions("# header\n\nfc2.com # a reason\n  Platform.test\n")).toEqual(["fc2.com", "platform.test"]);
  });

  test("drops excluded hostnames exactly, keeping their listed subdomains", () => {
    expect(categoryHosts(["fc2.com", "adult.fc2.com", "other.test"], ["fc2.com"])).toEqual([
      "adult.fc2.com",
      "other.test",
    ]);
  });

  test("folds a subdomain into a listed parent, since DNR matches subdomains anyway", () => {
    expect(categoryHosts(["a.test", "www.a.test", "x.y.a.test", "b.test", "a.test.example"])).toEqual([
      "a.test",
      "a.test.example",
      "b.test",
    ]);
  });

  test("compiles to packed rules at the Always-Blocked priority: a redirect per page load, a block per frame", () => {
    const hosts = Array.from({ length: HOSTS_PER_RULE + 5 }, (_, index) => `site${index}.test`);
    const rules = compileCategoryRuleset("adult", hosts);
    expect(rules).toHaveLength(4);
    expect(rules.map((rule) => rule.id)).toEqual([1, 2, 3, 4]);
    expect(rules.every((rule) => rule.priority === RULE_PRIORITY.alwaysBlocked)).toBe(true);
    const [pages, pagesRest, frames, framesRest] = rules;
    expect(pages?.action).toEqual({
      type: "redirect",
      redirect: { extensionPath: "/blocked.html?list=always&category=adult" },
    });
    expect(pages?.condition.resourceTypes).toEqual(["main_frame"]);
    expect(pages?.condition.requestDomains).toHaveLength(HOSTS_PER_RULE);
    expect(pagesRest?.condition.requestDomains).toHaveLength(5);
    expect(frames?.action).toEqual({ type: "block" });
    expect(frames?.condition.resourceTypes).toEqual(["sub_frame"]);
    expect([...(frames?.condition.requestDomains ?? []), ...(framesRest?.condition.requestDomains ?? [])]).toEqual(hosts);
  });

  test("an empty list compiles to no rules", () => {
    expect(compileCategoryRuleset("adult", [])).toEqual([]);
  });

  test("hashes a snapshot the same whatever its line endings", () => {
    expect(snapshotHash("0.0.0.0 a.test\r\n")).toBe(snapshotHash("0.0.0.0 a.test\n"));
  });
});

describe("which rulesets are switched on", () => {
  test("every category has a ruleset", () => {
    expect(Object.keys(CATEGORY_RULESETS).sort()).toEqual([...ALWAYS_BLOCKED_CATEGORIES].sort());
  });

  test("an enforced category wants its ruleset; an unknown name wants nothing", () => {
    expect(wantedRulesets(["adult"])).toEqual(["adult"]);
    expect(wantedRulesets(["gambling", "toString", "constructor"])).toEqual([]);
    expect(wantedRulesets([])).toEqual([]);
  });

  test("switches on what is wanted and off what is not", () => {
    expect(rulesetChanges(["adult"], [])).toEqual({ enable: ["adult"], disable: [] });
    expect(rulesetChanges([], ["adult"])).toEqual({ enable: [], disable: ["adult"] });
    expect(rulesetChanges(["adult"], ["adult"])).toEqual({ enable: [], disable: [] });
  });

  test("never switches off a ruleset that is not a category's", () => {
    expect(rulesetChanges([], ["something-else"])).toEqual({ enable: [], disable: [] });
  });
});

describe("the bundled adult list", () => {
  test("the manifest declares each category's ruleset, switched off until the Service asks", async () => {
    const manifest = JSON.parse(await readFile(path.join(ROOT, "manifest.json"), "utf8")) as {
      declarative_net_request?: { rule_resources?: Array<{ id: string; enabled: boolean; path: string }> };
    };
    expect(manifest.declarative_net_request?.rule_resources).toEqual(
      ALWAYS_BLOCKED_CATEGORIES.map((category) => ({
        id: CATEGORY_RULESETS[category],
        enabled: false,
        path: `rulesets/${CATEGORY_RULESETS[category]}.json`,
      })),
    );
  });

  test("builds from the committed snapshot, which matches its source.json, far inside Chrome's static limits", async () => {
    const source = await readCategorySource(ROOT, "adult");
    expect(source.url).toContain(`/StevenBlack/hosts/${source.tag}/alternates/porn-only/hosts`);
    const compiled = await buildCategory(ROOT, "adult");
    expect(compiled.sha256).toBe(source.sha256);
    expect(compiled.hostnames).toBe(source.hostnames);
    expect(compiled.rulesetHostnames).toBe(source.rulesetHostnames);
    expect(compiled.rules).toHaveLength(source.rules);
    // GUARANTEED_MINIMUM_STATIC_RULES is 30,000 and no rule is a regex (ADR-0033).
    expect(compiled.rules.length).toBeLessThan(1_000);
    const domains = compiled.rules.flatMap((rule) => rule.condition.requestDomains);
    expect(domains).not.toContain("fc2.com");
    expect(domains.length).toBe(2 * compiled.rulesetHostnames);
  });

  test("the build refuses a snapshot edited by hand, so it never ships silently", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ascend-ruleset-"));
    try {
      const dir = path.join(root, "rulesets", "adult");
      await mkdir(dir, { recursive: true });
      const recorded = compileCategory("adult", "0.0.0.0 one.test\n", "");
      await writeFile(
        path.join(dir, "source.json"),
        JSON.stringify({ tag: "1.0.0", sha256: recorded.sha256, rules: recorded.rules.length }),
      );
      await writeFile(path.join(dir, "exclude.txt"), "");
      await writeFile(path.join(dir, "hosts"), "0.0.0.0 one.test\r\n");
      expect((await buildCategory(root, "adult")).rules).toHaveLength(2);
      await writeFile(path.join(dir, "hosts"), "0.0.0.0 one.test\n0.0.0.0 two.test\n");
      await expect(buildCategory(root, "adult")).rejects.toThrow("does not match source.json");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
