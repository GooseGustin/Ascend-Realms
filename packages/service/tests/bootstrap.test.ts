import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startService, type RunningService } from "../src/server";

// These start a real Service: bootstrap, migrations, a full index, git status
// and the trash purge. Under a loaded full-suite run that can pass Bun's 5 s
// default, and the root bunfig's `timeout` does not reach `bun test <dir>`.
setDefaultTimeout(30_000);

/**
 * This used to spy on `bootstrapVault` through `mock.module`. Bun's module mocks
 * are process-global and permanent, so that one spy leaked into every other test
 * file in the same run — the suite passed file by file and failed as a whole.
 *
 * Asserting on the vault that actually appears on disk needs no mock, and it
 * tests the thing that matters rather than the call that produces it.
 */
describe("bootstrap", () => {
  let root: string;
  let service: RunningService | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ascend-bootstrap-"));
  });

  afterEach(async () => {
    await service?.stop();
    service = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it("creates the vault it was pointed at", async () => {
    const vault = path.join(root, "vault");

    service = await startService({
      vault,
      bootstrap: true,
      configDir: path.join(root, "config"),
      environment: "development",
    });

    expect(service.vault).toBe(path.resolve(vault));
    const realm = await readFile(path.join(vault, "Core", ".realm.md"), "utf8");
    expect(realm).toContain("realm: Core");
    // Core is Realm 01 and carries a purpose, which the tab badge and the
    // explorer's workspace header both read.
    expect(realm).toContain("number: 1");
    expect(realm).toContain("purpose:");
    expect((await stat(path.join(vault, "Core", "Daily"))).isDirectory()).toBe(true);
  });

  it("leaves an existing vault alone when bootstrap is off", async () => {
    const vault = path.join(root, "vault");

    service = await startService({
      vault,
      bootstrap: false,
      configDir: path.join(root, "config"),
      environment: "development",
    });

    await expect(stat(path.join(vault, "Core", ".realm.md"))).rejects.toThrow();
  });

  it("refuses to start without a vault", async () => {
    await expect(
      startService({ configDir: path.join(root, "config"), environment: "development" }),
    ).rejects.toThrow(/No vault selected/);
  });
});
