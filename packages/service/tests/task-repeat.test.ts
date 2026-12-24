import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { hasEnded } from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { queryTasks, rebuildIndex } from "../src/indexer.js";
import { repeatTaskAndIndex } from "../src/operations.js";
import { panelToday } from "../src/panel-today.js";
import { noteVersion } from "../src/vault.js";
import { repeatTask } from "../src/tasks.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-repeat-"));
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

const read = (relative: string) => readFile(path.join(vault, relative), "utf8");
const TASKS = "Coding/Tasks.md";

describe("repeatTask", () => {
  test("sets a rule and a start date on one line and touches no other", async () => {
    await write(TASKS, "# Tasks\n\n- [ ] Water plants ^a1b2c3\n- [ ] Other @2026-03-01 ^d4e5f6\n");
    const result = await repeatTask(vault, { path: TASKS, line: 3, rule: "@every2weeks", date: "2026-03-10" });
    expect(result.written).toBe(true);
    expect(await read(TASKS)).toBe(
      "# Tasks\n\n- [ ] Water plants @every2weeks @2026-03-10 ^a1b2c3\n- [ ] Other @2026-03-01 ^d4e5f6\n",
    );
  });

  test("changes the rule and keeps the time, length and block id", async () => {
    await write(TASKS, "- [ ] 09:30+45m Gym @mon @2026-03-02 ^abc123\n");
    await repeatTask(vault, { path: TASKS, blockId: "abc123", rule: "@mon @wed @fri" });
    expect(await read(TASKS)).toBe("- [ ] 09:30+45m Gym @mon @wed @fri @2026-03-02 ^abc123\n");
  });

  test("a rule of null with a date turns a repeat back into a planned day", async () => {
    await write(TASKS, "- [ ] Gym @mon @2026-03-02\n");
    await repeatTask(vault, { path: TASKS, line: 1, rule: null, date: "2026-03-09" });
    expect(await read(TASKS)).toBe("- [ ] Gym @2026-03-09\n");
  });

  test("stopping writes @until, inclusive, and reopening by editing or deleting it", async () => {
    await write(TASKS, "- [ ] Gym @daily\n");
    await repeatTask(vault, { path: TASKS, line: 1, until: "2026-03-10" });
    expect(await read(TASKS)).toBe("- [ ] Gym @daily @until2026-03-10\n");
    await repeatTask(vault, { path: TASKS, line: 1, until: "2026-04-01" });
    expect(await read(TASKS)).toBe("- [ ] Gym @daily @until2026-04-01\n");
    await repeatTask(vault, { path: TASKS, line: 1, until: null });
    expect(await read(TASKS)).toBe("- [ ] Gym @daily\n");
  });

  test("Remove repeat deletes only the recurrence tokens", async () => {
    await write(TASKS, "- [ ] Gym @mon @wed @2026-03-02 @until2026-06-01 ^abc123\n- [ ] Next @daily\n");
    await repeatTask(vault, { path: TASKS, line: 1, rule: null, until: null });
    expect(await read(TASKS)).toBe("- [ ] Gym @2026-03-02 ^abc123\n- [ ] Next @daily\n");
  });

  test("keeps CRLF line endings", async () => {
    await write(TASKS, "- [ ] One\r\n- [ ] Two\r\n");
    await repeatTask(vault, { path: TASKS, line: 2, rule: "@daily" });
    expect(await read(TASKS)).toBe("- [ ] One\r\n- [ ] Two @daily\r\n");
  });

  test("a line that already says this is not written", async () => {
    await write(TASKS, "- [ ] Gym @daily\n");
    const result = await repeatTask(vault, { path: TASKS, line: 1, rule: "@daily" });
    expect(result.written).toBe(false);
  });

  test("refuses a rule that is not only recurrence tokens, a bad date, an end before the start", async () => {
    await write(TASKS, "- [ ] Gym @weekly @2026-03-02\n");
    await expect(repeatTask(vault, { path: TASKS, line: 1, rule: "hello" })).rejects.toThrow(/not a repeat/);
    await expect(repeatTask(vault, { path: TASKS, line: 1, rule: "@daily @2026-03-02" })).rejects.toThrow(/not a repeat/);
    await expect(repeatTask(vault, { path: TASKS, line: 1, until: "2026-02-30" })).rejects.toThrow(/not a date/);
    await expect(repeatTask(vault, { path: TASKS, line: 1, until: "2026-03-01" })).rejects.toThrow(/before/);
    expect(await read(TASKS)).toBe("- [ ] Gym @weekly @2026-03-02\n");
  });

  test("refuses a line in a Daily Note", async () => {
    await write("Core/Daily/2026-03-02.md", "## Plan\n- [ ] Call Sam @daily ^zzz999\n");
    await expect(repeatTask(vault, { path: "Core/Daily/2026-03-02.md", line: 2, until: "2026-03-09" })).rejects.toThrow(/Daily/);
  });

  test("a stale baseVersion is refused and nothing is written", async () => {
    await write(TASKS, "- [ ] One\n");
    await expect(repeatTask(vault, { path: TASKS, line: 1, rule: "@daily", baseVersion: "0".repeat(32) })).rejects.toThrow(/changed/);
    expect(await read(TASKS)).toBe("- [ ] One\n");
    const text = "- [ ] One\n";
    const ok = await repeatTask(vault, { path: TASKS, line: 1, rule: "@daily", baseVersion: noteVersion(text) });
    expect(ok.written).toBe(true);
  });

  test("a stale line number falls back to the block id", async () => {
    await write(TASKS, "intro\n- [ ] One ^aaa111\n");
    await repeatTask(vault, { path: TASKS, line: 1, blockId: "aaa111", rule: "@daily" });
    expect(await read(TASKS)).toBe("intro\n- [ ] One @daily ^aaa111\n");
  });
});

describe("repeatTaskAndIndex and ended Tasks", () => {
  const context = () => ({ vault, database, onChange: () => undefined }) as never;

  test("reindexes, and an ended rule is visible to the pool and gone from the Today list", async () => {
    await write(TASKS, "- [ ] Gym @daily @2026-03-01 ^aaa111\n");
    await write("Core/Daily/2026-03-20.md", "## Plan\n- [ ] Gym @daily @until2026-03-10 ^aaa111\n- [ ] Plain ^bbb222\n");
    await rebuildIndex(database, vault);

    const result = await repeatTaskAndIndex(context(), { path: TASKS, line: 1, until: "2026-03-10" });
    expect(result.ok).toBe(true);

    const [task] = queryTasks(database, "Coding");
    expect(task?.schedule?.rule?.until).toBe("2026-03-10");
    expect(hasEnded(task?.schedule, "2026-03-20")).toBe(true);
    expect(hasEnded(task?.schedule, "2026-03-10")).toBe(false);
    // The line is still in the vault, untouched apart from the token.
    expect(await read(TASKS)).toBe("- [ ] Gym @daily @2026-03-01 @until2026-03-10 ^aaa111\n");

    // The Today list leaves an ended repeat out; an ordinary line stays.
    const today = panelToday(database, "2026-03-20");
    expect(today.tasks.map((t) => t.text)).toEqual(["Plain"]);

    // Deleting the @until brings the rule back.
    await repeatTaskAndIndex(context(), { path: TASKS, line: 1, until: null });
    const [again] = queryTasks(database, "Coding");
    expect(hasEnded(again?.schedule, "2026-03-20")).toBe(false);
  });

  test("a bad repeat is refused as invalid_repeat", async () => {
    await write(TASKS, "- [ ] One\n");
    await rebuildIndex(database, vault);
    await expect(repeatTaskAndIndex(context(), { path: TASKS, line: 1, rule: "nope" })).rejects.toMatchObject({
      code: "invalid_repeat",
    });
  });
});
