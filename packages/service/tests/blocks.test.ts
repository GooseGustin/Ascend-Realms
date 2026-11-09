import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { queryBacklinkDetail, queryBlocks, rebuildIndex, resolveBlock } from "../src/indexer.js";

/**
 * Block referencing, the index half: `^abc123` marks a line, `[[note#^abc123]]`
 * addresses it. The cases that matter are the ones the task index could not
 * answer — a block id on a line that is not a task — and the ambiguity Obsidian
 * resolves by scoping an id to its note.
 */

let vault: string;
let database: Database;

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function backlinks(): {
  source_path: string;
  target_path: string | null;
  target_id: string | null;
  raw_target: string;
}[] {
  return database
    .query(
      "SELECT source_path, target_path, target_id, raw_target FROM backlinks ORDER BY raw_target",
    )
    .all() as never;
}

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-blocks-"));
  await mkdir(path.join(vault, "Core"), { recursive: true });
  await write("Core/.realm.md", "---\nrealm: Core\nkind: core\n---\n");
  database = new Database(":memory:");
  await migrateDatabase(database, path.resolve(import.meta.dirname, "..", "src", "db", "schema"));
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

describe("indexing block ids", () => {
  it("indexes a block id on a line that is not a task", async () => {
    await write("Core/Notes.md", "# Notes\n\nA plain paragraph worth citing. ^para01\n");
    await rebuildIndex(database, vault);

    const matches = resolveBlock(database, "para01");

    expect(matches).toHaveLength(1);
    expect(matches[0]?.path).toBe("Core/Notes.md");
    // The id is an address, not content: it is stripped from the stored text.
    expect(matches[0]?.text).toBe("A plain paragraph worth citing.");
  });

  it("indexes block ids on tasks, headings and quotes alike", async () => {
    await write(
      "Core/Mixed.md",
      ["## A heading ^head01", "", "- [ ] A task ^task01", "", "> A quote ^quote1", ""].join("\n"),
    );
    await rebuildIndex(database, vault);

    expect(queryBlocks(database, "Core/Mixed.md").map((block) => block.blockId)).toEqual([
      "head01",
      "task01",
      "quote1",
    ]);
  });

  it("agrees with the task index on line numbers", async () => {
    await write("Core/Tasks.md", "---\nid: x\n---\n\n- [ ] One ^aaa111\n");
    await rebuildIndex(database, vault);

    const block = resolveBlock(database, "aaa111")[0];
    const task = database.query("SELECT line_no FROM tasks WHERE block_id = 'aaa111'").get() as {
      line_no: number;
    } | null;

    // A block id on a task line must address the same line the task does.
    expect(block?.line).toBe(task?.line_no);
  });

  it("drops a note's blocks when the note goes", async () => {
    await write("Core/Gone.md", "A line ^gone01\n");
    await rebuildIndex(database, vault);
    expect(resolveBlock(database, "gone01")).toHaveLength(1);

    await rm(path.join(vault, "Core/Gone.md"));
    await rebuildIndex(database, vault);

    expect(resolveBlock(database, "gone01")).toHaveLength(0);
  });
});

describe("resolving a block reference", () => {
  it("scopes an id to its note when two notes share one", async () => {
    await write("Core/First.md", "First intro ^intro\n");
    await write("Core/Second.md", "Second intro ^intro\n");
    await rebuildIndex(database, vault);

    // Ambiguous on its own, exact with the note.
    expect(resolveBlock(database, "intro")).toHaveLength(2);
    expect(resolveBlock(database, "intro", "Core/Second.md")[0]?.text).toBe("Second intro");
  });

  it("answers nothing for an id that does not exist", async () => {
    await write("Core/Notes.md", "Nothing here\n");
    await rebuildIndex(database, vault);

    expect(resolveBlock(database, "nosuch")).toEqual([]);
  });
});

describe("backlinks carry the fragment", () => {
  it("records the block id a link addresses", async () => {
    await write("Core/Target.md", "The cited line ^cite01\n");
    await write("Core/Source.md", "See [[Target#^cite01]] for why.\n");
    await rebuildIndex(database, vault);

    const link = backlinks().find((row) => row.source_path === "Core/Source.md");

    expect(link?.target_path).toBe("Core/Target.md");
    // This was NULL for every link before block references existed.
    expect(link?.target_id).toBe("cite01");
  });

  it("leaves target_id empty for a heading link", async () => {
    await write("Core/Target.md", "## A heading\n");
    await write("Core/Source.md", "See [[Target#A heading]].\n");
    await rebuildIndex(database, vault);

    const link = backlinks().find((row) => row.source_path === "Core/Source.md");

    expect(link?.target_path).toBe("Core/Target.md");
    expect(link?.target_id).toBeNull();
  });

  it("keeps a plain link and a block link to the same note apart", async () => {
    await write("Core/Target.md", "The cited line ^cite01\n");
    await write("Core/Source.md", "Both [[Target]] and [[Target#^cite01]].\n");
    await rebuildIndex(database, vault);

    const links = backlinks().filter((row) => row.source_path === "Core/Source.md");

    expect(links).toHaveLength(2);
    // Order is the query's, not meaningful; what matters is that both survive.
    expect(new Set(links.map((row) => row.target_id))).toEqual(new Set([null, "cite01"]));
  });

  it("reads an aliased block link", async () => {
    await write("Core/Target.md", "The cited line ^cite01\n");
    await write("Core/Source.md", "See [[Target#^cite01|that line]].\n");
    await rebuildIndex(database, vault);

    const link = backlinks().find((row) => row.source_path === "Core/Source.md");

    expect(link?.target_path).toBe("Core/Target.md");
    expect(link?.target_id).toBe("cite01");
  });
});

describe("backlinks with block context", () => {
  it("carries the cited line, not just the citing note", async () => {
    await write("Core/Target.md", "# Target\n\nThe cited line ^cite01\n");
    await write("Core/Source.md", "---\ntitle: Source\n---\n\nSee [[Target#^cite01]].\n");
    await rebuildIndex(database, vault);

    const detail = queryBacklinkDetail(database, "Core/Target.md");

    expect(detail).toHaveLength(1);
    expect(detail[0]?.path).toBe("Core/Source.md");
    expect(detail[0]?.blockId).toBe("cite01");
    // The point of resolving a block id: show what was actually cited.
    expect(detail[0]?.blockText).toBe("The cited line");
  });

  it("leaves blockText empty for a note-level link", async () => {
    await write("Core/Target.md", "# Target\n");
    await write("Core/Source.md", "See [[Target]].\n");
    await rebuildIndex(database, vault);

    const detail = queryBacklinkDetail(database, "Core/Target.md");

    expect(detail[0]?.blockId).toBeUndefined();
    expect(detail[0]?.blockText).toBeUndefined();
  });
});
