import { describe, expect, test } from "bun:test";
import { createPanelBridge } from "../src/panel-bridge";
import type { PanelMessage } from "../src/panel-model";

const run = {
  id: "r1",
  realm: "Coding",
  preset: "Deep",
  status: "running",
  startedAt: 1,
  endsAt: 100,
  pausedAt: undefined,
  pausedMs: 0,
  needsPhrase: true,
};

const plan = { plan: { realm: "Coding", preset: "Deep", minutes: 25, allowlist: ["github.com"] } };
const todayReply = {
  date: "2026-12-23",
  tasks: [{ path: "Core/Daily/2026-12-23.md", line: 4, text: "ship it", indent: 0 }],
};

function harness(reply: (type: string, payload: Record<string, unknown>) => unknown = () => ({ now: 10, run })) {
  const allCalls: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const calls: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const captured: string[] = [];
  let outcome = "saved";
  let opened = 0;
  const queued: Array<{ id: string; label: string }> = [];
  const bridge = createPanelBridge({
    request: async (type, payload) => {
      allCalls.push({ type, payload });
      if (type !== "dungeon.quick" && type !== "daily.tasks") calls.push({ type, payload });
      if (type === "dungeon.quick") return plan;
      if (type === "daily.tasks") return todayReply;
      const value = reply(type, payload);
      if (value instanceof Error) throw value;
      return value;
    },
    capture: async (text) => {
      captured.push(text);
      return outcome;
    },
    loadQueue: async () => queued,
    openApp: async () => {
      opened += 1;
    },
  });
  const messages: PanelMessage[] = [];
  const port = { postMessage: (message: PanelMessage) => void messages.push(message) };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    bridge,
    // The timer commands only; the panel's reads are asserted on `allCalls`.
    calls,
    allCalls,
    captured,
    queued,
    setOutcome: (value: string) => void (outcome = value),
    opens: () => opened,
    messages,
    port,
    flush,
  };
}

const lastOf = <T extends PanelMessage["type"]>(messages: PanelMessage[], type: T) =>
  messages.filter((message): message is Extract<PanelMessage, { type: T }> => message.type === type).at(-1);

describe("the panel bridge", () => {
  test("a panel that opens offline is told so, with no run", () => {
    const { bridge, messages, port } = harness();
    bridge.attach(port);
    expect(messages).toEqual([{ type: "snapshot", online: false, state: undefined }]);
  });

  test("going online asks the Service for the state and pushes it", async () => {
    const { bridge, calls, messages, port, flush } = harness();
    bridge.attach(port);
    bridge.setOnline(true);
    await flush();
    expect(calls).toEqual([{ type: "dungeon.state", payload: {} }]);
    const last = lastOf(messages, "snapshot");
    expect(last?.type === "snapshot" && last.online && last.state?.run?.id).toBe("r1");
  });

  test("a dungeon.state event replaces the state; other events are ignored", () => {
    const { bridge, messages, port } = harness();
    bridge.setOnline(true);
    bridge.attach(port);
    messages.length = 0;
    bridge.receiveEvent("blocking.rules", {});
    expect(messages).toEqual([]);
    bridge.receiveEvent("dungeon.state", { now: 50, run: undefined, last: undefined });
    expect(messages[0]).toMatchObject({ type: "snapshot", online: true, state: { run: undefined } });
  });

  test("a closed socket hides the run at once", async () => {
    const { bridge, messages, port, flush } = harness();
    bridge.setOnline(true);
    await flush();
    bridge.attach(port);
    bridge.setOnline(false);
    expect(lastOf(messages, "snapshot")).toEqual({ type: "snapshot", online: false, state: undefined });
  });

  test("Pause runs dungeon.pause and the reply reaches the panel", async () => {
    const { bridge, calls, messages, port, flush } = harness();
    bridge.attach(port);
    bridge.receive(port, { type: "command", id: "c1", action: "pause" });
    await flush();
    expect(calls).toEqual([{ type: "dungeon.pause", payload: {} }]);
    expect(lastOf(messages, "result")).toEqual({ type: "result", id: "c1", ok: true });
  });

  test("End early sends the phrase and a refusal comes back with its code", async () => {
    const { bridge, calls, messages, port, flush } = harness(() => new Error("wrong_phrase"));
    bridge.attach(port);
    bridge.receive(port, { type: "command", id: "c2", action: "end", phrase: "nope" });
    await flush();
    expect(calls).toEqual([{ type: "dungeon.end", payload: { phrase: "nope" } }]);
    expect(lastOf(messages, "result")).toEqual({ type: "result", id: "c2", ok: false, error: "wrong_phrase" });
  });

  test("only the three panel actions reach the Service", async () => {
    const { bridge, calls, port, flush } = harness();
    bridge.receive(port, { type: "command", id: "c3", action: "extend" });
    bridge.receive(port, { type: "command", id: "c4", action: "dungeon.dismiss" });
    bridge.receive(port, "garbage");
    await flush();
    expect(calls).toEqual([]);
  });

  test("a detached panel hears nothing more", () => {
    const { bridge, messages, port } = harness();
    bridge.attach(port);
    bridge.detach(port);
    messages.length = 0;
    bridge.receiveEvent("dungeon.state", { now: 1 });
    expect(messages).toEqual([]);
  });
});
