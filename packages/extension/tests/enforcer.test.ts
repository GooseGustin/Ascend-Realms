import { describe, expect, test } from "bun:test";
import type { BlockingRules, SoftPass } from "@ascend/shared";
import { createEnforcer, emptyStore, type EnforcerStore } from "../src/enforcer";
import type { DnrRule } from "../src/rules";

// The enforcer against a fake browser: storage and dynamic rules that outlive
// any one enforcer (as Chrome's do across a suspended worker), a hand-moved
// clock, and a Service that is either reachable or not. What is asserted is
// what the browser ends up holding and what the Service is told.

const NOW = 1_000_000;
const ENDS = NOW + 30 * 60_000;

function rulesFor(
  runId: string,
  hard: string[],
  endsAt = ENDS,
  soft: string[] = [],
  passes: SoftPass[] = [],
): BlockingRules {
  return {
    alwaysBlocked: { sites: [], categories: [] },
    dungeon: {
      runId,
      endsAt,
      rules: { alwaysBlocked: [], allowlist: [], hard, soft },
      realm: "Coding",
      preset: "Deep",
      needsPhrase: true,
      passes,
    },
  };
}

function fakeBrowser() {
  let store: EnforcerStore = emptyStore();
  let dynamic: DnrRule[] = [];
  let now = NOW;
  let online = false;
  let refuseRules: string | undefined;
  /** The static rulesets switched on; Chrome keeps these across worker wakes too. */
  let enabledRulesets: string[] = [];
  let refuseRulesets: string | undefined;
  const rulesetFaults = new Map<string, string>();
  let rulesetUpdates = 0;
  let serviceRules: BlockingRules = { alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined };
  const requests: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const expiries: Array<number | undefined> = [];
  const errors: string[] = [];
  /** The fault the connection would be carrying in its heartbeats, if any. */
  const faultsRaised: string[] = [];
  const closed: string[][] = [];
  let updates = 0;
  /** Which runs the Service still counts attempts for. */
  const liveRuns = new Set<string>();

  /** A fresh enforcer over the same browser: what a worker wake looks like. */
  const wake = () =>
    createEnforcer({
      load: async () => structuredClone(store),
      save: async (next) => {
        store = structuredClone(next);
      },
      getRules: async () => structuredClone(dynamic),
      updateRules: async (removeIds, add) => {
        if (refuseRules) throw new Error(refuseRules);
        updates += 1;
        dynamic = dynamic.filter((rule) => !removeIds.includes(rule.id)).concat(structuredClone(add));
      },
      scheduleExpiry: (at) => expiries.push(at),
      request: async (type, payload) => {
        if (!online) throw new Error("not_connected");
        requests.push({ type, payload });
        if (type === "blocking.rules") return serviceRules;
        if (type === "blocking.attempts") return { counted: liveRuns.has(String(payload.runId)) };
        return { ok: true };
      },
      now: () => now,
      onError: (message) => errors.push(message),
      // The connection holds at most one dynamic-rules fault, as these do.
      reportFault: (detail) => faultsRaised.splice(0, faultsRaised.length, detail),
      clearFault: () => {
        faultsRaised.length = 0;
      },
      passesClosed: (hosts) => closed.push(hosts),
      getEnabledRulesets: async () => [...enabledRulesets],
      updateEnabledRulesets: async (enable, disable) => {
        if (refuseRulesets) throw new Error(refuseRulesets);
        rulesetUpdates += 1;
        enabledRulesets = enabledRulesets.filter((id) => !disable.includes(id)).concat(enable);
      },
      reportRulesetFault: (id, detail) => rulesetFaults.set(id, detail),
      clearRulesetFault: (id) => rulesetFaults.delete(id),
    });

  return {
    wake,
    store: () => store,
    dynamic: () => dynamic,
    requests,
    expiries,
    errors,
    faultsRaised,
    faults: () => [...faultsRaised],
    closed,
    updates: () => updates,
    setNow: (value: number) => {
      now = value;
    },
    setOnline: (value: boolean) => {
      online = value;
    },
    setServiceRules: (value: BlockingRules) => {
      serviceRules = value;
    },
    refuse: (message: string | undefined) => {
      refuseRules = message;
    },
    enabledRulesets: () => [...enabledRulesets].sort(),
    setEnabledRulesets: (ids: string[]) => {
      enabledRulesets = [...ids];
    },
    refuseRulesets: (message: string | undefined) => {
      refuseRulesets = message;
    },
    rulesetFaults: () => Object.fromEntries(rulesetFaults),
    rulesetUpdates: () => rulesetUpdates,
    liveRuns,
  };
}

const blockedHosts = (rules: DnrRule[]): string[] =>
  [...new Set(rules.filter((rule) => rule.action.type !== "allow").flatMap((rule) => rule.condition.requestDomains))].sort();

describe("the enforcer", () => {
  test("applies the rules a blocking.rules event carries, and arms the end-time wake", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    expect(blockedHosts(browser.dynamic())).toEqual(["facebook.com"]);
    expect(browser.expiries.at(-1)).toBe(ENDS);
  });

  test("takes the rules down when the Service says no Dungeon runs", async () => {
    const browser = fakeBrowser();
    const enforcer = browser.wake();
    await enforcer.receive(rulesFor("run-1", ["facebook.com"]));
    await enforcer.receive({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined });
    expect(browser.dynamic()).toEqual([]);
    expect(browser.expiries.at(-1)).toBeUndefined();
  });

  test("ignores a malformed message rather than dropping the rules in force", async () => {
    const browser = fakeBrowser();
    const enforcer = browser.wake();
    await enforcer.receive(rulesFor("run-1", ["facebook.com"]));
    await enforcer.receive({ dungeon: { runId: 7 } });
    expect(blockedHosts(browser.dynamic())).toEqual(["facebook.com"]);
    expect(browser.errors.some((message) => message.includes("malformed"))).toBe(true);
  });

  test("asks for the rules on every connection, so a browser that missed the start catches up", async () => {
    const browser = fakeBrowser();
    browser.setOnline(true);
    browser.setServiceRules(rulesFor("run-1", ["youtube.com"]));
    await browser.wake().connected();
    expect(blockedHosts(browser.dynamic())).toEqual(["youtube.com"]);
  });

  test("clears rules on reconnect when the run ended while this browser was away", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["youtube.com"]));
    browser.setOnline(true);
    browser.setServiceRules({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined });
    await browser.wake().connected();
    expect(browser.dynamic()).toEqual([]);
  });

  test("keeps enforcing through worker suspension and a Service that went away, until the end time", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    // The Service stops; the worker sleeps and wakes on its alarm, offline.
    browser.setNow(ENDS - 60_000);
    await browser.wake().reconcile();
    expect(blockedHosts(browser.dynamic())).toEqual(["facebook.com"]);
    // The end-time alarm wakes it once more, still with no Service.
    browser.setNow(ENDS + 1_000);
    await browser.wake().reconcile();
    expect(browser.dynamic()).toEqual([]);
  });

  test("keeps the Always-Blocked List with no Service and no end time, through the run's end", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive({ ...rulesFor("run-1", ["facebook.com"]), alwaysBlocked: { sites: ["reddit.com"], categories: [] } });
    expect(blockedHosts(browser.dynamic())).toEqual(["facebook.com", "reddit.com"]);
    // The Service is gone; the run's end-time alarm wakes the worker.
    browser.setNow(ENDS + 1_000);
    await browser.wake().reconcile();
    expect(blockedHosts(browser.dynamic())).toEqual(["reddit.com"]);
    expect(browser.expiries.at(-1)).toBeUndefined();
    // A year on, after any number of wakes, it is still there.
    browser.setNow(ENDS + 365 * 24 * 60 * 60_000);
    await browser.wake().reconcile();
    expect(blockedHosts(browser.dynamic())).toEqual(["reddit.com"]);
  });

  test("a message with a malformed Always-Blocked List is ignored, never read as an empty one", async () => {
    const browser = fakeBrowser();
    const enforcer = browser.wake();
    await enforcer.receive({ alwaysBlocked: { sites: ["reddit.com"], categories: [] }, dungeon: undefined });
    await enforcer.receive({ alwaysBlocked: { sites: "everything" }, dungeon: undefined });
    expect(blockedHosts(browser.dynamic())).toEqual(["reddit.com"]);
  });

  test("does not rewrite rules that are already right", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    const before = browser.updates();
    await browser.wake().reconcile();
    await browser.wake().reconcile();
    expect(browser.updates()).toBe(before);
  });

  test("reports rules the browser refused as a fault, and clears it once they apply", async () => {
    const browser = fakeBrowser();
    browser.setOnline(true);
    browser.refuse("Rule count exceeded");
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    expect(browser.faults()).toEqual(["Rule count exceeded"]);
    expect(browser.errors.some((message) => message.includes("Rule count exceeded"))).toBe(true);
    // The fault goes out with the heartbeat, not as a one-off command.
    expect(browser.requests.map((request) => request.type)).not.toContain("blocking.failed");

    browser.refuse(undefined);
    await browser.wake().reconcile();
    expect(blockedHosts(browser.dynamic())).toEqual(["facebook.com"]);
    expect(browser.faults()).toEqual([]);
  });

  test("rules already right clear a fault left by an earlier wake", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    browser.faultsRaised.push("stale");
    await browser.wake().reconcile();
    expect(browser.faults()).toEqual([]);
  });
});

describe("blocked attempts", () => {
  test("are reported against the run they happened in", async () => {
    const browser = fakeBrowser();
    browser.setOnline(true);
    browser.liveRuns.add("run-1");
    const enforcer = browser.wake();
    await enforcer.receive(rulesFor("run-1", ["facebook.com"]));
    await enforcer.blocked();
    await enforcer.blocked();
    const reports = browser.requests.filter((request) => request.type === "blocking.attempts");
    expect(reports.map((request) => request.payload)).toEqual([
      { runId: "run-1", count: 1 },
      { runId: "run-1", count: 1 },
    ]);
    expect(browser.store().pending).toEqual({});
  });

  test("wait in storage while the Service is away, and are sent in one report on reconnect", async () => {
    const browser = fakeBrowser();
    browser.liveRuns.add("run-1");
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    await browser.wake().blocked();
    await browser.wake().blocked();
    await browser.wake().blocked();
    expect(browser.store().pending).toEqual({ "run-1": 3 });

    browser.setOnline(true);
    browser.setServiceRules(rulesFor("run-1", ["facebook.com"]));
    await browser.wake().connected();
    const reports = browser.requests.filter((request) => request.type === "blocking.attempts");
    expect(reports.map((request) => request.payload)).toEqual([{ runId: "run-1", count: 3 }]);
    expect(browser.store().pending).toEqual({});
  });

  test("are dropped once the Service says their run is over", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    await browser.wake().blocked();
    browser.setOnline(true);
    await browser.wake().flush();
    expect(browser.store().pending).toEqual({});
  });

  test("are not counted outside a run", async () => {
    const browser = fakeBrowser();
    await browser.wake().blocked();
    await browser.wake().receive(rulesFor("run-1", ["facebook.com"]));
    browser.setNow(ENDS);
    await browser.wake().blocked();
    expect(browser.store().pending).toEqual({});
  });
});

describe("Soft Block passes", () => {
  const PASS_ENDS = NOW + 10 * 60_000;
  const passed = () => rulesFor("run-1", [], ENDS, ["reddit.com"], [{ host: "reddit.com", until: PASS_ENDS }]);
  const challenged = (rules: DnrRule[]) =>
    rules.some((rule) => rule.action.type === "redirect" && rule.condition.requestDomains.includes("reddit.com"));
  const opened = (rules: DnrRule[]) =>
    rules.some((rule) => rule.action.type === "allow" && rule.condition.requestDomains.includes("reddit.com"));

  test("arm the wake for the pass closing, which comes before the run's end", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(passed());
    expect(opened(browser.dynamic())).toBe(true);
    expect(browser.expiries.at(-1)).toBe(PASS_ENDS);
  });

  test("close at their time with no Service, and reload the tabs on the site", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(passed());
    browser.setNow(PASS_ENDS + 1_000);
    await browser.wake().reconcile();
    expect(opened(browser.dynamic())).toBe(false);
    expect(challenged(browser.dynamic())).toBe(true);
    expect(browser.closed).toEqual([["reddit.com"]]);
    expect(browser.expiries.at(-1)).toBe(ENDS);
  });

  test("close when the Service takes them back, in every browser it pushes to", async () => {
    const chrome = fakeBrowser();
    const edge = fakeBrowser();
    for (const browser of [chrome, edge]) await browser.wake().receive(passed());
    for (const browser of [chrome, edge]) {
      await browser.wake().receive(rulesFor("run-1", [], ENDS, ["reddit.com"]));
      expect(challenged(browser.dynamic())).toBe(true);
      expect(browser.closed).toEqual([["reddit.com"]]);
    }
  });

  test("ending with the run reloads nothing: the site is simply open", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(passed());
    await browser.wake().receive({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined });
    expect(browser.dynamic()).toEqual([]);
    expect(browser.closed).toEqual([]);
  });
});

describe("Always-Blocked categories (issue #17)", () => {
  const withCategories = (categories: string[], sites: string[] = []): BlockingRules => ({
    alwaysBlocked: { sites, categories },
    dungeon: undefined,
  });

  test("switches a category's ruleset on when the Service enforces it, and adds no dynamic rules for it", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(withCategories(["adult"]));
    expect(browser.enabledRulesets()).toEqual(["adult"]);
    expect(browser.dynamic()).toEqual([]);
  });

  test("keeps it on through wakes, the end of a run and a Service that went away", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive({ ...rulesFor("run-1", ["facebook.com"]), alwaysBlocked: { sites: [], categories: ["adult"] } });
    browser.setNow(ENDS + 365 * 24 * 60 * 60_000);
    await browser.wake().reconcile();
    expect(browser.enabledRulesets()).toEqual(["adult"]);
  });

  test("switches it back on if the browser lost it, as after an extension update", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(withCategories(["adult"]));
    browser.setEnabledRulesets([]);
    await browser.wake().reconcile();
    expect(browser.enabledRulesets()).toEqual(["adult"]);
  });

  test("switches it off only once the Service stops enforcing it", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(withCategories(["adult"]));
    await browser.wake().receive(withCategories([], ["reddit.com"]));
    expect(browser.enabledRulesets()).toEqual([]);
  });

  test("a message with malformed categories is ignored, never read as none", async () => {
    const browser = fakeBrowser();
    const enforcer = browser.wake();
    await enforcer.receive(withCategories(["adult"]));
    await enforcer.receive({ alwaysBlocked: { sites: [], categories: "none" }, dungeon: undefined });
    expect(browser.enabledRulesets()).toEqual(["adult"]);
  });

  test("rules from before categories existed leave the rulesets off", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive({ alwaysBlocked: { sites: ["reddit.com"] }, dungeon: undefined });
    expect(browser.enabledRulesets()).toEqual([]);
    expect(blockedHosts(browser.dynamic())).toEqual(["reddit.com"]);
  });

  test("a category this build has no ruleset for is skipped, not an error", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(withCategories(["gambling", "adult"]));
    expect(browser.enabledRulesets()).toEqual(["adult"]);
  });

  test("does not touch the rulesets when they are already right", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(withCategories(["adult"]));
    const before = browser.rulesetUpdates();
    await browser.wake().reconcile();
    expect(browser.rulesetUpdates()).toBe(before);
  });

  test("reports a ruleset Chrome refuses as its fault, and clears it once it is on", async () => {
    const browser = fakeBrowser();
    browser.refuseRulesets("The number of enabled static rules exceeds the limit");
    await browser.wake().receive(withCategories(["adult"], ["reddit.com"]));
    expect(browser.rulesetFaults()).toEqual({ adult: "The number of enabled static rules exceeds the limit" });
    // The sites are still enforced: a refused ruleset costs the category, not the list.
    expect(blockedHosts(browser.dynamic())).toEqual(["reddit.com"]);

    browser.refuseRulesets(undefined);
    await browser.wake().reconcile();
    expect(browser.enabledRulesets()).toEqual(["adult"]);
    expect(browser.rulesetFaults()).toEqual({});
  });
});
