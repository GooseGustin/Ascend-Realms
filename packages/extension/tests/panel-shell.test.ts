import { describe, expect, test } from "bun:test";
import { createPanelBridge } from "../src/panel-bridge";
import { parseExtraRequest, type PanelMessage } from "../src/panel-model";
import {
  parseStartPresets,
  parseStartRealms,
  nextSheet,
  parseStartRequest,
  pickerLabel,
  presetsForRealm,
  shellRealm,
  startMinutes,
  type StartOptions,
} from "../src/panel-shell";

// Issue #128: the shell's header picker lists the current Realm's Presets only,
// and a start request carries only a Realm, a Preset and a length.

const presetReply = {
  presets: [
    { name: "Deep", suggestedMinutes: 50 },
    { name: "Light" },
    { name: "Read", suggestedMinutes: 30 },
  ],
};
const realmReply = {
  realms: [
    { path: "Coding", name: "Coding", config: { presets: ["Deep"], "default-preset": "Deep" } },
    { path: "Studying", name: "Studying", config: { presets: ["Read", "Gone"] } },
    { path: "Writing", name: "Writing", config: {} },
  ],
};

function options(): StartOptions {
  return { presets: parseStartPresets(presetReply) ?? [], realms: parseStartRealms(realmReply) ?? [] };
}

describe("the start picker's Presets", () => {
  test("a Realm lists only the Presets it names", () => {
    expect(presetsForRealm("Coding", options()).map((p) => p.name)).toEqual(["Deep"]);
  });
  test("a Preset the vault lacks is dropped", () => {
    expect(presetsForRealm("Studying", options()).map((p) => p.name)).toEqual(["Read"]);
  });
  test("a Realm that lists none surfaces every Preset", () => {
    expect(presetsForRealm("Writing", options()).map((p) => p.name)).toEqual(["Deep", "Light", "Read"]);
  });
  test("a named default that is not listed comes first", () => {
    const base = options();
    base.realms = [{ name: "Coding", presets: ["Light"], defaultPreset: "Deep" }];
    expect(presetsForRealm("Coding", base).map((p) => p.name)).toEqual(["Deep", "Light"]);
  });
  test("nothing is known offline", () => {
    expect(presetsForRealm("Coding", undefined)).toEqual([]);
  });
  test("a Preset starts with its suggested length, else 25", () => {
    const list = options().presets;
    expect(startMinutes(list[0]!)).toBe(50);
    expect(startMinutes(list[1]!)).toBe(25);
  });
});

describe("the header's Realm and the picker row", () => {
  test("the run's Realm wins, then the quick plan's, then the last run's", () => {
    expect(shellRealm({ name: "X" }, { realm: "A" }, { realm: "B" }, { realm: "C" })).toBe("X");
    expect(shellRealm(null, { realm: "A" }, { realm: "B" }, { realm: "C" })).toBe("A");
    expect(shellRealm(null, undefined, { realm: "B" }, { realm: "C" })).toBe("B");
    expect(shellRealm(null, undefined, undefined, { realm: "C" })).toBe("C");
    expect(shellRealm(null, undefined, undefined, undefined)).toBeUndefined();
  });
  test("the picker names no note until one opens", () => {
    expect(pickerLabel(undefined)).toBe("No note open");
    expect(pickerLabel("Plan.md")).toBe("Plan.md");
  });
});

describe("start requests", () => {
  const good = { type: "start", id: "1", realm: "Coding", preset: "Deep", minutes: 50 } as const;
  test("a well formed one is accepted, through either parser", () => {
    expect(parseStartRequest(good)).toEqual(good);
    expect(parseExtraRequest(good)).toEqual(good);
  });
  test("a missing Realm, Preset or a silly length is dropped", () => {
    expect(parseStartRequest({ ...good, realm: "" })).toBeUndefined();
    expect(parseStartRequest({ ...good, preset: 3 })).toBeUndefined();
    expect(parseStartRequest({ ...good, minutes: 0 })).toBeUndefined();
    expect(parseStartRequest({ ...good, minutes: 2.5 })).toBeUndefined();
    expect(parseStartRequest({ ...good, minutes: 100_000 })).toBeUndefined();
  });
});

describe("the bridge and the start picker", () => {
  function harness() {
    const calls: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const bridge = createPanelBridge({
      request: async (type, payload) => {
        calls.push({ type, payload });
        if (type === "preset.list") return presetReply;
        if (type === "realm.list") return realmReply;
        if (type === "dungeon.quick") return { plan: null };
        if (type === "daily.tasks") return { tasks: [] };
        return { now: 1, run: undefined, last: undefined };
      },
      capture: async () => "saved",
      loadQueue: async () => [],
      openApp: async () => undefined,
    });
    const messages: PanelMessage[] = [];
    const port = { postMessage: (message: PanelMessage) => void messages.push(message) };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { bridge, calls, messages, port, flush };
  }

  test("going online sends the Presets and Realm settings", async () => {
    const { bridge, messages, port, flush } = harness();
    bridge.attach(port);
    bridge.setOnline(true);
    await flush();
    const extras = messages.filter((m): m is Extract<PanelMessage, { type: "extras" }> => m.type === "extras").at(-1);
    expect(extras?.start?.presets.map((p) => p.name)).toEqual(["Deep", "Light", "Read"]);
    expect(extras?.start?.realms.map((r) => r.name)).toEqual(["Coding", "Studying", "Writing"]);
  });

  test("offline sends no start options", async () => {
    const { bridge, messages, port, flush } = harness();
    bridge.attach(port);
    await flush();
    const extras = messages.filter((m): m is Extract<PanelMessage, { type: "extras" }> => m.type === "extras").at(-1);
    expect(extras?.start).toBeUndefined();
  });

  test("a start request runs dungeon.start with exactly Realm, Preset and minutes", async () => {
    const { bridge, calls, messages, port, flush } = harness();
    bridge.attach(port);
    bridge.setOnline(true);
    await flush();
    calls.length = 0;
    bridge.receive(port, { type: "start", id: "s1", realm: "Coding", preset: "Deep", minutes: 50, extra: "x" });
    await flush();
    expect(calls[0]).toEqual({ type: "dungeon.start", payload: { realm: "Coding", preset: "Deep", minutes: 50 } });
    expect(messages.some((m) => m.type === "result" && m.id === "s1" && m.ok)).toBe(true);
  });
});

describe("the dock", () => {
  test("pressing a button opens its sheet; again closes it; another swaps", () => {
    expect(nextSheet(undefined, "today")).toBe("today");
    expect(nextSheet("today", "today")).toBeUndefined();
    expect(nextSheet("today", "inbox")).toBe("inbox");
  });
});
