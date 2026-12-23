import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { readLock, readToken, writeLock } from "../src/lock.js";

let configDir: string;

const info = {
  port: 4321,
  token: "secret-cli-token",
  vault: "/some/vault",
  environment: "development" as const,
  pid: process.pid,
  startedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(async () => {
  configDir = await mkdtemp(path.join(tmpdir(), "ascend-lock-token-"));
});

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true });
});

describe("lock file contents (#61)", () => {
  test("the lock holds the token hash and never the plaintext token", async () => {
    await writeLock(configDir, info);
    const raw = await readFile(path.join(configDir, "service.lock"), "utf8");
    expect(raw).not.toContain(info.token);
    const lock = await readLock(configDir);
    expect(lock?.tokenHash).toBe(createHash("sha256").update(info.token).digest("hex"));
    expect(lock).not.toHaveProperty("token");
    expect(await readToken(configDir)).toBe(info.token);
  });
});

describe("token reads and writes under contention (#64)", () => {
  test("writeLock succeeds while a read handle is open on service.token", async () => {
    await writeLock(configDir, info);
    const handle = await open(path.join(configDir, "service.token"), "r");
    // A reader holds the file briefly, as `ascend status` does; the write must
    // outlast it by retrying the rename rather than failing with EPERM.
    const release = new Promise<void>((resolve) => setTimeout(() => void handle.close().then(resolve), 150));
    await writeLock(configDir, { ...info, port: 9999 });
    await release;
    expect((await readLock(configDir))?.port).toBe(9999);
    expect((await readdir(configDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("a failed write leaves no stale .tmp file", async () => {
    // A directory at the destination makes the rename fail with a non-transient error.
    await writeFile(path.join(configDir, "keep"), "");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(path.join(configDir, "service.token"));
    await expect(writeLock(configDir, info)).rejects.toBeDefined();
    expect((await readdir(configDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("a missing or empty token reads as undefined instead of throwing", async () => {
    expect(await readToken(configDir)).toBeUndefined();
    await writeFile(path.join(configDir, "service.token"), "");
    expect(await readToken(configDir)).toBeUndefined();
  });

  test("a half-written lock reads as absent", async () => {
    await writeFile(path.join(configDir, "service.lock"), '{"pid": 1, "po');
    expect(await readLock(configDir)).toBeUndefined();
  });
});
