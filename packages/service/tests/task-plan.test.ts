import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex } from "../src/indexer.js";
import { planTaskAndIndex } from "../src/operations.js";
import { noteVersion } from "../src/vault.js";
import { planTask } from "../src/tasks.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-plan-"));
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

describe("planTask", () => {
  test("sets the planned day and touches no other line", async () => {
    const before = "# Tasks\n\n- [ ] Write the email ^a1b2c3\n- [ ] Other thing @2026-03-01 ^d4e5f6\n";
    await write("Coding/Tasks.md", before);
    const result = await planTask(vault, { path: "Coding/Tasks.md", line: 3, date: "2026-03-09" });
    expect(result.written).toBe(true);
    expect(await read("Coding/Tasks.md")).toBe(
      "# Tasks\n\n- [ ] Write the email @2026-03-09 ^a1b2c3\n- [ ] Other thing @2026-03-01 ^d4e5f6\n",
    );
  });

  test("moves an existing date and keeps the time, length and block id", async () => {
    await write("Coding/Tasks.md", "- [ ] 09:30+45m Standup @2026-03-02 ^abc123\n");
    await planTask(vault, { path: "Coding/Tasks.md", blockId: "abc123", date: "2026-03-05" });
    expect(await read("Coding/Tasks.md")).toBe("- [ ] 09:30+45m Standup @2026-03-05 ^abc123\n");
  });

  test("keeps CRLF line endings", async () => {
    await write("Coding/Tasks.md", "- [ ] One\r\n- [ ] Two\r\n");
    await planTask(vault, { path: "Coding/Tasks.md", line: 2, date: "2026-03-09" });
    expect(await read("Coding/Tasks.md")).toBe("- [ ] One\r\n- [ ] Two @2026-03-09\r\n");
  });

  test("refuses a repeating Task", async () => {
    await write("Coding/Tasks.md", "- [ ] Stretch @mon @wed ^aaa111\n");
    await expect(planTask(vault, { path: "Coding/Tasks.md", line: 1, date: "2026-03-09" })).rejects.toThrow(
      /repeat/i,
    );
    expect(await read("Coding/Tasks.md")).toBe("- [ ] Stretch @mon @wed ^aaa111\n");
  });

  test("refuses a line in a Daily Note", async () => {
    await write("Core/Daily/2026-03-02.md", "## Plan\n- [ ] Call Sam ^zzz999\n");
    await expect(planTask(vault, { path: "Core/Daily/2026-03-02.md", line: 2, date: "2026-03-09" })).rejects.toThrow(
      /Daily/,
    );
  });

  test("refuses a date that is not a date", async () => {
    await write("Coding/Tasks.md", "- [ ] One\n");
    await expect(planTask(vault, { path: "Coding/Tasks.md", line: 1, date: "2026-02-30" })).rejects.toThrow();
  });

  test("a stale line number falls back to the block id", async () => {
    await write("Coding/Tasks.md", "intro\n- [ ] One ^aaa111\n");
    await planTask(vault, { path: "Coding/Tasks.md", line: 1, blockId: "aaa111", date: "2026-03-09" });
    expect(await read("Coding/Tasks.md")).toBe("intro\n- [ ] One @2026-03-09 ^aaa111\n");
  });

  test("a line that is not a Task is not written", async () => {
    await write("Coding/Tasks.md", "intro\n- [ ] One\n");
    const result = await planTask(vault, { path: "Coding/Tasks.md", line: 1, date: "2026-03-09" });
    expect(result.written).toBe(false);
    expect(await read("Coding/Tasks.md")).toBe("intro\n- [ ] One\n");
  });

  test("a baseVersion that no longer matches is refused and nothing is written", async () => {
    await write("Coding/Tasks.md", "- [ ] One\n");
    await expect(
      planTask(vault, { path: "Coding/Tasks.md", line: 1, date: "2026-03-09", baseVersion: "0".repeat(32) }),
    ).rejects.toThrow(/changed/);
    expect(await read("Coding/Tasks.md")).toBe("- [ ] One\n");
  });

  test("a matching baseVersion is accepted", async () => {
    const text = "- [ ] One\n";
    await write("Coding/Tasks.md", text);
    const result = await planTask(vault, {
      path: "Coding/Tasks.md",
      line: 1,
      date: "2026-03-09",
      baseVersion: noteVersion(text),
    });
    expect(result.written).toBe(true);
  });
});

describe("planTaskAndIndex", () => {
  test("reindexes the note and reports the change", async () => {
    await write("Coding/Tasks.md", "- [ ] One ^aaa111\n");
    await rebuildIndex(database, vault);
    const changed: string[][] = [];
    const context = { vault, database, onChange: (paths: string[]) => changed.push(paths) } as never;
    const result = await planTaskAndIndex(context, { path: "Coding/Tasks.md", line: 1, date: "2026-03-09" });
    expect(result.ok).toBe(true);
    expect(changed).toEqual([["Coding/Tasks.md"]]);
    const row = database.query("SELECT text FROM tasks WHERE note_path = ?").get("Coding/Tasks.md") as { text: string };
    expect(row.text).toContain("@2026-03-09");
  });
});
