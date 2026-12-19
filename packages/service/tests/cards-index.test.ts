import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { queryCards, rebuildIndex, reindexNote, scanVault } from "../src/indexer.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-cards-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await write("Core/.realm.md", "---\nrealm: Core\nkind: core\n---\n");
  await write("Studying/.realm.md", "---\nrealm: Studying\nkind: realm\n---\n");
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

describe("indexing Cards", () => {
  test("finds every kind of Card in a Realm note, with line, side and headings", async () => {
    await write(
      "Studying/Anatomy/Upper limb.md",
      [
        "---",
        "title: Upper limb",
        "---",
        "# Upper limb",
        "## Nerves",
        "- Axillary nerve root :: C5-C6 ^a1b2c3",
        "hand ::: Hand",
        "The {{c1::radial}} nerve and the {{c2::ulnar::U}} nerve",
      ].join("\n"),
    );

    await rebuildIndex(database, vault);

    expect(queryCards(database, { realm: "Studying" })).toEqual([
      {
        path: "Studying/Anatomy/Upper limb.md",
        line: 6,
        text: "- Axillary nerve root :: C5-C6 ^a1b2c3",
        blockId: "a1b2c3",
        side: "fwd",
        front: "Axillary nerve root",
        back: "C5-C6",
        headings: ["Upper limb", "Nerves"],
      },
      {
        path: "Studying/Anatomy/Upper limb.md",
        line: 7,
        text: "hand ::: Hand",
        blockId: undefined,
        side: "fwd",
        front: "hand",
        back: "Hand",
        headings: ["Upper limb", "Nerves"],
      },
      {
        path: "Studying/Anatomy/Upper limb.md",
        line: 7,
        text: "hand ::: Hand",
        blockId: undefined,
        side: "rev",
        front: "Hand",
        back: "hand",
        headings: ["Upper limb", "Nerves"],
      },
      {
        path: "Studying/Anatomy/Upper limb.md",
        line: 8,
        text: "The {{c1::radial}} nerve and the {{c2::ulnar::U}} nerve",
        blockId: undefined,
        side: "c1",
        front: "The [...] nerve and the ulnar nerve",
        back: "The radial nerve and the ulnar nerve",
        headings: ["Upper limb", "Nerves"],
      },
      {
        path: "Studying/Anatomy/Upper limb.md",
        line: 8,
        text: "The {{c1::radial}} nerve and the {{c2::ulnar::U}} nerve",
        blockId: undefined,
        side: "c2",
        front: "The radial nerve and the [U] nerve",
        back: "The radial nerve and the ulnar nerve",
        headings: ["Upper limb", "Nerves"],
      },
    ]);
  });

  test("frontmatter lines are never Cards", async () => {
    await write("Studying/fm.md", "---\nsummary: a :: b\n---\nc :: d\n");
    await rebuildIndex(database, vault);
    expect(queryCards(database, { realm: "Studying" }).map((card) => card.front)).toEqual(["c"]);
  });

  test("a note with `cards: false` is skipped", async () => {
    await write("Studying/syntax.md", "---\ncards: false\n---\nfront :: back\n");
    await write("Studying/real.md", "front :: back\n");
    await rebuildIndex(database, vault);
    expect(queryCards(database, { realm: "Studying" }).map((card) => card.path)).toEqual([
      "Studying/real.md",
    ]);
  });

  test("dotfile notes are skipped", async () => {
    await write("Studying/.hidden.md", "front :: back\n");
    await write("Studying/.drafts/a.md", "front :: back\n");
    await rebuildIndex(database, vault);
    expect(queryCards(database, { realm: "Studying" })).toEqual([]);
  });

  test("Core is never searched, Review Log and Daily Notes included", async () => {
    await write("Core/Reviews/2026-12-17.md", "- 14:32 good c1 [[Studying/x#^a1b2c3]] :: x\n");
    await write("Core/Daily/2026-12-17.md", "front :: back\n");
    await write("Core/Ideas.md", "front :: back\n");
    await rebuildIndex(database, vault);
    expect(database.query("SELECT COUNT(*) AS n FROM cards").get()).toEqual({ n: 0 });
    expect(queryCards(database, { realm: "Core" })).toEqual([]);
  });

  test("a note outside every Realm is not searched", async () => {
    await write("Loose.md", "front :: back\n");
    await rebuildIndex(database, vault);
    expect(database.query("SELECT COUNT(*) AS n FROM cards").get()).toEqual({ n: 0 });
  });

  test("Cards stay in their own Realm", async () => {
    await write("Studying/a.md", "study :: card\n");
    await write("Coding/b.md", "code :: card\n");
    await rebuildIndex(database, vault);
    expect(queryCards(database, { realm: "Studying" }).map((card) => card.front)).toEqual(["study"]);
    expect(queryCards(database, { realm: "Coding" }).map((card) => card.front)).toEqual(["code"]);
  });

  test("the indexer never writes to a note", async () => {
    const content = "new :: card\nThe {{c1::cloze}} too\n";
    await write("Studying/untouched.md", content);
    await rebuildIndex(database, vault);
    await scanVault(database, vault);
    expect(await readFile(path.join(vault, "Studying/untouched.md"), "utf8")).toBe(content);
  });

  test("a Card without a block id keeps the raw line as its identity", async () => {
    await write("Studying/n.md", "- term :: definition\n");
    await rebuildIndex(database, vault);
    expect(database.query("SELECT note_path, block_id, side, line_text FROM cards").all()).toEqual([
      { note_path: "Studying/n.md", block_id: null, side: "fwd", line_text: "- term :: definition" },
    ]);
  });
});

describe("keeping Cards current", () => {
  test("editing a note updates its Cards on the next scan", async () => {
    await write("Studying/n.md", "old :: card\n");
    await scanVault(database, vault);
    expect(queryCards(database, { realm: "Studying" }).map((card) => card.front)).toEqual(["old"]);

    await write("Studying/n.md", "new front :: card\nanother :: one\n");
    await scanVault(database, vault);
    expect(queryCards(database, { realm: "Studying" }).map((card) => card.front)).toEqual([
      "new front",
      "another",
    ]);
  });

  test("deleting the line removes its Cards", async () => {
    await write("Studying/n.md", "keep :: this\ndrop :: this\n");
    await reindexNote(database, vault, "Studying/n.md");
    await write("Studying/n.md", "keep :: this\n");
    await reindexNote(database, vault, "Studying/n.md");
    expect(queryCards(database, { realm: "Studying" }).map((card) => card.front)).toEqual(["keep"]);
  });

  test("deleting the note removes its Cards", async () => {
    await write("Studying/n.md", "gone :: soon\n");
    await scanVault(database, vault);
    await unlink(path.join(vault, "Studying/n.md"));
    await scanVault(database, vault);
    expect(queryCards(database, { realm: "Studying" })).toEqual([]);
  });

  test("turning `cards: false` on drops a note's Cards", async () => {
    await write("Studying/n.md", "front :: back\n");
    await scanVault(database, vault);
    await write("Studying/n.md", "---\ncards: false\n---\nfront :: back\n");
    await scanVault(database, vault);
    expect(queryCards(database, { realm: "Studying" })).toEqual([]);
  });

  test("the index rebuilds from notes alone after a schema bump", async () => {
    await write("Studying/n.md", "front :: back ^abc123\n");
    await rebuildIndex(database, vault);
    const before = queryCards(database, { realm: "Studying" });
    expect(before).toHaveLength(1);

    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', '000_older.sql')");
    expect(await migrateDatabase(database, SCHEMA_DIR)).toBe(true);
    expect(queryCards(database, { realm: "Studying" })).toEqual([]);

    await rebuildIndex(database, vault);
    expect(queryCards(database, { realm: "Studying" })).toEqual(before);
  });
});

describe("narrowing by source", () => {
  beforeEach(async () => {
    await write("Studying/Anatomy/Upper limb.md", "arm :: card\n");
    await write("Studying/Anatomy/Deep/Hand.md", "hand :: card\n");
    await write("Studying/Anatomy2.md", "sibling :: card\n");
    await write("Studying/Physiology.md", "physio :: card\n");
    await rebuildIndex(database, vault);
  });

  const fronts = (source?: string) =>
    queryCards(database, { realm: "Studying", ...(source === undefined ? {} : { source }) }).map(
      (card) => card.front,
    );

  test("absent means the whole Realm", () => {
    expect(fronts()).toEqual(["hand", "arm", "sibling", "physio"]);
  });

  test("a folder with a trailing slash is recursive and exact", () => {
    expect(fronts("Studying/Anatomy/")).toEqual(["hand", "arm"]);
  });

  test("a note path narrows to that note", () => {
    expect(fronts("Studying/Physiology.md")).toEqual(["physio"]);
  });
});
