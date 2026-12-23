import { describe, expect, test } from "bun:test";
import {
  isAppTab,
  panelOptionsFor,
  parsePanelRequest,
  parsePanelState,
  serviceNow,
  viewFor,
} from "../src/panel-model";

const run = {
  id: "r1",
  realm: "Coding",
  preset: "Deep",
  status: "running",
  startedAt: 1_000_000,
  endsAt: 1_000_000 + 50 * 60_000,
  pausedAt: undefined,
  pausedMs: 0,
  needsPhrase: true,
  rules: { hard: ["x.com"] },
};

describe("parsePanelState", () => {
  test("keeps the run's times and drops the rules", () => {
    const state = parsePanelState({ now: 1_060_000, run, last: undefined });
    expect(state?.run?.endsAt).toBe(run.endsAt);
    expect(state?.run?.needsPhrase).toBe(true);
    expect(state?.run).not.toHaveProperty("rules");
  });

  test("a run with a missing time is refused, not guessed", () => {
    expect(parsePanelState({ now: 1, run: { ...run, endsAt: "soon" } })).toBeUndefined();
    expect(parsePanelState({ run })).toBeUndefined();
    expect(parsePanelState("nope")).toBeUndefined();
  });

  test("reads the last finished run", () => {
    const state = parsePanelState({
      now: 5,
      run: null,
      last: { realm: "Coding", preset: undefined, reason: "ended-early", focusMinutes: 12, path: "x" },
    });
    expect(state?.run).toBeUndefined();
    expect(state?.last).toEqual({ realm: "Coding", preset: undefined, reason: "ended-early", focusMinutes: 12 });
  });
});

describe("parsePanelRequest", () => {
  test("accepts only pause, resume and end", () => {
    expect(parsePanelRequest({ type: "command", id: "a", action: "end", phrase: "p" })).toEqual({
      type: "command",
      id: "a",
      action: "end",
      phrase: "p",
    });
    expect(parsePanelRequest({ type: "command", id: "a", action: "extend" })).toBeUndefined();
    expect(parsePanelRequest({ type: "command", id: "a", action: "start" })).toBeUndefined();
    expect(parsePanelRequest({ type: "command", action: "pause" })).toBeUndefined();
  });
});

describe("the countdown", () => {
  test("is the Service's clock carried forward, never the local one", () => {
    const state = parsePanelState({ now: 1_060_000, run });
    // The local clock reads something unrelated; only the elapsed time counts.
    const at = (elapsed: number) => viewFor(true, state, 9_000_000_000, 9_000_000_000 + elapsed);
    expect(at(0)).toMatchObject({ kind: "run", remainingMs: run.endsAt - 1_060_000 });
    expect(at(10_000)).toMatchObject({ remainingMs: run.endsAt - 1_070_000 });
  });

  test("a local clock that runs backwards does not add time", () => {
    expect(serviceNow(100, 500, 400)).toBe(100);
  });

  test("past the end it reads zero or less and stays a run until the Service says otherwise", () => {
    const state = parsePanelState({ now: run.endsAt + 5_000, run });
    const view = viewFor(true, state, 0, 0);
    expect(view.kind).toBe("run");
    expect(view.kind === "run" && view.remainingMs).toBeLessThan(0);
  });

  test("a pause leaves the end time and stops focus minutes", () => {
    const paused = { ...run, status: "paused", pausedAt: run.startedAt + 10 * 60_000 };
    const view = viewFor(true, parsePanelState({ now: run.startedAt + 30 * 60_000, run: paused }), 0, 0);
    expect(view).toMatchObject({ kind: "run", paused: true, focusedMinutes: 10 });
    expect(view.kind === "run" && view.remainingMs).toBe(20 * 60_000);
  });

  test("offline hides a run the worker can no longer vouch for", () => {
    expect(viewFor(false, parsePanelState({ now: 1, run }), 0, 0)).toEqual({ kind: "offline" });
  });

  test("no run is idle, with the last summary", () => {
    const state = parsePanelState({ now: 1, run: undefined, last: undefined });
    expect(viewFor(true, state, 0, 0)).toEqual({ kind: "idle", last: undefined });
  });
});

describe("the app tab", () => {
  test("is loopback on the Service's port, and nothing else", () => {
    expect(isAppTab("http://127.0.0.1:4821/", 4821)).toBe(true);
    expect(isAppTab("http://localhost:4821/notes", 4821)).toBe(true);
    expect(isAppTab("http://127.0.0.1:9999/", 4821)).toBe(false);
    expect(isAppTab("https://127.0.0.1:4821/", 4821)).toBe(false);
    expect(isAppTab("https://example.com/", 4821)).toBe(false);
    expect(isAppTab("not a url", 4821)).toBe(false);
    expect(isAppTab(undefined, 4821)).toBe(false);
  });

  test("with the Service unknown only the dev server's tab is the app", () => {
    expect(isAppTab("http://127.0.0.1:4821/", undefined)).toBe(false);
    expect(isAppTab("http://127.0.0.1:5173/", undefined)).toBe(true);
  });

  test("the dev server's tab is the app too, and the panel is off there", () => {
    expect(isAppTab("http://localhost:5173/notes", 4821)).toBe(true);
    expect(isAppTab("https://127.0.0.1:5173/", 4821)).toBe(false);
    expect(isAppTab("http://example.com:5173/", 4821)).toBe(false);
    expect(panelOptionsFor({ id: 5, url: "http://127.0.0.1:5173/" }, 4821)?.enabled).toBe(false);
    expect(panelOptionsFor({ id: 6, url: "http://127.0.0.1:3000/" }, 4821)?.enabled).toBe(true);
  });

  test("the panel is off on the app and on everywhere else", () => {
    expect(panelOptionsFor({ id: 3, url: "http://127.0.0.1:4821/" }, 4821)).toEqual({
      tabId: 3,
      enabled: false,
      path: "panel.html",
    });
    expect(panelOptionsFor({ id: 4, url: "https://example.com/" }, 4821)?.enabled).toBe(true);
    expect(panelOptionsFor({ url: "https://example.com/" }, 4821)).toBeUndefined();
  });
});
