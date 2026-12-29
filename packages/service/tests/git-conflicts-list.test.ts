import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { conflictCopyPath, listConflicts, resolveConflicts } from "../src/git-conflicts.js";
import { makeWorld, type World } from "./git-machines.js";

// ADR-0039. Real git, a real bare remote and two real clones.
setDefaultTimeout(60_000);

let world: World;
beforeEach(async () => {
  world = await makeWorld();
});
afterEach(async () => {
  await world.dispose();
});

describe("listConflicts", () => {
  test("shows what each computer has, with a preview of both", async () => {
    await world.halted({ "Daily.md": { a: "from A\n", b: "from B\n" } });
    expect(await listConflicts(world.b.ctx)).toEqual({
      ok: true,
      conflicts: [
        { path: "Daily.md", hereExists: true, thereExists: true, herePreview: "from B\n", therePreview: "from A\n" },
      ],
    });
  });

  test("says whether a note was deleted on either side", async () => {
    await world.halted({ "Daily.md": { a: null, b: "from B\n" } });
    expect(await listConflicts(world.b.ctx)).toMatchObject({
      ok: true,
      conflicts: [{ path: "Daily.md", hereExists: true, thereExists: false, therePreview: undefined }],
    });
  });

  test("refuses when sync is not halted", async () => {
    expect(await listConflicts(world.a.ctx)).toMatchObject({ ok: false });
    expect((await resolveConflicts(world.a.ctx, { "Daily.md": "mine" })).ok).toBe(false);
  });
});

describe("conflictCopyPath", () => {
  test("sits beside the note, dated, and never takes a name that is in use", async () => {
    const vault = path.join(world.root, "v");
    await mkdir(path.join(vault, "Core", "Daily"), { recursive: true });
    expect(conflictCopyPath(vault, "Core/Daily/2026-12-29.md", "2026-12-30")).toBe(
      "Core/Daily/2026-12-29 (other computer 2026-12-30).md",
    );
    await writeFile(path.join(vault, "Core", "Daily", "2026-12-29 (other computer 2026-12-30).md"), "x");
    expect(conflictCopyPath(vault, "Core/Daily/2026-12-29.md", "2026-12-30")).toBe(
      "Core/Daily/2026-12-29 (other computer 2026-12-30 2).md",
    );
    expect(conflictCopyPath(vault, "Note.md", "2026-12-30")).toBe("Note (other computer 2026-12-30).md");
  });
});
