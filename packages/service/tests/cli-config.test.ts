import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCli } from "../src/cli-commands.js";
import { readConfig } from "../src/config.js";

let configDir: string;

beforeEach(async () => {
  configDir = await mkdtemp(path.join(tmpdir(), "ascend-config-"));
});

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true });
});

describe("ascend config", () => {
  test("set persists the value it reports as updated", async () => {
    await runCli(["--config-dir", configDir, "config", "set", "vault", "C:/vaults/work"]);

    expect((await readConfig(configDir)).vault).toBe(path.resolve("C:/vaults/work"));
  });

  test("set does not discard the other keys", async () => {
    await runCli(["--config-dir", configDir, "config", "set", "vault", "C:/vaults/work"]);
    await runCli(["--config-dir", configDir, "config", "set", "portPreferences", "[41234]"]);

    const config = await readConfig(configDir);
    expect(config.vault).toBe(path.resolve("C:/vaults/work"));
    expect(config.portPreferences).toEqual([41234]);
  });

  test("get reads a value back", async () => {
    await runCli(["--config-dir", configDir, "config", "set", "vault", "C:/vaults/work"]);

    const printed: string[] = [];
    const original = console.log;
    console.log = (value: unknown) => void printed.push(String(value));
    try {
      await runCli(["--config-dir", configDir, "config", "get", "vault"]);
    } finally {
      console.log = original;
    }

    expect(printed.at(-1)).toBe(path.resolve("C:/vaults/work"));
  });
});
