import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCli, waitForLock } from "../src/cli-commands.js";
import { readConfig, writeConfig } from "../src/config.js";
import { getLockPath, ServiceAlreadyRunningError, writeLock } from "../src/lock.js";

let root: string;
let configDir: string;
let runningVault: string;
let otherVault: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-cli-lock-"));
  configDir = path.join(root, "config");
  runningVault = path.join(root, "running");
  otherVault = path.join(root, "other");
  await mkdir(otherVault, { recursive: true });
  await writeFile(path.join(otherVault, "keep.md"), "# Keep\n");
  await writeConfig(configDir, { environment: "development", vault: runningVault, portPreferences: [] });
  // This test process stands in for the running Service: its pid is alive.
  await writeLock(configDir, {
    port: 1,
    token: "t",
    vault: runningVault,
    environment: "development",
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("a second start while a Service holds the lock", () => {
  test("foreground leaves the other vault and the config alone", async () => {
    const args = ["--config-dir", configDir, "--environment", "development", "--vault", otherVault, "foreground"];
    await expect(runCli(args)).rejects.toBeInstanceOf(ServiceAlreadyRunningError);

    expect(await readdir(otherVault)).toEqual(["keep.md"]);
    expect((await readConfig(configDir)).vault).toBe(runningVault);
  });

  test("start says where the Service is and succeeds, leaving the other vault and the config alone (#169)", async () => {
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const args = ["--config-dir", configDir, "--environment", "development", "--vault", otherVault, "start"];
      await runCli(args);
      expect(log).toHaveBeenCalledWith(`Ascend is already running on port 1 (vault ${runningVault})`);
      // Nothing was spawned: that would have printed that a Service was starting.
      expect(log.mock.calls.flat().join("\n")).not.toContain("starting");
    } finally {
      log.mockRestore();
    }
    expect(await readdir(otherVault)).toEqual(["keep.md"]);
    expect((await readConfig(configDir)).vault).toBe(runningVault);
  });
});

describe("waiting for a started Service (#169)", () => {
  test("a child that dies before it is ready is reported with its exit code, not as a timeout", async () => {
    await rm(getLockPath(configDir), { force: true });
    const started = Date.now();
    await expect(waitForLock(configDir, { pid: 999_999, exited: Promise.resolve(3) }, 5_000)).rejects.toThrow(
      "exited before it was ready (exit code 3)",
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("a child that lost the race to a live Service reports that Service as already running", async () => {
    // The lock written in beforeEach is held by this test process, which is alive.
    await expect(waitForLock(configDir, { pid: 999_999, exited: Promise.resolve(1) }, 5_000)).rejects.toBeInstanceOf(
      ServiceAlreadyRunningError,
    );
  });

  test("returns the child's own lock once it has bound its port", async () => {
    await writeLock(configDir, {
      port: 4321,
      token: "t",
      vault: runningVault,
      environment: "development",
      pid: 424_242,
      startedAt: new Date().toISOString(),
    });
    const lock = await waitForLock(configDir, { pid: 424_242, exited: new Promise<number>(() => {}) }, 2_000);
    expect(lock.port).toBe(4321);
  });
});
