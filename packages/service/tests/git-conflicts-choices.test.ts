import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { resolveConflicts } from "../src/git-conflicts.js";
import { gitStatus } from "../src/git.js";
import { git, makeWorld, type World } from "./git-machines.js";

// ADR-0039: the three choices, one conflicted note each.
setDefaultTimeout(60_000);

let world: World;
beforeEach(async () => {
  world = await makeWorld();
});
afterEach(async () => {
  await world.dispose();
});

describe("resolveConflicts: the three choices", () => {
  test("keep mine: this computer's note stays and the other's edit leaves the live note", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: "from B\n" } });
    const { b, remote } = world;

    const result = await resolveConflicts(b.ctx, { "Daily.md": "mine" });

    expect(result).toMatchObject({ ok: true, pushed: true });
    expect(await readFile(path.join(b.vault, "Daily.md"), "utf8")).toBe("from B\n");
    expect(git(remote, "show", "main:Daily.md")).toBe("from B");
    expect(b.ctx.phase).toBe("idle");
    expect((await gitStatus(b.ctx)).halted).toBe(false);
    // `--full-history` because a plain path log hides the side of a merge that matches the other parent.
    expect(git(remote, "log", "--all", "--full-history", "--format=%H", "-S", "from A", "--", "Daily.md")).not.toBe("");
  });

  test("keep theirs: the other computer's note replaces this one", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: "from B\n" } });
    const result = await resolveConflicts(world.b.ctx, { "Daily.md": "theirs" });
    expect(result).toMatchObject({ ok: true, pushed: true });
    expect(await readFile(path.join(world.b.vault, "Daily.md"), "utf8")).toBe("from A\n");
    expect(git(world.remote, "show", "main:Daily.md")).toBe("from A");
  });

  test("keep both: this note stays and the other's is saved beside it, with no markers", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: "from B\n" } });
    const { b, remote } = world;

    const result = await resolveConflicts(b.ctx, { "Daily.md": "both" });

    expect(result).toMatchObject({ ok: true, pushed: true });
    const copy = (await readdir(b.vault)).find((name) => name.startsWith("Daily (other computer"));
    expect(copy).toBeDefined();
    expect(await readFile(path.join(b.vault, "Daily.md"), "utf8")).toBe("from B\n");
    expect(await readFile(path.join(b.vault, copy ?? ""), "utf8")).toBe("from A\n");
    expect(git(remote, "ls-tree", "--name-only", "main")).toContain(copy ?? "never");
    for (const name of await readdir(b.vault)) {
      if (name === ".git") continue;
      expect(await readFile(path.join(b.vault, name), "utf8")).not.toContain("<<<<<<<");
    }
  });

  test("a note deleted on the other computer: keep theirs deletes it here", async () => {
    await world.halted({ "Daily.md": { a: null, b: "from B\n" } });
    await resolveConflicts(world.b.ctx, { "Daily.md": "theirs" });
    expect(existsSync(path.join(world.b.vault, "Daily.md"))).toBe(false);
  });

  test("a note deleted here and edited there: keep theirs restores it", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: null } });
    await resolveConflicts(world.b.ctx, { "Daily.md": "theirs" });
    expect(await readFile(path.join(world.b.vault, "Daily.md"), "utf8")).toBe("from A\n");
  });
});
