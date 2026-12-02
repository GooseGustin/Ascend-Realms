import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCli } from "../src/cli-commands.js";
import { readConfig, writeConfig } from "../src/config.js";
import { ServiceAlreadyRunningError, writeLock } from "../src/lock.js";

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
  for (const command of ["foreground", "start"]) {
    test(`${command} leaves the other vault and the config alone`, async () => {
      const args = ["--config-dir", configDir, "--environment", "development", "--vault", otherVault, command];
      await expect(runCli(args)).rejects.toBeInstanceOf(ServiceAlreadyRunningError);

      expect(await readdir(otherVault)).toEqual(["keep.md"]);
      expect((await readConfig(configDir)).vault).toBe(runningVault);
    });
  }
});
