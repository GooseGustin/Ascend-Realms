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
  let serviceRules: BlockingRules = { dungeon: undefined };
  const requests: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const expiries: Array<number | undefined> = [];
  const errors: string[] = [];
  /** The fault the connection would be carrying in its heartbeats, if any. */
  const faultsRaised: string[] = [];
  /** The URLs of the tabs open in this browser. */
  let tabs: string[] = [];
  /** The tabs reloaded, one list per rule change that reloaded any. */
  const reloaded: string[][] = [];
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
      reloadShut: (shut) => {
        const hit = tabs.filter((url) => shut(url));
        if (hit.length > 0) reloaded.push(hit);
      },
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
    reloaded,
    setTabs: (urls: string[]) => {
      tabs = urls;
    },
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
    await enforcer.receive({ dungeon: undefined });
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
    browser.setServiceRules({ dungeon: undefined });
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

describe("tabs already open", () => {
  test("a run starting reloads the tabs on the sites it blocks, so an open page cannot outlast the start", async () => {
    const browser = fakeBrowser();
    browser.setTabs(["https://www.youtube.com/watch?v=1", "https://github.com/", "https://m.facebook.com/"]);
    await browser.wake().receive(rulesFor("run-1", ["youtube.com", "facebook.com"]));
    expect(browser.reloaded).toEqual([["https://www.youtube.com/watch?v=1", "https://m.facebook.com/"]]);
  });

  test("a rule change mid-run reloads only the tabs it newly blocks", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["youtube.com"]));
    browser.setTabs(["https://youtube.com/", "https://x.com/home"]);
    await browser.wake().receive(rulesFor("run-1", ["youtube.com", "x.com"]));
    expect(browser.reloaded).toEqual([["https://x.com/home"]]);
  });

  test("rules already applied reload nothing on a worker wake", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(rulesFor("run-1", ["youtube.com"]));
    browser.setTabs(["https://youtube.com/"]);
    await browser.wake().reconcile();
    expect(browser.reloaded).toEqual([]);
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
    browser.setTabs(["https://www.reddit.com/r/all", "https://github.com/"]);
    browser.setNow(PASS_ENDS + 1_000);
    await browser.wake().reconcile();
    expect(opened(browser.dynamic())).toBe(false);
    expect(challenged(browser.dynamic())).toBe(true);
    expect(browser.reloaded).toEqual([["https://www.reddit.com/r/all"]]);
    expect(browser.expiries.at(-1)).toBe(ENDS);
  });

  test("close when the Service takes them back, in every browser it pushes to", async () => {
    const chrome = fakeBrowser();
    const edge = fakeBrowser();
    for (const browser of [chrome, edge]) {
      await browser.wake().receive(passed());
      browser.setTabs(["https://www.reddit.com/r/all"]);
    }
    for (const browser of [chrome, edge]) {
      await browser.wake().receive(rulesFor("run-1", [], ENDS, ["reddit.com"]));
      expect(challenged(browser.dynamic())).toBe(true);
      expect(browser.reloaded).toEqual([["https://www.reddit.com/r/all"]]);
    }
  });

  test("ending with the run reloads nothing: the site is simply open", async () => {
    const browser = fakeBrowser();
    await browser.wake().receive(passed());
    browser.setTabs(["https://www.reddit.com/r/all"]);
    await browser.wake().receive({ dungeon: undefined });
    expect(browser.dynamic()).toEqual([]);
    expect(browser.reloaded).toEqual([]);
  });
});
