import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { queryRealms, rebuildIndex } from "../src/indexer.js";
import { bootstrapVault, createRealm } from "../src/vault.js";
import { setRealmWidgetsAndIndex } from "../src/operations.js";

// The Layout write (ADR-0035): a Realm's `widgets:` block in its `.realm.md`,
// rewritten alone, so every other byte of the file survives.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let database: Database;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-realm-widgets-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  await createRealm(vault, "Studying", "");
  await mkdir(path.join(vault, "Studying", "Anatomy"), { recursive: true });
  await writeFile(path.join(vault, "Studying", "Anatomy", "Arm.md"), "# Arm\n");
  await writeFile(path.join(vault, "Studying", "Lecture.md"), "# Lecture\n");
  await writeFile(path.join(vault, "Core", "Elsewhere.md"), "# Elsewhere\n");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

const configPath = () => path.join(vault, "Studying", ".realm.md");
const config = () => readFile(configPath(), "utf8");
const context = () => ({ vault, database });

/** The file with its `widgets:` block, of any shape, cut out. */
function withoutWidgets(text: string): string {
  return text.replace(/widgets:.*\r?\n(?:[ -].*\r?\n)*/, "<widgets>");
}

describe("setRealmWidgetsAndIndex", () => {
  test("writes instances with options, and the Realm list carries them", async () => {
    const realm = await setRealmWidgetsAndIndex(context(), "Studying", [
      { id: "flashcards", span: "half" },
      { id: "flashcards", key: "anatomy", title: "Anatomy", span: "half", source: "Studying/Anatomy/" },
    ]);

    expect(await config()).toContain(
      "widgets:\n  - id: flashcards\n    span: half\n  - id: flashcards\n    key: anatomy\n    title: Anatomy\n    span: half\n    source: Studying/Anatomy/\n",
    );
    expect(realm.config.widgets).toEqual([
      { id: "flashcards", span: "half" },
      { id: "flashcards", key: "anatomy", title: "Anatomy", span: "half", source: "Studying/Anatomy/" },
    ]);
    const listed = queryRealms(database).find((item) => item.path === "Studying");
    expect((listed?.config.widgets as unknown[]).length).toBe(2);
  });

  // The acceptance round-trip: each list shape `frontmatter.ts` reads, in a
  // file with a BOM, CRLF line endings, comments and a body.
  const shapes: Record<string, string[]> = {
    block: ["widgets:", "  - id: notes", "    open: true", "    span: full"],
    compact: ["widgets:", "- id: notes", "  open: true", "  span: full"],
    flow: ["widgets: []"],
  };
  for (const [shape, widgetLines] of Object.entries(shapes)) {
    test(`rewrites a ${shape} widgets list and leaves every other byte alone`, async () => {
      const original =
        "﻿" +
        [
          "---",
          "# The Studying Realm",
          "realm: Studying",
          "kind: realm",
          "view:",
          "  background: '#0f2747'",
          "  accent: '#2563eb'",
          ...widgetLines,
          "",
          "# presets come next",
          "presets: [Deep, Light]",
          "allowlist:",
          "- example.com",
          "---",
          "",
          "# Studying",
          "",
          "Body text, untouched.",
          "",
        ].join("\r\n");
      await writeFile(configPath(), original);
      await rebuildIndex(database, vault);

      await setRealmWidgetsAndIndex(context(), "Studying", [
        { id: "task-pool", span: "third", open: false },
        { id: "notes", key: "lecture", title: "Lecture's notes", span: "half" },
      ]);

      const after = await config();
      expect(withoutWidgets(after)).toBe(withoutWidgets(original));
      expect(after).toContain(
        [
          "widgets:",
          "  - id: task-pool",
          "    open: false",
          "    span: third",
          "  - id: notes",
          "    key: lecture",
          "    title: Lecture's notes",
          "    span: half",
          "",
        ].join("\r\n"),
      );
      expect(after.startsWith("﻿---\r\n")).toBe(true);
      expect(after.replace(/\r\n/g, "")).not.toContain("\n");
    });
  }

  test("keeps a widget's unknown options rather than dropping the user's data", async () => {
    await setRealmWidgetsAndIndex(context(), "Studying", [{ id: "chart", span: "full", series: "weekly" }]);
    expect(await config()).toContain("  - id: chart\n    span: full\n    series: weekly\n");
  });

  test("accepts a source written as a note path, or a folder with or without its slash", async () => {
    for (const source of ["Studying/Lecture.md", "Studying/Anatomy", "Studying/Anatomy/"]) {
      await setRealmWidgetsAndIndex(context(), "Studying", [{ id: "flashcards", source }]);
      expect(await config()).toContain(`source: ${source}\n`);
    }
  });

  test("accepts a folder that exists but holds no notes yet", async () => {
    await mkdir(path.join(vault, "Studying", "Biology"), { recursive: true });
    for (const source of ["Studying/Biology/", "Studying/Biology"]) {
      await setRealmWidgetsAndIndex(context(), "Studying", [{ id: "flashcards", source }]);
      expect(await config()).toContain(`source: ${source}\n`);
    }
  });

  test("keeps an unknown option holding a scalar or a flat list, and reads it back the same", async () => {
    const realm = await setRealmWidgetsAndIndex(context(), "Studying", [
      { id: "chart", series: ["a", 2, true], empty: [], label: "07", none: null },
    ]);
    expect(realm.config.widgets).toEqual([
      { id: "chart", series: ["a", 2, true], empty: [], label: "07", none: null },
    ]);
  });

  const refusals: Array<[string, unknown, RegExp]> = [
    ["an unknown option holding a map", [{ id: "chart", query: { source: "x" } }], /query/],
    ["an unknown option holding an empty map", [{ id: "chart", query: {} }], /query/],
    ["an unknown option holding a list of maps", [{ id: "chart", rows: [{ a: 1 }] }], /rows/],
    ["an unknown option holding a nested list", [{ id: "chart", rows: [[1]] }], /rows/],
    ["a source naming a missing note", [{ id: "flashcards", source: "Studying/Missing.md" }], /names no/],
    ["a duplicate key", [{ id: "flashcards" }, { id: "flashcards" }], /flashcards/],
    [
      "a key that repeats another entry's id",
      [{ id: "notes" }, { id: "flashcards", key: "notes" }],
      /notes/,
    ],
    ["an unknown span", [{ id: "notes", span: "quarter" }], /quarter/],
    ["a source in another Realm", [{ id: "flashcards", source: "Core/Elsewhere.md" }], /inside/],
    ["a source that walks out", [{ id: "flashcards", source: "Studying/../Core/" }], /inside/],
    ["a source that names nothing", [{ id: "flashcards", source: "Studying/Nowhere/" }], /names no/],
    ["an entry with no id", [{ span: "full" }], /id/],
    ["an open that is not true or false", [{ id: "notes", open: "yes" }], /open/],
    ["a title spanning lines", [{ id: "notes", title: "one\ntwo" }], /title/],
    ["an option name YAML cannot carry", [{ id: "notes", "a: b": 1 }], /a: b/],
    ["a list that is not a list", { id: "notes" }, /list/],
  ];
  for (const [name, widgets, reason] of refusals) {
    test(`refuses ${name} with a reason, and writes nothing`, async () => {
      const before = await config();
      let caught: unknown;
      await setRealmWidgetsAndIndex(context(), "Studying", widgets).catch((error: unknown) => {
        caught = error;
      });
      expect(caught).toMatchObject({ code: "invalid_widgets", status: 400 });
      expect((caught as Error).message).toMatch(reason);
      expect(await config()).toBe(before);
    });
  }

  test("refuses a Realm that does not exist or walks out of the vault", async () => {
    for (const realm of ["Nowhere", "..", "../outside", ".git"]) {
      await expect(setRealmWidgetsAndIndex(context(), realm, [])).rejects.toMatchObject({
        code: expect.stringMatching(/unknown_realm|invalid/),
      });
    }
  });
});
