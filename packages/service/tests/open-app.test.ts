import { describe, expect, it } from "bun:test";
import { openApp, type OpenAppDeps } from "../src/open-app";

function deps(overrides: Partial<OpenAppDeps> = {}) {
  const opened: string[] = [];
  const logs: string[] = [];
  const requested: { url: string; headers: Record<string, string> }[] = [];
  const base: OpenAppDeps = {
    readLock: async () => ({ port: 4321, pid: 99 }),
    isRunning: () => true,
    readToken: async () => "cli-secret",
    fetch: async (url, init) => {
      requested.push({ url, headers: init.headers });
      return Response.json({ token: "one-time" });
    },
    openUrl: async (url) => {
      opened.push(url);
      return true;
    },
    log: (line) => logs.push(line),
    ...overrides,
  };
  return { deps: base, opened, logs, requested };
}

describe("ascend open", () => {
  it("asks the running Service for a one-time token and opens the app with it", async () => {
    const { deps: d, opened, requested, logs } = deps();
    expect(await openApp(d)).toBe(true);
    expect(requested[0]?.url).toBe("http://127.0.0.1:4321/api/handshake/token");
    expect(requested[0]?.headers["x-ascend-token"]).toBe("cli-secret");
    expect(opened).toEqual(["http://127.0.0.1:4321/?handshake=one-time"]);
    // The credential and the one-time token are never printed.
    expect(logs.join("\n")).not.toContain("cli-secret");
    expect(logs.join("\n")).not.toContain("one-time");
  });

  it("says so, and opens nothing, when no Service is running", async () => {
    const none = deps({ readLock: async () => null });
    expect(await openApp(none.deps)).toBe(false);
    expect(none.opened).toEqual([]);
    expect(none.logs[0]).toContain("ascend start");

    const stale = deps({ isRunning: () => false });
    expect(await openApp(stale.deps)).toBe(false);
    expect(stale.opened).toEqual([]);
  });

  it("opens nothing when the Service's token cannot be read", async () => {
    const d = deps({ readToken: async () => undefined });
    expect(await openApp(d.deps)).toBe(false);
    expect(d.opened).toEqual([]);
  });

  it("opens nothing, and says why, when the Service refuses the request", async () => {
    const d = deps({ fetch: async () => new Response("", { status: 401 }) });
    expect(await openApp(d.deps)).toBe(false);
    expect(d.opened).toEqual([]);
    expect(d.logs.join("\n")).toContain("401");
  });

  it("opens nothing, and says why, when the Service cannot be reached", async () => {
    const d = deps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(await openApp(d.deps)).toBe(false);
    expect(d.logs.join("\n")).toContain("ECONNREFUSED");
  });

  it("says when no browser could be started", async () => {
    const d = deps({ openUrl: async () => false });
    expect(await openApp(d.deps)).toBe(false);
    expect(d.logs.join("\n")).toContain("No browser");
  });
});
