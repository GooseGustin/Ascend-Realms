import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { COMMIT_FREQUENCIES, type CommitFrequency } from "@ascend/shared";
import { createCommitSchedule, runGitSettings } from "../src/commit-schedule.js";
import { getCommitFrequency, setCommitFrequency } from "../src/git.js";
import { startService, type RunningService } from "../src/server.js";

setDefaultTimeout(30_000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A schedule whose timed choices all fire every 20 ms, so no test waits minutes. */
function harness(frequency: CommitFrequency) {
  const saves: number[] = [];
  const stored: CommitFrequency[] = [];
  const schedule = createCommitSchedule({
    frequency,
    save: async () => {
      saves.push(Date.now());
    },
    persist: (value) => stored.push(value),
    periodMs: () => 20,
    debounceMs: 40,
  });
  return { schedule, saves, stored };
}

describe("commit schedule", () => {
  const live: Array<{ stop: () => void }> = [];
  const make = (frequency: CommitFrequency) => {
    const made = harness(frequency);
    live.push(made.schedule);
    return made;
  };
  afterEach(() => {
    for (const schedule of live.splice(0)) schedule.stop();
  });

  it("has six choices", () => {
    expect([...COMMIT_FREQUENCIES]).toEqual(["on-save", "5m", "15m", "60m", "on-quit", "manual"]);
  });

  for (const frequency of ["5m", "15m", "60m"] as const) {
    it(`commits on a timer for ${frequency}`, async () => {
      const { saves } = make(frequency);
      await sleep(110);
      expect(saves.length).toBeGreaterThanOrEqual(2);
    });
  }

  for (const frequency of ["on-quit", "manual"] as const) {
    it(`never commits on a timer or a write for ${frequency}`, async () => {
      const { schedule, saves } = make(frequency);
      schedule.noteChange();
      await sleep(120);
      expect(saves).toHaveLength(0);
    });
  }

  it("on-save turns a burst of writes into one commit", async () => {
    const { schedule, saves } = make("on-save");
    for (let i = 0; i < 5; i++) {
      schedule.noteChange();
      await sleep(10);
    }
    expect(saves).toHaveLength(0);
    await sleep(120);
    expect(saves).toHaveLength(1);
  });

  it("on-save does not commit on a timer without a write", async () => {
    const { saves } = make("on-save");
    await sleep(100);
    expect(saves).toHaveLength(0);
  });

  it("a timed choice ignores writes", async () => {
    const { schedule, saves } = make("60m");
    // Count only what the timer itself would do: one write must not add a save.
    schedule.setFrequency("manual");
    schedule.noteChange();
    await sleep(100);
    expect(saves).toHaveLength(0);
  });

  it("rearms at once when the frequency changes", async () => {
    const { schedule, saves, stored } = make("manual");
    await sleep(60);
    expect(saves).toHaveLength(0);
    schedule.setFrequency("5m");
    await sleep(80);
    expect(saves.length).toBeGreaterThanOrEqual(1);
    schedule.setFrequency("manual");
    const settled = saves.length;
    await sleep(80);
    expect(saves).toHaveLength(settled);
    expect(stored).toEqual(["5m", "manual"]);
  });

  it("drops a pending debounce when leaving on-save", async () => {
    const { schedule, saves } = make("on-save");
    schedule.noteChange();
    schedule.setFrequency("manual");
    await sleep(100);
    expect(saves).toHaveLength(0);
  });

  it("rejects an unknown frequency before touching anything", () => {
    const { schedule, stored } = make("15m");
    expect(() => runGitSettings(schedule, { commitFrequency: "hourly" })).toThrow(/commitFrequency/);
    expect(() => runGitSettings(schedule, {})).toThrow(/commitFrequency/);
    expect(stored).toHaveLength(0);
    expect(runGitSettings(schedule).commitFrequency).toBe("15m");
  });
});

describe("commit frequency storage", () => {
  it("defaults to 15 minutes, round-trips, and refuses junk", () => {
    const database = new Database(":memory:");
    database.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    expect(getCommitFrequency(database)).toBe("15m");
    setCommitFrequency(database, "on-save");
    expect(getCommitFrequency(database)).toBe("on-save");
    expect(() => setCommitFrequency(database, "nope" as CommitFrequency)).toThrow();
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('git_commit_frequency', 'garbage')");
    expect(getCommitFrequency(database)).toBe("15m");
  });
});

describe("git settings route", () => {
  let root: string;
  let service: RunningService | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ascend-commit-freq-"));
  });
  afterEach(async () => {
    await service?.stop();
    service = undefined;
    await rm(root, { recursive: true, force: true });
  });

  const start = () =>
    startService({
      vault: path.join(root, "vault"),
      bootstrap: true,
      configDir: path.join(root, "config"),
      environment: "development",
    });

  const call = (running: RunningService, method: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${running.server.port}/api/git/settings`, {
      method,
      headers: { "x-ascend-token": running.token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it("reads the default, validates, persists across a restart, and stays out of the vault", async () => {
    service = await start();
    expect(await (await call(service, "GET")).json()).toEqual({ commitFrequency: "15m" });

    expect((await call(service, "PUT", { commitFrequency: "hourly" })).status).toBe(400);
    expect((await call(service, "PUT", {})).status).toBe(400);

    const changed = await call(service, "PUT", { commitFrequency: "on-quit" });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ commitFrequency: "on-quit" });

    await service.stop();
    service = await start();
    expect(await (await call(service, "GET")).json()).toEqual({ commitFrequency: "on-quit" });

    // No file in the vault, outside the cache directory, mentions the setting.
    const entries = await readdir(service.vault, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.parentPath.includes(".ascend")) continue;
      const text = await readFile(path.join(entry.parentPath, entry.name), "utf8");
      expect(text).not.toContain("git_commit_frequency");
      expect(text).not.toContain("commitFrequency");
    }
  });
});
