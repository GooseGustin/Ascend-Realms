import { afterEach, beforeEach, describe, expect, test, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import {
  queryCommittedBlockIds,
  queryDailyTasks,
  queryPreviousDailyDate,
  queryTasks,
  rebuildIndex,
} from "../src/indexer.js";
import { commitTask } from "../src/vault.js";
import {
  applyCompletion,
  carryTask,
  completeTask,
  deferTask,
  hasOpenChildren,
  isRepeating,
} from "../src/tasks.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-tasks-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await write("Core/.realm.md", "---\nrealm: Core\nkind: core\n---\n");
  await write("Coding/.realm.md", "---\nrealm: Coding\nkind: realm\n---\n");
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function read(relative: string): Promise<string> {
  return readFile(path.join(vault, relative), "utf8");
}

describe("subtask cascade", () => {
  const NESTED = [
    "- [ ] Write the launch email ^t7f3a2",
    "  - [ ] Draft the subject line ^a1b2c3",
    "  - [ ] Get approval ^d4e5f6",
    "  - [ ] Send ^g7h8i9",
  ];

  test("ticking the parent ticks every child", () => {
    const result = applyCompletion(NESTED, 0, true);
    expect(result.lines.every((line) => line.includes("[x]"))).toBe(true);
    expect(result.changed).toBe(4);
  });

  test("un-ticking the parent frees the children again", () => {
    const done = applyCompletion(NESTED, 0, true).lines;
    const result = applyCompletion(done, 0, false);
    expect(result.lines.every((line) => line.includes("[ ]"))).toBe(true);
  });

  test("ticking the last child ticks the parent", () => {
    let lines = applyCompletion(NESTED, 1, true).lines;
    lines = applyCompletion(lines, 2, true).lines;
    expect(lines[0]).toContain("[ ]");

    lines = applyCompletion(lines, 3, true).lines;
    expect(lines[0]).toContain("[x]");
  });

  test("un-ticking one child reopens the parent", () => {
    const all = applyCompletion(NESTED, 0, true).lines;
    const result = applyCompletion(all, 2, false);
    expect(result.lines[0]).toContain("[ ]");
    expect(result.lines[1]).toContain("[x]");
  });

  test("cascades through three levels", () => {
    const deep = ["- [ ] Top ^aaa111", "  - [ ] Middle ^bbb222", "    - [ ] Leaf ^ccc333"];
    const result = applyCompletion(deep, 2, true);
    expect(result.lines[1]).toContain("[x]");
    expect(result.lines[0]).toContain("[x]");
  });

  test("leaves a sibling task alone", () => {
    const withSibling = [...NESTED, "- [ ] Unrelated ^zzz999"];
    const result = applyCompletion(withSibling, 0, true);
    expect(result.lines[4]).toContain("[ ] Unrelated");
  });

  test("keeps block ids and carry counts on every line it rewrites", () => {
    const carried = ["- [ ] Parent %%carried:2%% ^t7f3a2", "  - [ ] Child ^a1b2c3"];
    const result = applyCompletion(carried, 0, true);
    expect(result.lines[0]).toBe("- [x] Parent %%carried:2%% ^t7f3a2");
    expect(result.lines[1]).toBe("  - [x] Child ^a1b2c3");
  });
});

describe("hasOpenChildren", () => {
  test("blocks committing a parent whose children are unfinished", () => {
    const lines = ["- [ ] Parent ^aaa111", "  - [ ] Child ^bbb222"];
    expect(hasOpenChildren(lines, 0)).toBe(true);
  });

  test("allows it once they are all done", () => {
    const lines = ["- [ ] Parent ^aaa111", "  - [x] Child ^bbb222"];
    expect(hasOpenChildren(lines, 0)).toBe(false);
  });

  test("a task with no children never blocks", () => {
    expect(hasOpenChildren(["- [ ] Alone ^aaa111"], 0)).toBe(false);
  });
});

describe("completeTask across both copies", () => {
  beforeEach(async () => {
    await write("Coding/Tasks.md", "- [ ] Ship the thing ^t7f3a2\n");
    await write(
      "Core/Daily/2026-09-22.md",
      "# 2026-09-22\n\n## Plan\n- [ ] Ship the thing ^t7f3a2\n",
    );
    await rebuildIndex(database, vault);
  });

  test("ticking the source ticks the Daily copy", async () => {
    const result = await completeTask(database, vault, {
      path: "Coding/Tasks.md",
      blockId: "t7f3a2",
      done: true,
    });

    expect(result.written).toEqual(["Coding/Tasks.md", "Core/Daily/2026-09-22.md"]);
    expect(await read("Coding/Tasks.md")).toContain("- [x] Ship the thing");
    expect(await read("Core/Daily/2026-09-22.md")).toContain("- [x] Ship the thing");
  });

  test("ticking the Daily copy ticks the source", async () => {
    await completeTask(database, vault, {
      path: "Core/Daily/2026-09-22.md",
      blockId: "t7f3a2",
      done: true,
    });

    expect(await read("Coding/Tasks.md")).toContain("- [x] Ship the thing");
    expect(await read("Core/Daily/2026-09-22.md")).toContain("- [x] Ship the thing");
  });

  test("un-ticking propagates too", async () => {
    await completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "t7f3a2", done: true });
    await completeTask(database, vault, {
      path: "Coding/Tasks.md",
      blockId: "t7f3a2",
      done: false,
    });

    expect(await read("Coding/Tasks.md")).toContain("- [ ] Ship the thing");
    expect(await read("Core/Daily/2026-09-22.md")).toContain("- [ ] Ship the thing");
  });

  test("leaves the Daily Note's other lines untouched", async () => {
    await completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "t7f3a2", done: true });

    const daily = await read("Core/Daily/2026-09-22.md");
    expect(daily).toContain("# 2026-09-22");
    expect(daily).toContain("## Plan");
  });

  test("a task with no twin writes one file", async () => {
    await write("Coding/solo.md", "- [ ] On its own ^zzz999\n");
    await rebuildIndex(database, vault);

    const result = await completeTask(database, vault, {
      path: "Coding/solo.md",
      blockId: "zzz999",
      done: true,
    });

    expect(result.written).toEqual(["Coding/solo.md"]);
  });

  test("restores the first file when the second write fails", async () => {
    const before = await read("Coding/Tasks.md");
    // The index still points at the Daily Note, but it is gone from disk, so
    // reading it throws part-way through — the case the rollback exists for.
    await rm(path.join(vault, "Core", "Daily", "2026-09-22.md"));

    await expect(
      completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "t7f3a2", done: true }),
    ).rejects.toThrow();

    expect(await read("Coding/Tasks.md")).toBe(before);
  });

  test("does nothing when the task cannot be found", async () => {
    const result = await completeTask(database, vault, {
      path: "Coding/Tasks.md",
      blockId: "nope11",
      done: true,
    });
    expect(result).toEqual({ written: [], changed: 0 });
  });
});

describe("repeating tasks", () => {
  test("recognises a recurrence token at the end of the line", () => {
    expect(isRepeating("Stand-up @daily")).toBe(true);
    expect(isRepeating("Review the week @weekly @2026-12-21")).toBe(true);
    expect(isRepeating("Gym @mon @wed")).toBe(true);
  });

  test("the old #daily and #weekly tags no longer mean anything", () => {
    expect(isRepeating("Stand-up #daily")).toBe(false);
    expect(isRepeating("Review #weekly %%days:mon%%")).toBe(false);
  });

  test("a planned day or an unknown @word is not a repeat", () => {
    expect(isRepeating("Pay rent @2026-12-21")).toBe(false);
    expect(isRepeating("Call @bob")).toBe(false);
  });
});

describe("repeating tasks stay in the pool", () => {
  const DATE = "2026-09-22";
  const DAILY = `Core/Daily/${DATE}.md`;

  beforeEach(async () => {
    await write("Coding/Tasks.md", "- [ ] Stretch @daily\n- [ ] Ship the thing ^t7f3a2\n");
    await rebuildIndex(database, vault);
  });

  async function commit(line: number): Promise<void> {
    await commitTask(vault, { path: "Coding/Tasks.md", line }, DATE);
    await rebuildIndex(database, vault);
  }

  function dailyLines(content: string, needle: string): string[] {
    return content.split("\n").filter((line) => line.includes(needle));
  }

  test("committing an @daily line leaves it open in the pool", async () => {
    await commit(1);
    const pool = queryTasks(database, "Coding").filter((task) => task.text.includes("Stretch"));
    expect(pool).toHaveLength(1);
    expect(pool[0]?.done).toBe(false);
  });

  test("the Daily copy drops @date and keeps the recurrence tokens", async () => {
    await write("Coding/Tasks.md", "- [ ] Water plants @weekly @2026-09-15 @until2026-12-31\n");
    await rebuildIndex(database, vault);
    await commit(1);
    const copy = dailyLines(await read(DAILY), "Water plants")[0] ?? "";
    expect(copy).toMatch(/^- \[ \] Water plants @weekly @until2026-12-31 \^[a-z0-9]{6}$/);
    // The source keeps its anchor.
    expect(await read("Coding/Tasks.md")).toContain("@weekly @2026-09-15 @until2026-12-31");
  });

  test("a one-off planned task commits without its date", async () => {
    await write("Coding/Tasks.md", "- [ ] File taxes @2026-09-22\n");
    await rebuildIndex(database, vault);
    await commit(1);
    expect(await read(DAILY)).toMatch(/- \[ \] File taxes \^[a-z0-9]{6}\n/);
  });

  test("a repeat with no @date anchors on the Daily Note it was first committed to", async () => {
    await write("Coding/Tasks.md", "- [ ] Water plants @weekly\n");
    await rebuildIndex(database, vault);
    const before = queryTasks(database, "Coding")[0];
    expect(before?.schedule?.needsStart).toBe(true);
    await commit(1);
    const after = queryTasks(database, "Coding")[0];
    expect(after?.schedule?.needsStart).toBe(false);
    expect(after?.schedule?.rule?.anchor).toBe(DATE);
  });

  test("a source line without a block id is stamped, and the copy shares it", async () => {
    await commit(1);
    const source = await read("Coding/Tasks.md");
    const id = source.match(/Stretch @daily \^([a-z0-9]{6})/)?.[1];
    expect(id).toBeDefined();
    expect(await read(DAILY)).toContain(`- [ ] Stretch @daily ^${id}`);
    expect(queryCommittedBlockIds(database, DATE)).toContain(id ?? "");
  });

  test("committing it twice in one day gives two Daily lines sharing one block id", async () => {
    await commit(1);
    await commit(1);
    const copies = dailyLines(await read(DAILY), "Stretch");
    expect(copies).toHaveLength(2);
    expect(new Set(copies.map((line) => line.match(/\^([a-z0-9]{6})/)?.[1])).size).toBe(1);
  });

  test("an ordinary task committed twice is planned once", async () => {
    await commit(2);
    await commit(2);
    expect(dailyLines(await read(DAILY), "Ship the thing")).toHaveLength(1);
  });

  test("completing one copy completes today's instance once and leaves the rule open", async () => {
    await commit(1);
    await commit(1);
    const id = (await read("Coding/Tasks.md")).match(/\^([a-z0-9]{6})/)?.[1] ?? "";
    const first = (await read(DAILY)).split("\n").findIndex((line) => line.includes("Stretch")) + 1;

    const result = await completeTask(database, vault, { path: DAILY, line: first, done: true });
    expect(result.written).toEqual([DAILY]);
    expect(result.changed).toBe(2);
    expect(dailyLines(await read(DAILY), "Stretch")).toEqual([
      `- [x] Stretch @daily ^${id}`,
      `- [x] Stretch @daily ^${id}`,
    ]);
    // The source is a standing rule; ticking today's copy must not retire it.
    expect(await read("Coding/Tasks.md")).toContain(`- [ ] Stretch @daily ^${id}`);

    // A second tick of the other copy is a no-op, not a toggle back.
    await rebuildIndex(database, vault);
    const again = await completeTask(database, vault, { path: DAILY, line: first + 1, done: true });
    expect(again.changed).toBe(0);
    expect(dailyLines(await read(DAILY), "[x] Stretch")).toHaveLength(2);
  });

  test("an ordinary task still writes back to both copies", async () => {
    await commit(2);
    const result = await completeTask(database, vault, {
      path: "Coding/Tasks.md",
      blockId: "t7f3a2",
      done: true,
    });
    expect(result.written).toEqual(["Coding/Tasks.md", DAILY]);
    expect(await read(DAILY)).toContain("- [x] Ship the thing ^t7f3a2");
  });
});

describe("defer and carry", () => {
  beforeEach(async () => {
    await write(
      "Core/Daily/2026-09-21.md",
      "# 2026-09-21\n\n## Plan\n- [ ] 09:30 Call the landlord ^y1y1y1\n- [ ] Finish the deck %%carried:2%% ^y2y2y2\n",
    );
    await rebuildIndex(database, vault);
  });

  test("defer marks the line [>] rather than leaving it open", async () => {
    expect(await deferTask(vault, { path: "Core/Daily/2026-09-21.md", blockId: "y1y1y1" })).toBe(
      true,
    );
    expect(await read("Core/Daily/2026-09-21.md")).toContain(
      "- [>] 09:30 Call the landlord ^y1y1y1",
    );
  });

  test("carry copies the line into today and defers yesterday's", async () => {
    const result = await carryTask(
      vault,
      { path: "Core/Daily/2026-09-21.md", blockId: "y2y2y2" },
      "2026-09-22",
    );

    expect(result.carried).toBe(3);
    expect(await read("Core/Daily/2026-09-21.md")).toContain("- [>] Finish the deck");
    const today = await read("Core/Daily/2026-09-22.md");
    expect(today).toContain("- [ ] Finish the deck %%carried:3%% ^y2y2y2");
  });

  test("a carried line starts its count at one", async () => {
    await carryTask(vault, { path: "Core/Daily/2026-09-21.md", blockId: "y1y1y1" }, "2026-09-22");
    expect(await read("Core/Daily/2026-09-22.md")).toContain("%%carried:1%%");
  });

  test("a carried line arrives untimed", async () => {
    await carryTask(vault, { path: "Core/Daily/2026-09-21.md", blockId: "y1y1y1" }, "2026-09-22");

    const today = await read("Core/Daily/2026-09-22.md");
    expect(today).toContain("Call the landlord");
    expect(today).not.toContain("09:30");
  });

  test("a carried line drops an @HHMM time as surely as an HH:MM one", async () => {
    await write(
      "Core/Daily/2026-09-21.md",
      "# 2026-09-21\n\n## Plan\n- [ ] @1430 Call the bank ^y3y3y3\n",
    );
    await rebuildIndex(database, vault);
    await carryTask(vault, { path: "Core/Daily/2026-09-21.md", blockId: "y3y3y3" }, "2026-09-22");

    const today = await read("Core/Daily/2026-09-22.md");
    expect(today).toContain("- [ ] Call the bank %%carried:1%% ^y3y3y3");
    expect(today).not.toContain("1430");
  });

  test("the carried copy lands under ## Plan", async () => {
    await carryTask(vault, { path: "Core/Daily/2026-09-21.md", blockId: "y2y2y2" }, "2026-09-22");

    const lines = (await read("Core/Daily/2026-09-22.md")).split("\n");
    const plan = lines.indexOf("## Plan");
    expect(lines[plan + 1]).toContain("Finish the deck");
  });
});

describe("Yesterday's Review excludes repeating work", () => {
  test("an @daily line is not offered as carry-over", async () => {
    await write(
      "Core/Daily/2026-09-21.md",
      "## Plan\n- [ ] Stand-up @daily ^r1r1r1\n- [ ] Real leftover ^r2r2r2\n",
    );
    await rebuildIndex(database, vault);

    const texts = queryDailyTasks(database, "2026-09-21").map((task) => task.text);

    expect(texts).toEqual(["Real leftover"]);
  });
});

describe("task parsing", () => {
  it("should parse a zero-indentation task", async () => {
    await write("Core/Tasks.md", "- [ ] A task");
    await rebuildIndex(database, vault);
    const tasks = queryTasks(database, "Core");
    expect(tasks.length).toBe(1);
    expect(tasks[0]?.text).toBe("A task");
  });

  it("should normalize indentation", async () => {
    await write("Core/Tasks.md", "- [ ] A task\n  - [ ] A subtask\n    - [ ] A sub-subtask");
    await rebuildIndex(database, vault);
    const tasks = queryTasks(database, "Core");
    expect(tasks.length).toBe(3);
    expect(tasks[0]?.indent).toBe(0);
    expect(tasks[1]?.indent).toBe(2);
    expect(tasks[2]?.indent).toBe(4);
  });

  it("should generate deterministic IDs", async () => {
    await write("Core/Tasks.md", "- [ ] A task");
    await rebuildIndex(database, vault);
    const tasks1 = queryTasks(database, "Core");
    await rebuildIndex(database, vault);
    const tasks2 = queryTasks(database, "Core");
    expect(tasks1.length).toBe(1);
    expect(tasks1[0]?.id).toBe(tasks2[0]?.id);
  });

  it("should link parent and child tasks", async () => {
    await write("Core/Tasks.md", "- [ ] A task\n  - [ ] A subtask");
    await rebuildIndex(database, vault);
    const tasks = queryTasks(database, "Core");
    expect(tasks.length).toBe(2);
    expect(tasks[1]?.parentId).toBe(tasks[0]?.id);
  });
});

describe("Yesterday's Review reviews the last day there was a Daily Note", () => {
  test("Monday reviews Friday when the weekend has no Daily Notes", async () => {
    await write("Core/Daily/2026-09-17.md", "## Plan\n- [ ] Older\n");
    await write("Core/Daily/2026-09-18.md", "## Plan\n- [ ] Friday leftover\n");
    await write("Core/Daily/2026-09-21.md", "## Plan\n");
    await rebuildIndex(database, vault);

    expect(queryPreviousDailyDate(database, "2026-09-21")).toBe("2026-09-18");
  });

  test("is null before the first Daily Note, and ignores notes that are not dated", async () => {
    await write("Core/Daily/Template.md", "## Plan\n");
    await write("Core/Daily/2026-09-21.md", "## Plan\n");
    await rebuildIndex(database, vault);

    expect(queryPreviousDailyDate(database, "2026-09-21")).toBeNull();
  });
});
