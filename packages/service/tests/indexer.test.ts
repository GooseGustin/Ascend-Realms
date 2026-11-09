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
  queryRealms,
  queryTasks,
  queryTasksByBlockId,
  rebuildIndex,
  reindexNote,
  scanVault,
  searchIndexedNotes,
} from "../src/indexer.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const REALM_CONFIG = "---\nrealm: Coding\nkind: realm\n---\n\n# Coding\n";
const CORE_CONFIG = "---\nrealm: Core\nkind: core\n---\n\n# Core\n";

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-index-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await write("Core/.realm.md", CORE_CONFIG);
  await write("Coding/.realm.md", REALM_CONFIG);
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

describe("rebuildIndex", () => {
  test("indexes realms from their .realm.md, Core first", async () => {
    await rebuildIndex(database, vault);

    const realms = queryRealms(database);
    expect(realms.map((realm) => realm.name)).toEqual(["Core", "Coding"]);
    expect(realms[1]?.config).toMatchObject({ realm: "Coding", kind: "realm" });
  });

  test("does not index a dotfile note as a note", async () => {
    await write("Coding/real.md", "# Real\n");

    await rebuildIndex(database, vault);

    const paths = (database.query("SELECT path FROM notes").all() as { path: string }[]).map(
      (row) => row.path,
    );
    expect(paths).toContain("Coding/real.md");
    expect(paths).not.toContain("Coding/.realm.md");
    expect(countIndexedNotes(database)).toBe(1);
  });

  test("scopes the pool to one Realm", async () => {
    await write("Coding/Tasks.md", "- [ ] Ship it ^aaa111\n");
    await write("Core/Tasks.md", "- [ ] Book the dentist ^bbb222\n");

    await rebuildIndex(database, vault);

    expect(queryTasks(database, "Coding").map((task) => task.text)).toEqual(["Ship it"]);
    expect(queryTasks(database, "Core").map((task) => task.text)).toEqual(["Book the dentist"]);
  });

  test("keeps Daily copies out of the pool but still indexed", async () => {
    await write("Coding/Tasks.md", "- [ ] Ship it ^aaa111\n");
    await write("Core/Daily/2026-09-22.md", "# 2026-09-22\n\n## Plan\n- [ ] Ship it ^aaa111\n");

    await rebuildIndex(database, vault);

    expect(queryTasks(database, "Core")).toHaveLength(0);
    expect(queryTasksByBlockId(database, "aaa111").map((task) => task.path)).toEqual([
      "Coding/Tasks.md",
      "Core/Daily/2026-09-22.md",
    ]);
  });

  test("never indexes a Session note as a task", async () => {
    await write("Core/Sessions/2026-09-22.md", "## Session\n\n- [ ] Focus minutes: 46 ^ccc333\n");

    await rebuildIndex(database, vault);

    expect(queryTasksByBlockId(database, "ccc333")).toHaveLength(0);
  });

  test("honours `tasks: false` in frontmatter", async () => {
    await write("Coding/syntax.md", "---\ntasks: false\n---\n\n- [ ] Not a real task ^ddd444\n");

    await rebuildIndex(database, vault);

    expect(queryTasks(database, "Coding")).toHaveLength(0);
    expect(countIndexedNotes(database)).toBe(1);
  });

  test("indexes a copied note rather than failing on its duplicate id", async () => {
    const shared = "---\nid: 3f1c0b64-1f3e-4a2b-9a6f-2c3d4e5f6a7b\n---\n\n# Shared\n";
    await write("Coding/original.md", shared);
    await write("Coding/copy.md", shared);

    await rebuildIndex(database, vault);

    const rows = database.query("SELECT path, id FROM notes ORDER BY path").all() as {
      path: string;
      id: string | null;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.id !== null)).toHaveLength(1);
  });

  test("records subtask nesting", async () => {
    await write(
      "Coding/Tasks.md",
      "- [ ] Parent ^aaa111\n  - [ ] Child ^bbb222\n    - [ ] Grandchild ^ccc333\n",
    );

    await rebuildIndex(database, vault);

    const tasks = queryTasks(database, "Coding");
    expect(tasks.find((task) => task.text === "Child")?.parentId).toBe("aaa111");
    expect(tasks.find((task) => task.text === "Grandchild")?.parentId).toBe("bbb222");
  });
});

describe("backlinks", () => {
  test("resolves a wiki link by basename", async () => {
    await write("Coding/target.md", "# Target\n");
    await write("Coding/source.md", "See [[target]] for detail.\n");

    await rebuildIndex(database, vault);

    expect(queryBacklinks(database, "Coding/target.md")).toEqual(["Coding/source.md"]);
  });

  test("keeps a broken link without inventing a target", async () => {
    await write("Coding/source.md", "See [[nowhere]].\n");

    await rebuildIndex(database, vault);

    const rows = database.query("SELECT raw_target, target_path FROM backlinks").all() as {
      raw_target: string;
      target_path: string | null;
    }[];
    expect(rows).toEqual([{ raw_target: "nowhere", target_path: null }]);
  });
});

describe("search", () => {
  test("matches on body text and returns the note", async () => {
    await write("Coding/deploy.md", "# Deploying\n\nThe rollback procedure is documented here.\n");
    await write("Coding/other.md", "# Other\n\nNothing relevant.\n");

    await rebuildIndex(database, vault);

    expect(searchIndexedNotes(database, "rollback").map((note) => note.path)).toEqual([
      "Coding/deploy.md",
    ]);
  });

  test("ignores a query shorter than two characters", async () => {
    await write("Coding/deploy.md", "# Deploying\n");
    await rebuildIndex(database, vault);

    expect(searchIndexedNotes(database, "d")).toEqual([]);
  });
});

describe("projects", () => {
  test("lists a project folder and rolls up its tasks", async () => {
    await write(
      "Coding/Projects/launch/index.md",
      "---\nname: launch\n---\n\n# launch\n\n- [ ] Write copy ^aaa111\n",
    );
    await write("Coding/Projects/launch/notes.md", "- [ ] Draft the email ^bbb222\n");

    await rebuildIndex(database, vault);

    const projects = queryProjects(database, "Coding");
    expect(projects).toHaveLength(1);
    expect(projects[0]?.name).toBe("launch");
    expect(projects[0]?.task_count).toBe(2);
  });

  test("does not treat a folder inside a project as a project", async () => {
    await write("Coding/Projects/launch/index.md", "# launch\n");
    await write("Coding/Projects/launch/assets/index.md", "# assets\n");

    await rebuildIndex(database, vault);

    expect(queryProjects(database, "Coding").map((project) => project.name)).toEqual(["launch"]);
  });
});

describe("scanVault", () => {
  test("picks up an external edit and leaves untouched notes alone", async () => {
    await write("Coding/Tasks.md", "- [ ] Original ^aaa111\n");
    await rebuildIndex(database, vault);

    await write("Coding/Tasks.md", "- [ ] Edited elsewhere ^aaa111\n");
    const result = await scanVault(database, vault);

    expect(result.changed).toBe(1);
    expect(queryTasks(database, "Coding").map((task) => task.text)).toEqual(["Edited elsewhere"]);
  });

  test("forgets a note deleted outside the app", async () => {
    await write("Coding/gone.md", "# Gone\n");
    await rebuildIndex(database, vault);
    expect(countIndexedNotes(database)).toBe(1);

    await rm(path.join(vault, "Coding", "gone.md"));
    const result = await scanVault(database, vault);

    expect(result.removed).toBe(1);
    expect(countIndexedNotes(database)).toBe(0);
  });

  test("reports nothing changed when nothing changed", async () => {
    await write("Coding/steady.md", "# Steady\n");
    await rebuildIndex(database, vault);

    expect((await scanVault(database, vault)).changed).toBe(0);
  });
});

describe("reindexNote", () => {
  test("refreshes one note without touching the rest", async () => {
    await write("Coding/a.md", "- [ ] First ^aaa111\n");
    await write("Coding/b.md", "- [ ] Second ^bbb222\n");
    await rebuildIndex(database, vault);

    await write("Coding/a.md", "- [ ] First, revised ^aaa111\n");
    await reindexNote(database, vault, "Coding/a.md");

    const texts = queryTasks(database, "Coding").map((task) => task.text);
    expect(texts).toContain("First, revised");
    expect(texts).toContain("Second");
    expect(texts).not.toContain("First");
  });

  test("forgets a note whose file has gone", async () => {
    await write("Coding/temp.md", "# Temp\n");
    await rebuildIndex(database, vault);

    await rm(path.join(vault, "Coding", "temp.md"));
    await reindexNote(database, vault, "Coding/temp.md");

    expect(countIndexedNotes(database)).toBe(0);
  });
});

describe("migrateDatabase", () => {
  test("reports a rebuild is needed on a fresh database and not on a second run", async () => {
    const fresh = new Database(":memory:");
    expect(await migrateDatabase(fresh, SCHEMA_DIR)).toBe(true);
    expect(await migrateDatabase(fresh, SCHEMA_DIR)).toBe(false);
    fresh.close();
  });

  test("drops the rebuildable tables when the recorded version moves", async () => {
    await write("Coding/note.md", "# Note\n");
    await rebuildIndex(database, vault);
    expect(countIndexedNotes(database)).toBe(1);

    database.run(
      "INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', '000_older.sql')",
    );
    expect(await migrateDatabase(database, SCHEMA_DIR)).toBe(true);

    expect(countIndexedNotes(database)).toBe(0);
  });
});
