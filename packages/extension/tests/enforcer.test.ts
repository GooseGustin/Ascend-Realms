import { describe, expect, test } from "bun:test";
import type { BlockingRules } from "@ascend/shared";
import { createEnforcer, emptyStore, type EnforcerStore } from "../src/enforcer";
import type { DnrRule } from "../src/rules";

// The enforcer against a fake browser: storage and dynamic rules that outlive
// any one enforcer (as Chrome's do across a suspended worker), a hand-moved
// clock, and a Service that is either reachable or not. What is asserted is
// what the browser ends up holding and what the Service is told.

const NOW = 1_000_000;
const ENDS = NOW + 30 * 60_000;

function rulesFor(runId: string, hard: string[], endsAt = ENDS): BlockingRules {
  return { dungeon: { runId, endsAt, rules: { alwaysBlocked: [], allowlist: [], hard, soft: [] } } };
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
