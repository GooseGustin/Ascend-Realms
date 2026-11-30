import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import {
  countIndexedNotes,
  queryBacklinks,
  queryProjects,
  queryTasks,
  rebuildIndex,
  reindexNote,
  scanVault,
  searchIndexedNotes,
} from "../src/indexer.js";

/**
 * Issue #47: the index must be updated atomically, a rebuild must never leave
 * readers looking at an empty index, a rescan must not re-read files that have
 * not changed, and user search text must never reach FTS5 as syntax.
 */

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-integrity-"));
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

/** Sets a file's mtime well outside the racy window, as an old note would have. */
async function age(relative: string, when: Date): Promise<void> {
  await utimes(path.join(vault, relative), when, when);
}

function failInsertsFor(table: string, notePath: string): void {
  const column = table === "notes" ? "path" : "note_path";
  database.run(
    `CREATE TEMP TRIGGER fail_${table} BEFORE INSERT ON ${table}
       WHEN NEW.${column} = '${notePath}'
       BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
  );
}

function taskTexts(): string[] {
  return queryTasks(database, "Coding").map((task) => task.text);
}

describe("atomic index updates", () => {
  test("a note whose write fails keeps its previous rows", async () => {
    await write("Coding/a.md", "# A\n\n- [ ] First\n- [ ] Second\n");
    await rebuildIndex(database, vault);

    await write("Coding/a.md", "# A revised\n\n- [ ] Changed\n- [ ] Also changed\n- [ ] Third\n");
    // Fails on the third task row, after the note row and two tasks went in.
    database.run(
      `CREATE TEMP TRIGGER fail_third BEFORE INSERT ON tasks
         WHEN NEW.text = 'Third'
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
    );

    await expect(scanVault(database, vault)).rejects.toThrow("injected failure");

    expect(taskTexts()).toEqual(["First", "Second"]);
    const row = database.query("SELECT title FROM notes WHERE path = ?").get("Coding/a.md") as {
      title: string;
    };
    expect(row.title).toBe("A");
  });

  test("reindexNote does not forget a note whose write failed", async () => {
    await write("Coding/a.md", "- [ ] Kept\n");
    await rebuildIndex(database, vault);
    await write("Coding/a.md", "- [ ] Replacement\n");
    failInsertsFor("tasks", "Coding/a.md");

    await expect(reindexNote(database, vault, "Coding/a.md")).rejects.toThrow("injected failure");

    expect(taskTexts()).toEqual(["Kept"]);
  });
});

describe("rebuildIndex", () => {
  test("a rebuild that fails leaves the previous index usable", async () => {
    await write("Coding/a.md", "- [ ] Alpha\n");
    await write("Coding/b.md", "- [ ] Beta\n");
    await rebuildIndex(database, vault);

    await write("Coding/c.md", "- [ ] Gamma\n");
    failInsertsFor("notes", "Coding/c.md");

    await expect(rebuildIndex(database, vault)).rejects.toThrow("injected failure");

    expect(taskTexts()).toEqual(["Alpha", "Beta"]);
    expect(countIndexedNotes(database)).toBe(2);
    expect(searchIndexedNotes(database, "alpha").map((note) => note.path)).toEqual([
      "Coding/a.md",
    ]);
  });

  test("readers never see an empty index while a rebuild runs", async () => {
    for (let index = 0; index < 40; index += 1) {
      await write(`Coding/note-${index}.md`, `- [ ] Task ${index}\n`);
    }
    await rebuildIndex(database, vault);

    let done = false;
    const rebuilding = rebuildIndex(database, vault).finally(() => {
      done = true;
    });
    const observed: number[] = [];
    while (!done) {
      observed.push(queryTasks(database, "Coding").length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await rebuilding;

    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((count) => count === 40)).toBe(true);
  });
});

describe("scanVault", () => {
  test("does not re-read a file whose mtime and size are unchanged and unambiguous", async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000);
    await write("Coding/a.md", "- [ ] aaaa\n");
    await age("Coding/a.md", old);
    await rebuildIndex(database, vault);

    // Same length, same mtime: the only way to see this edit is to read the
    // file, and a scan that skips unchanged files must not.
    await write("Coding/a.md", "- [ ] bbbb\n");
    await age("Coding/a.md", old);
    const result = await scanVault(database, vault);

    expect(result.changed).toBe(0);
    expect(taskTexts()).toEqual(["aaaa"]);
  });

  test("compares the hash when the mtime falls inside the racy window", async () => {
    await write("Coding/a.md", "- [ ] aaaa\n");
    const recent = new Date();
    await age("Coding/a.md", recent);
    await rebuildIndex(database, vault);

    // Indexed in the same tick it was written, so a same-size edit in that tick
    // shares its mtime. The scan has to fall back to the content hash.
    await write("Coding/a.md", "- [ ] bbbb\n");
    await age("Coding/a.md", recent);
    const result = await scanVault(database, vault);

    expect(result.changed).toBe(1);
    expect(taskTexts()).toEqual(["bbbb"]);
  });

  test("counts tasks across changed and unchanged notes", async () => {
    await write("Coding/a.md", "- [ ] One\n- [ ] Two\n");
    await write("Coding/b.md", "- [ ] Three\n");
    await rebuildIndex(database, vault);
    await write("Coding/b.md", "- [ ] Three\n- [ ] Four\n");

    const result = await scanVault(database, vault);

    expect(result.tasks).toBe(4);
    expect(result.notes).toBe(2);
  });

  test("overlapping scans run one after the other", async () => {
    await rebuildIndex(database, vault);
    await write("Coding/new.md", "- [ ] Fresh\n");

    const results = await Promise.all([scanVault(database, vault), scanVault(database, vault)]);

    expect(results.map((result) => result.changed).sort()).toEqual([0, 1]);
    expect(taskTexts()).toEqual(["Fresh"]);
  });

  test("does not rewrite the realms table when no Realm changed", async () => {
    await rebuildIndex(database, vault);
    const before = database.query("SELECT id, updated_at FROM realms ORDER BY id").all();
    await new Promise((resolve) => setTimeout(resolve, 5));

    await scanVault(database, vault);

    expect(database.query("SELECT id, updated_at FROM realms ORDER BY id").all()).toEqual(before);
  });
});

describe("reindexNote", () => {
  test("resolves a link to a note created since the last full scan", async () => {
    await rebuildIndex(database, vault);
    await write("Coding/target.md", "# Target\n");
    await reindexNote(database, vault, "Coding/target.md");

    await write("Coding/source.md", "See [[target]].\n");
    await reindexNote(database, vault, "Coding/source.md");

    expect(queryBacklinks(database, "Coding/target.md")).toEqual(["Coding/source.md"]);
  });
});

describe("search", () => {
  test.each(["c++", "foo-bar", "what?", "x: y", 'say "hi', "AND OR", "NEAR(a b)", "a*b", "(", "^col"])(
    "%p does not throw",
    async (query) => {
      await write("Coding/a.md", "# A\n\nSome text.\n");
      await rebuildIndex(database, vault);

      expect(() => searchIndexedNotes(database, query)).not.toThrow();
    },
  );

  test("finds hyphenated, punctuated and operator-like words", async () => {
    await write("Coding/hyphen.md", "# Hyphen\n\nThe foo-bar module.\n");
    await write("Coding/lang.md", "# Lang\n\nWritten in c++ mostly.\n");
    await write("Coding/question.md", "# Question\n\nwhat is this\n");
    await write("Coding/colon.md", "# Colon\n\nx: yes\n");
    await rebuildIndex(database, vault);

    expect(searchIndexedNotes(database, "foo-bar").map((note) => note.path)).toEqual([
      "Coding/hyphen.md",
    ]);
    expect(searchIndexedNotes(database, "c++").map((note) => note.path)).toContain("Coding/lang.md");
    expect(searchIndexedNotes(database, "what?").map((note) => note.path)).toEqual([
      "Coding/question.md",
    ]);
    expect(searchIndexedNotes(database, "x: y").map((note) => note.path)).toEqual([
      "Coding/colon.md",
    ]);
  });

  test("still matches a word prefix", async () => {
    await write("Coding/deploy.md", "# Deploy\n\nrollback steps\n");
    await rebuildIndex(database, vault);

    expect(searchIndexedNotes(database, "roll").map((note) => note.path)).toEqual([
      "Coding/deploy.md",
    ]);
  });
});

describe("Realm filter", () => {
  test("treats _ and % in a Realm name literally", async () => {
    await write("My_Realm/.realm.md", "---\nrealm: My_Realm\n---\n");
    await write("MyXRealm/.realm.md", "---\nrealm: MyXRealm\n---\n");
    await write("My_Realm/a.md", "- [ ] Mine\n");
    await write("MyXRealm/a.md", "- [ ] Not mine\n");
    await rebuildIndex(database, vault);

    expect(queryTasks(database, "My_Realm").map((task) => task.text)).toEqual(["Mine"]);
  });

  test("is case-sensitive", async () => {
    await write("Coding/a.md", "- [ ] Mine\n");
    await rebuildIndex(database, vault);

    expect(queryTasks(database, "coding")).toEqual([]);
    expect(queryTasks(database, "Coding").map((task) => task.text)).toEqual(["Mine"]);
  });

  test("project rollups do not leak across similarly named Realms", async () => {
    await write("A_b/.realm.md", "---\nrealm: A_b\n---\n");
    await write("Axb/.realm.md", "---\nrealm: Axb\n---\n");
    await write("A_b/Projects/p/index.md", "- [ ] One\n");
    await write("Axb/Projects/q/index.md", "- [ ] Two\n");
    await rebuildIndex(database, vault);

    expect(queryProjects(database, "A_b").map((project) => project.name)).toEqual(["p"]);
  });
});
