import { describe, expect, test } from "bun:test";
import { createOutbox, type QueuedCapture } from "../src/outbox";
import { createPanelBridge } from "../src/panel-bridge";
import {
  allowlistLine,
  captureText,
  openAppPlan,
  parseExtraRequest,
  parseQuickPlan,
  parseTodayTasks,
  quickLabel,
  queueLabel,
  type PanelMessage,
} from "../src/panel-model";
import { othersLine, parseOthers, todayButtonLabel } from "../src/panel-today";

// Issue #19: the panel's quick-start, today's Tasks and Quick-capture, through
// the bridge (what the worker will and will not do for a panel) and the pure
// helpers behind them.

const plan = { plan: { realm: "Coding", preset: "Deep", minutes: 25, allowlist: ["github.com"] } };
const todayReply = {
  date: "2026-12-23",
  tasks: [{ path: "Core/Daily/2026-12-23.md", line: 4, text: "ship it", indent: 0 }],
};
const DAILY = "Core/Daily/2026-12-23.md";

function harness() {
  const allCalls: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const calls: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const captured: string[] = [];
  const queued: Array<{ id: string; label: string }> = [];
  let outcome = "saved";
  let opened = 0;
  const bridge = createPanelBridge({
    request: async (type, payload) => {
      allCalls.push({ type, payload });
      if (type === "dungeon.quick") return plan;
      if (type === "daily.tasks") return todayReply;
      calls.push({ type, payload });
      return { now: 10, run: undefined, last: undefined };
    },
    capture: async (text) => {
      captured.push(text);
      return outcome;
    },
    loadQueue: async () => [...queued],
    openApp: async () => {
      opened += 1;
    },
  });
  const messages: PanelMessage[] = [];
  const port = { postMessage: (message: PanelMessage) => void messages.push(message) };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const lastOf = <T extends PanelMessage["type"]>(type: T) =>
    messages.filter((message): message is Extract<PanelMessage, { type: T }> => message.type === type).at(-1);
  return { bridge, calls, allCalls, captured, queued, messages, port, flush, lastOf, setOutcome: (value: string) => void (outcome = value), opens: () => opened };
}

describe("the panel bridge: quick-start, Tasks and Quick-capture", () => {
  test("going online sends the quick-start plan and today's Tasks", async () => {
    const { bridge, port, flush, lastOf } = harness();
    bridge.attach(port);
    bridge.setOnline(true);
    await flush();
    const extras = lastOf("extras");
    expect(extras?.quick).toEqual({ realm: "Coding", preset: "Deep", minutes: 25, allowlist: ["github.com"] });
    expect(extras?.today?.map((task) => task.text)).toEqual(["ship it"]);
  });

  test("offline, the panel gets the outbox but no plan and no Tasks", async () => {
    const { bridge, port, queued, flush, lastOf, allCalls } = harness();
    queued.push({ id: "q1", label: "call the bank" });
    bridge.attach(port);
    await flush();
    expect(lastOf("extras")).toEqual({
      type: "extras",
      quick: undefined,
      today: undefined,
      others: 0,
      queue: [{ id: "q1", label: "call the bank" }],
    });
    expect(allCalls).toEqual([]);
  });

  test("quick-start runs dungeon.quick.start and takes no settings from the panel", async () => {
    const { bridge, calls, port, flush, lastOf } = harness();
    bridge.attach(port);
    bridge.receive(port, { type: "quick-start", id: "q", realm: "Evil", minutes: 999 });
    await flush();
    expect(calls).toEqual([{ type: "dungeon.quick.start", payload: {} }]);
    expect(lastOf("result")).toEqual({ type: "result", id: "q", ok: true });
  });

  test("a tick runs task.complete for a Daily Note path and nothing else", async () => {
    const { bridge, calls, port, flush } = harness();
    bridge.attach(port);
    bridge.receive(port, { type: "tick", id: "t1", path: DAILY, line: 4, done: true });
    bridge.receive(port, { type: "tick", id: "t2", path: "Coding/secret.md", line: 4, done: true });
    bridge.receive(port, { type: "tick", id: "t3", path: "Core/Daily/../Inbox.md", line: 4, done: true });
    bridge.receive(port, { type: "tick", id: "t4", path: DAILY, line: 0, done: true });
    await flush();
    expect(calls).toEqual([{ type: "task.complete", payload: { path: DAILY, line: 4, done: true } }]);
  });

  test("a tick reads today's list again", async () => {
    const { bridge, allCalls, port, flush } = harness();
    bridge.setOnline(true);
    bridge.attach(port);
    await flush();
    const before = allCalls.filter((call) => call.type === "daily.tasks").length;
    bridge.receive(port, { type: "tick", id: "t1", path: DAILY, line: 4, done: true });
    await flush();
    expect(allCalls.filter((call) => call.type === "daily.tasks").length).toBeGreaterThan(before);
  });

  test("Quick-capture goes through the outbox as trimmed text, not as a Service command", async () => {
    const { bridge, calls, captured, port, flush, lastOf } = harness();
    bridge.attach(port);
    bridge.receive(port, { type: "capture", id: "c", text: "  buy milk \n" });
    await flush();
    expect(captured).toEqual(["buy milk"]);
    expect(calls).toEqual([]);
    expect(lastOf("result")).toEqual({ type: "result", id: "c", ok: true, outcome: "saved" });
  });

  test("with the Service away a capture is queued and the queue is listed", async () => {
    const { bridge, port, queued, setOutcome, flush, lastOf } = harness();
    setOutcome("queued");
    bridge.attach(port);
    bridge.receive(port, { type: "capture", id: "c", text: "later" });
    queued.push({ id: "q1", label: "later" });
    await flush();
    expect(lastOf("result")).toEqual({ type: "result", id: "c", ok: true, outcome: "queued" });
    expect(lastOf("extras")?.queue).toEqual([{ id: "q1", label: "later" }]);
  });

  test("a full outbox is reported as a refusal", async () => {
    const { bridge, port, setOutcome, flush, lastOf } = harness();
    setOutcome("full");
    bridge.attach(port);
    bridge.receive(port, { type: "capture", id: "c", text: "one too many" });
    await flush();
    expect(lastOf("result")).toEqual({ type: "result", id: "c", ok: false, error: "full", outcome: "full" });
  });

  test("empty, oversized or non-text captures never reach the outbox", async () => {
    const { bridge, captured, port, flush } = harness();
    bridge.receive(port, { type: "capture", id: "a", text: "   " });
    bridge.receive(port, { type: "capture", id: "b", text: "x".repeat(2_001) });
    bridge.receive(port, { type: "capture", id: "c", text: 5 });
    await flush();
    expect(captured).toEqual([]);
  });

  test("open-app asks the worker to focus or open the tab", async () => {
    const { bridge, opens, port, flush, lastOf } = harness();
    bridge.attach(port);
    bridge.receive(port, { type: "open-app", id: "o" });
    await flush();
    expect(opens()).toBe(1);
    expect(lastOf("result")?.ok).toBe(true);
  });

  test("a panel cannot name a command: anything else is dropped", async () => {
    const { bridge, allCalls, captured, port, flush } = harness();
    bridge.receive(port, { type: "request", id: "x", command: "dungeon.dismiss" });
    bridge.receive(port, { type: "tick", id: "y", command: "note.save", path: "Core/Inbox.md", line: 1, done: true });
    bridge.receive(port, { type: "command", id: "z", action: "dungeon.quick.start" });
    await flush();
    expect(allCalls).toEqual([]);
    expect(captured).toEqual([]);
  });

  test("the queue is pushed again when the outbox flushes", async () => {
    const { bridge, port, queued, flush, lastOf } = harness();
    queued.push({ id: "q1", label: "one" });
    bridge.attach(port);
    await flush();
    queued.length = 0;
    bridge.queueChanged();
    await flush();
    expect(lastOf("extras")?.queue).toEqual([]);
  });
});

describe("the outbox, as the panel uses it", () => {
  function outboxHarness(reachable: boolean) {
    let stored: QueuedCapture[] = [];
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const notes: string[] = [];
    let n = 0;
    const outbox = createOutbox({
      load: async () => [...stored],
      save: async (queue) => void (stored = [...queue]),
      request: async (type, payload) => {
        if (!reachable) throw new Error("not_connected");
        sent.push({ type, payload });
        return { ok: true };
      },
      notify: (message) => void notes.push(message),
      newId: () => `id${++n}`,
      now: () => 0,
    });
    return { outbox, sent, notes };
  }

  test("a silent capture uses capture.add, the right-click command, and raises no notification", async () => {
    const { outbox, sent, notes } = outboxHarness(true);
    expect(await outbox.capture({ kind: "text", text: "hi" }, { silent: true })).toBe("saved");
    expect(sent).toEqual([{ type: "capture.add", payload: { kind: "text", text: "hi" } }]);
    expect(notes).toEqual([]);
  });

  test("with the Service away it queues, and pending lists it", async () => {
    const { outbox, notes } = outboxHarness(false);
    expect(await outbox.capture({ kind: "text", text: "hi" }, { silent: true })).toBe("queued");
    expect((await outbox.pending()).map((item) => item.capture.text)).toEqual(["hi"]);
    expect(notes).toEqual([]);
  });
});

describe("the panel's helpers", () => {
  test("allowlistLine names the sites, caps the list and handles no Preset", () => {
    expect(allowlistLine({ preset: "Deep", allowlist: ["a.com", "b.com"] })).toBe("Allowed sites: a.com, b.com.");
    expect(allowlistLine({ preset: "Deep", allowlist: [] })).toBe("Allowed sites: none.");
    expect(allowlistLine({ preset: "Deep", allowlist: ["a", "b", "c", "d", "e", "f", "g", "h"] })).toBe(
      "Allowed sites: a, b, c, d, e, f and 2 more.",
    );
    expect(allowlistLine({ preset: undefined, allowlist: [] })).toContain("blocks nothing");
  });

  test("quickLabel reads Realm, Preset and minutes", () => {
    expect(quickLabel({ realm: "Coding", preset: "Deep", minutes: 25, allowlist: [] })).toBe("Coding · Deep · 25 min");
    expect(quickLabel({ realm: "Coding", preset: undefined, minutes: 50, allowlist: [] })).toBe("Coding · 50 min");
  });

  test("parseQuickPlan accepts a plan and treats null as none", () => {
    expect(parseQuickPlan({ plan: null })).toBeUndefined();
    expect(parseQuickPlan({ plan: { realm: "Coding", minutes: 25, allowlist: ["a.com", 3] } })).toEqual({
      realm: "Coding",
      preset: undefined,
      minutes: 25,
      allowlist: ["a.com"],
    });
  });

  test("parseTodayTasks keeps only Daily Note lines", () => {
    const tasks = parseTodayTasks({
      tasks: [
        { path: DAILY, line: 3, text: "a", indent: 1 },
        { path: "Coding/x.md", line: 3, text: "b", indent: 0 },
        { path: DAILY, line: "3", text: "c" },
      ],
    });
    expect(tasks).toEqual([{ path: DAILY, line: 3, text: "a", indent: 1 }]);
  });

  test("captureText trims and bounds", () => {
    expect(captureText("  hi ")).toBe("hi");
    expect(captureText("")).toBeUndefined();
    expect(captureText("x".repeat(2_001))).toBeUndefined();
    expect(captureText(null)).toBeUndefined();
  });

  test("queueLabel shows the text, link text or address on one line", () => {
    expect(queueLabel({ kind: "text", text: "a\n b" })).toBe("a b");
    expect(queueLabel({ kind: "link", url: "https://x.test", label: "" })).toBe("https://x.test");
    expect(queueLabel({ kind: "image", url: "https://x.test/p.png", label: "A cat" })).toBe("A cat");
  });

  test("openAppPlan focuses the app tab on the Service port, or opens it there", () => {
    const tabs = [
      { id: 1, url: "https://example.com/" },
      { id: 2, url: "http://127.0.0.1:4821/notes" },
    ];
    expect(openAppPlan(tabs, 4821)).toEqual({ kind: "focus", tabId: 2 });
    expect(openAppPlan(tabs, 5000)).toEqual({ kind: "open", url: "http://127.0.0.1:5000" });
  });

  test("parseExtraRequest accepts only the four panel kinds", () => {
    expect(parseExtraRequest({ type: "quick-start", id: "a" })).toEqual({ type: "quick-start", id: "a" });
    expect(parseExtraRequest({ type: "dungeon.dismiss", id: "a" })).toBeUndefined();
    expect(parseExtraRequest({ type: "quick-start", id: "" })).toBeUndefined();
  });
});

// Issue #131: the Today sheet. The Service picks the Realm; the panel only adds text.
describe("the Today sheet", () => {
  test("extras carry the count of other Realms' Tasks", async () => {
    const { bridge, port, flush, lastOf } = harness();
    bridge.setOnline(true);
    bridge.attach(port);
    await flush();
    expect(lastOf("extras")?.others).toBe(0);
  });

  test("+ Add Task sends daily.task.add with the trimmed text, no Realm, and reads the list again", async () => {
    const { bridge, calls, allCalls, port, flush, lastOf } = harness();
    bridge.setOnline(true);
    bridge.attach(port);
    await flush();
    const before = allCalls.filter((call) => call.type === "daily.tasks").length;
    bridge.receive(port, { type: "add-task", id: "a1", text: "  write\nthe   report ", realm: "Evil" });
    await flush();
    expect(calls.filter((call) => call.type === "daily.task.add")).toEqual([
      { type: "daily.task.add", payload: { text: "write the report" } },
    ]);
    expect(lastOf("result")?.ok).toBe(true);
    expect(allCalls.filter((call) => call.type === "daily.tasks").length).toBeGreaterThan(before);
  });

  test("an empty, oversized or non-text Task is dropped", async () => {
    const { bridge, calls, port, flush } = harness();
    bridge.setOnline(true);
    bridge.attach(port);
    bridge.receive(port, { type: "add-task", id: "a", text: "   " });
    bridge.receive(port, { type: "add-task", id: "b", text: "x".repeat(501) });
    bridge.receive(port, { type: "add-task", id: "c", text: 5 });
    bridge.receive(port, { type: "add-task", text: "no id" });
    await flush();
    expect(calls.filter((call) => call.type === "daily.task.add")).toEqual([]);
  });

  test("parseOthers reads a count and defaults to 0", () => {
    expect(parseOthers({ others: 3 })).toBe(3);
    expect(parseOthers({ others: -1 })).toBe(0);
    expect(parseOthers({ others: "3" })).toBe(0);
    expect(parseOthers(undefined)).toBe(0);
  });

  test("labels: the dock count and the other-Realms line", () => {
    expect(todayButtonLabel(undefined)).toBe("Today");
    expect(todayButtonLabel(0)).toBe("Today (0)");
    expect(todayButtonLabel(4)).toBe("Today (4)");
    expect(othersLine(0)).toBeUndefined();
    expect(othersLine(1)).toBe("+1 in another Realm");
    expect(othersLine(5)).toBe("+5 in other Realms");
  });
});
