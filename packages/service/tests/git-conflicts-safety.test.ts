import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveConflicts } from "../src/git-conflicts.js";
import { git, makeWorld, type World } from "./git-machines.js";

// ADR-0039: what a resolution must never do, and what it must still carry along.
setDefaultTimeout(60_000);

let world: World;
beforeEach(async () => {
  world = await makeWorld();
});
afterEach(async () => {
  await world.dispose();
});

describe("resolveConflicts: safety", () => {
  test("a note both computers added is resolved like any other", async () => {
    await world.halted({ "New.md": { a: "new A\n", b: "new B\n" } });
    expect(await resolveConflicts(world.b.ctx, { "New.md": "both" })).toMatchObject({ ok: true });
    expect(await readFile(path.join(world.b.vault, "New.md"), "utf8")).toBe("new B\n");
    expect((await readdir(world.b.vault)).some((name) => name.startsWith("New (other computer"))).toBe(true);
  });

  test("notes that did not conflict still arrive from the other computer", async () => {
    await world.halted({
      "Daily.md": { a: "from A\n", b: "from B\n" },
      "Other.md": { a: "other from A\n" },
    });
    await resolveConflicts(world.b.ctx, { "Daily.md": "mine" });
    expect(await readFile(path.join(world.b.vault, "Other.md"), "utf8")).toBe("other from A\n");
  });

  test("applies nothing unless every conflicted note has a choice", async () => {
    await world.halted({
      "Daily.md": { a: "from A\n", b: "from B\n" },
      "Other.md": { a: "other from A\n", b: "other from B\n" },
    });
    const { b } = world;
    const head = git(b.vault, "rev-parse", "HEAD");

    const result = await resolveConflicts(b.ctx, { "Daily.md": "mine" });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("Other.md");
    expect(git(b.vault, "rev-parse", "HEAD")).toBe(head);
    expect(b.ctx.phase).toBe("halted");
    expect((await resolveConflicts(b.ctx, { "Daily.md": "mine", "Other.md": "nonsense" })).ok).toBe(false);
    expect((await resolveConflicts(b.ctx, { "Daily.md": "mine", "Other.md": "mine", "../x": "mine" })).ok).toBe(false);
    expect(b.ctx.phase).toBe("halted");
  });

  test("edits made after the halt are saved first and kept", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: "from B\n" } });
    const { b } = world;
    await writeFile(path.join(b.vault, "Later.md"), "written after the halt\n");

    await resolveConflicts(b.ctx, { "Daily.md": "mine" });

    expect(await readFile(path.join(b.vault, "Later.md"), "utf8")).toBe("written after the halt\n");
    expect(git(b.vault, "status", "--porcelain")).toBe("");
  });

  test("the other computer then pulls the resolution cleanly", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: "from B\n" } });
    await resolveConflicts(world.b.ctx, { "Daily.md": "both" });

    git(world.a.vault, "pull", "--rebase", "origin", "HEAD");

    expect(await readFile(path.join(world.a.vault, "Daily.md"), "utf8")).toBe("from B\n");
    expect((await readdir(world.a.vault)).some((name) => name.startsWith("Daily (other computer"))).toBe(true);
  });
});
