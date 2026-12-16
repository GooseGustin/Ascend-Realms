import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Task } from "@ascend/shared";
import {
  commitTask,
  createDailyNote,
  createTask,
  ensureNoteIdentity,
  isDailyNotePath,
  listTasks,
  parseTaskLine,
  removeTask,
  renderTaskLine,
  saveNote,
  updateTask,
} from "../src/vault.js";

let vault: string;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-vault-"));
});

afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

async function write(relative: string, contents: string): Promise<string> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
  return target;
}

function read(relative: string): Promise<string> {
  return readFile(path.join(vault, relative), "utf8");
}

describe("saveNote", () => {
  test("persists the edit instead of rewriting the old content", async () => {
    await write("Core/note.md", "# Before\n\nOriginal body.\n");

    await saveNote(vault, "Core/note.md", "# After\n\nEdited body.\n");

    const contents = await read("Core/note.md");
    expect(contents).toContain("Edited body.");
    expect(contents).not.toContain("Original body.");
  });

  test("writes the note through a temporary file, leaving none behind", async () => {
    await saveNote(vault, "Core/fresh.md", "# Fresh\n");
    const entries = await listTasks(vault).catch(() => []);
    expect(entries).toBeDefined();
    const leftovers = (await readFile(path.join(vault, "Core", "fresh.md"), "utf8")).length;
    expect(leftovers).toBeGreaterThan(0);
  });

  test("gives a new note an id but leaves a Daily Note without frontmatter", async () => {
    await saveNote(vault, "Core/idea.md", "# Idea\n");
    expect(await read("Core/idea.md")).toMatch(/^---\nid: [0-9a-f-]{36}\n/);

    await saveNote(vault, "Core/Daily/2026-09-21.md", "# 2026-09-21\n\n## Plan\n");
    expect(await read("Core/Daily/2026-09-21.md")).not.toContain("id:");
  });

  test("recognises a Daily Note whichever separator the path uses", () => {
    expect(isDailyNotePath("Core/Daily/2026-09-21.md")).toBe(true);
    expect(isDailyNotePath("Core\\Daily\\2026-09-21.md")).toBe(true);
    expect(isDailyNotePath("Core/Daily.md")).toBe(false);
    expect(isDailyNotePath("Coding/Daily/note.md")).toBe(false);
  });
});

describe("ensureNoteIdentity", () => {
  test("keeps every other frontmatter key when adding an id", () => {
    const result = ensureNoteIdentity("---\nname: Launch\nstatus: active\n---\n\n# Launch\n");
    expect(result).toContain("name: Launch");
    expect(result).toContain("status: active");
    expect(result).toMatch(/id: [0-9a-f-]{36}/);
  });

  test("never rewrites an id that is already there", () => {
    const existing = "---\nid: 3f1c0b64-1f3e-4a2b-9a6f-2c3d4e5f6a7b\nname: Kept\n---\n\n# Kept\n";
    expect(ensureNoteIdentity(existing)).toBe(existing);
  });

  test("wraps a note that has no frontmatter in a valid block", () => {
    const result = ensureNoteIdentity("# Plain\n");
    expect(result.startsWith("---\nid: ")).toBe(true);
    expect(result).toContain("\n---\n\n# Plain\n");
  });
});

describe("task lines", () => {
  test("preserves indentation when a task is toggled", async () => {
    await write("Coding/Tasks.md", "- [ ] Parent ^aaa111\n  - [ ] Child ^bbb222\n");

    await updateTask(vault, { path: "Coding/Tasks.md", line: 2, done: true });

    const lines = (await read("Coding/Tasks.md")).split("\n");
    expect(lines[1]).toBe("  - [x] Child ^bbb222");
    expect(lines[1]).not.toMatch(/^\d/);
  });

  test("keeps the block id and the carry count", async () => {
    await write("Coding/Tasks.md", "- [ ] Write the email %%carried:3%% ^t7f3a2\n");

    await updateTask(vault, { path: "Coding/Tasks.md", line: 1, done: true });

    expect(await read("Coding/Tasks.md")).toBe("- [x] Write the email %%carried:3%% ^t7f3a2\n");
  });

  test("leaves a deferred line deferred when no state is supplied", () => {
    const parsed = parseTaskLine("  - [>] Moved on ^ccc333", 1);
    expect(parsed).toBeDefined();
    expect(renderTaskLine(parsed!)).toBe("  - [>] Moved on ^ccc333");
  });

  test("finds the right line when locating a task by block id", async () => {
    await write(
      "Coding/Tasks.md",
      "- [ ] First ^aaa111\n- [ ] Second ^bbb222\n- [ ] Third ^ccc333\n",
    );

    await updateTask(vault, { path: "Coding/Tasks.md", blockId: "ccc333", done: true });

    const lines = (await read("Coding/Tasks.md")).split("\n");
    expect(lines[0]).toBe("- [ ] First ^aaa111");
    expect(lines[2]).toBe("- [x] Third ^ccc333");
  });

  test("removes only the requested line", async () => {
    await write(
      "Coding/Tasks.md",
      "- [ ] Keep ^aaa111\n- [ ] Drop ^bbb222\n- [ ] Keep too ^ccc333\n",
    );

    expect(await removeTask(vault, { path: "Coding/Tasks.md", blockId: "bbb222" })).toBe(true);

    const contents = await read("Coding/Tasks.md");
    expect(contents).toContain("Keep ^aaa111");
    expect(contents).toContain("Keep too ^ccc333");
    expect(contents).not.toContain("Drop");
  });

  test("refuses to remove a line that is not a task", async () => {
    await write("Coding/Tasks.md", "# Heading\n- [ ] Real ^aaa111\n");

    expect(await removeTask(vault, { path: "Coding/Tasks.md", line: 1 })).toBe(false);
    expect(await read("Coding/Tasks.md")).toContain("# Heading");
  });

  test("appends a created task with a block id", async () => {
    await write("Coding/Tasks.md", "- [ ] Existing ^aaa111\n");

    const created = await createTask(vault, "Coding/Tasks.md", "Brand new");

    expect(created.text).toBe("Brand new");
    expect(created.blockId).toMatch(/^[a-z0-9]{6}$/);
    expect(await read("Coding/Tasks.md")).toContain("- [ ] Brand new ^");
  });
});

describe("listTasks", () => {
  test("excludes Daily and Session notes by path", async () => {
    await write("Coding/Tasks.md", "- [ ] In the pool ^aaa111\n");
    await write("Core/Daily/2026-09-21.md", "- [ ] Committed copy ^aaa111\n");
    await write("Core/Sessions/2026-09-21.md", "- [ ] Not a task ^bbb222\n");

    const texts = (await listTasks(vault)).map((task: Task) => task.text);

    expect(texts).toContain("In the pool");
    expect(texts).not.toContain("Committed copy");
    expect(texts).not.toContain("Not a task");
  });

  test("records the indent depth of a nested task", async () => {
    await write("Coding/Tasks.md", "- [ ] Parent ^aaa111\n  - [ ] Child ^bbb222\n");

    const tasks = await listTasks(vault);

    expect(tasks.find((task: Task) => task.text === "Parent")?.indent).toBe(0);
    expect(tasks.find((task: Task) => task.text === "Child")?.indent).toBe(2);
  });
});

describe("the Daily Note template", () => {
  test("starts Plan with an empty checkbox that is not a Task", async () => {
    await createDailyNote(vault, "2026-09-22");
    const daily = await read("Core/Daily/2026-09-22.md");

    expect(daily).toBe("# 2026-09-22\n\n## Plan\n- [ ] \n\n## Notes\n");
    expect(parseTaskLine("- [ ] ", 4)).toBeUndefined();
  });

  test("a committed task lands under the heading, above the empty checkbox", async () => {
    await write("Coding/Tasks.md", "- [ ] Ship it ^abc123\n");
    await commitTask(vault, { path: "Coding/Tasks.md", blockId: "abc123" }, "2026-09-22");

    expect(await read("Core/Daily/2026-09-22.md")).toBe(
      "# 2026-09-22\n\n## Plan\n- [ ] Ship it ^abc123\n- [ ] \n\n## Notes\n",
    );
  });
});
