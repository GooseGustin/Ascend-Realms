import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { queryRealms, rebuildIndex } from "../src/indexer.js";
import { bootstrapVault, createRealm } from "../src/vault.js";
import { deleteRealm, renameRealm } from "../src/realms.js";
import { listTrash, restoreFromTrash } from "../src/trash.js";
import { readPins, readViewState, writePins, writeViewState } from "../src/view-state.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let cacheDirectory: string;
let database: Database;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-realms-"));
  vault = path.join(root, "vault");
  cacheDirectory = path.join(root, "cache");
  await bootstrapVault(vault);
  await createRealm(vault, "Studying");
  await writeFile(path.join(vault, "Studying", "Notes.md"), "# Notes\n");
  await writeFile(path.join(vault, "Core", "Links.md"), "See [[Studying/Notes]].\n");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

const exists = (relative: string) => stat(path.join(vault, relative)).then(() => true, () => false);

describe("renameRealm", () => {
  test("moves the folder, renames the config and heading, and carries links, pins and view state, collapsed widgets included", async () => {
    writePins(database, ["Studying/Notes.md", "Core/Inbox.md"]);
    writeViewState(database, {
      realm: "Studying",
      notes: { Studying: "Studying/Notes.md" },
      tabs: { Studying: ["Studying/Notes.md"] },
      collapsed: { Studying: { notes: true, "task-pool": false }, Core: { notes: true } },
      folders: { "Studying/Sub": true, "Core/Daily": false },
      positions: { "Studying/Notes.md": { scrollTop: 40, anchor: 3, head: 3 } },
      locked: { "Studying/Notes.md": true, "Core/Inbox.md": true },
    });
    const changed: string[][] = [];
    const result = await renameRealm({ vault, database, onChange: (paths) => changed.push(paths) }, "Studying", "Reading");

    expect(result).toEqual({ from: "Studying", to: "Reading" });
    expect(await exists("Studying")).toBe(false);
    const config = await readFile(path.join(vault, "Reading", ".realm.md"), "utf8");
    expect(config).toContain("realm: Reading");
    expect(config).toContain("# Reading");
    expect(await readFile(path.join(vault, "Core", "Links.md"), "utf8")).toContain("[[Reading/Notes]]");
    expect(readPins(database)).toEqual(["Reading/Notes.md", "Core/Inbox.md"]);
    expect(readViewState(database)).toEqual({
      realm: "Reading",
      notes: { Reading: "Reading/Notes.md" },
      tabs: { Reading: ["Reading/Notes.md"] },
      collapsed: { Reading: { notes: true, "task-pool": false }, Core: { notes: true } },
      folders: { "Reading/Sub": true, "Core/Daily": false },
      positions: { "Reading/Notes.md": { scrollTop: 40, anchor: 3, head: 3 } },
      locked: { "Reading/Notes.md": true, "Core/Inbox.md": true },
    });
    expect(queryRealms(database).map((realm) => realm.path)).toContain("Reading");
    expect(changed).toEqual([["Studying", "Reading"]]);
  });

  test("refuses Core, a taken name, a reserved name and a path", async () => {
    const context = { vault, database };
    await expect(renameRealm(context, "Core", "Home")).rejects.toMatchObject({ code: "core_realm" });
    await createRealm(vault, "Writing");
    await expect(renameRealm(context, "Studying", "Writing")).rejects.toMatchObject({ code: "name_taken" });
    await expect(renameRealm(context, "Studying", "Projects")).rejects.toMatchObject({ code: "invalid_name" });
    await expect(renameRealm(context, "Studying", "../out")).rejects.toMatchObject({ code: "invalid_name" });
    await expect(renameRealm(context, "Nowhere", "Else")).rejects.toMatchObject({ code: "unknown_realm" });
    expect(await exists("Studying/.realm.md")).toBe(true);
  });

  // The heading match once ended in `\s*$` under the `m` flag, which ran on
  // across line ends: it ate the blank line after the heading, and with CRLF
  // left a bare `\n` behind.
  test("renames the heading and keeps the lines after it exactly", async () => {
    const configPath = path.join(vault, "Studying", ".realm.md");
    await writeFile(configPath, "---\r\nrealm: Studying\r\nkind: realm\r\n---\r\n\r\n# Studying\r\n\r\nNotes here.\r\n");
    await renameRealm({ vault, database }, "Studying", "Reading");
    expect(await readFile(path.join(vault, "Reading", ".realm.md"), "utf8")).toBe(
      "---\r\nrealm: Reading\r\nkind: realm\r\n---\r\n\r\n# Reading\r\n\r\nNotes here.\r\n",
    );

    const lfPath = path.join(vault, "Reading", ".realm.md");
    await writeFile(lfPath, "---\nrealm: Reading\nkind: realm\n---\n\n# Reading\n\nNotes here.\n");
    await renameRealm({ vault, database }, "Reading", "Studying");
    expect(await readFile(path.join(vault, "Studying", ".realm.md"), "utf8")).toBe(
      "---\nrealm: Studying\nkind: realm\n---\n\n# Studying\n\nNotes here.\n",
    );
  });

  // A source outside its Realm is refused on write, so one left naming the
  // old folder would make the Layout unsaveable as well as empty.
  test("carries the Realm's widget sources to the new name", async () => {
    const configPath = path.join(vault, "Studying", ".realm.md");
    await writeFile(
      configPath,
      "---\nrealm: Studying\nwidgets:\n  - id: flashcards\n    key: notes\n    source: Studying/Notes.md\n---\n",
    );
    await renameRealm({ vault, database }, "Studying", "Reading");
    expect(await readFile(path.join(vault, "Reading", ".realm.md"), "utf8")).toBe(
      "---\nrealm: Reading\nwidgets:\n  - id: flashcards\n    key: notes\n    source: Reading/Notes.md\n---\n",
    );
  });
});

describe("deleteRealm", () => {
  test("moves the Realm to the trash, drops its pins and view state, and can be restored", async () => {
    writePins(database, ["Studying/Notes.md", "Core/Inbox.md"]);
    writeViewState(database, {
      realm: "Studying",
      notes: { Studying: "Studying/Notes.md", Core: "Core/Inbox.md" },
      tabs: { Studying: ["Studying/Notes.md"] },
      collapsed: { Studying: { notes: true }, Core: { notes: false } },
      folders: { "Studying/Sub": true, "Core/Daily": true },
      positions: { "Studying/Notes.md": { scrollTop: 1, anchor: 0, head: 0 }, "Core/Inbox.md": { scrollTop: 2, anchor: 0, head: 0 } },
      locked: { "Studying/Notes.md": true, "Core/Inbox.md": true },
    });
    const { trashed } = await deleteRealm({ vault, database, cacheDirectory }, "Studying");

    expect(trashed).toMatchObject({ originalPath: "Studying", kind: "folder" });
    expect(await exists("Studying")).toBe(false);
    expect(queryRealms(database).map((realm) => realm.path)).not.toContain("Studying");
    expect(readPins(database)).toEqual(["Core/Inbox.md"]);
    expect(readViewState(database)).toEqual({
      realm: null,
      notes: { Core: "Core/Inbox.md" },
      tabs: {},
      collapsed: { Core: { notes: false } },
      folders: { "Core/Daily": true },
      positions: { "Core/Inbox.md": { scrollTop: 2, anchor: 0, head: 0 } },
      locked: { "Core/Inbox.md": true },
    });

    const trashContext = { vault, cacheDirectory, database };
    const [entry] = await listTrash(trashContext);
    if (!entry) throw new Error("nothing in the trash");
    await restoreFromTrash(trashContext, entry.id);
    expect(await exists("Studying/Notes.md")).toBe(true);
  });

  test("never deletes Core", async () => {
    await expect(deleteRealm({ vault, database, cacheDirectory }, "Core")).rejects.toMatchObject({
      code: "core_realm",
    });
    expect(await exists("Core/.realm.md")).toBe(true);
  });
});
