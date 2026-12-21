import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { MAX_LOCKED, MAX_POSITIONS, normaliseViewState, readViewState, writeViewState } from "../src/view-state.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let database: Database;

beforeEach(async () => {
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
});

afterEach(() => database.close());

describe("view state", () => {
  test("is empty before anything is stored", () => {
    expect(readViewState(database)).toEqual({ realm: null, notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} });
  });

  test("stores the Realm, the last note and the open tabs per Realm, and reads them back", () => {
    writeViewState(database, {
      realm: "Coding",
      notes: { Coding: "Coding/Projects/Ascend/bugs.md", Core: "Core/Daily/2026-12-14.md" },
      tabs: { Coding: ["Coding/a.md", "Coding/Projects/Ascend/bugs.md"] },
    });
    expect(readViewState(database)).toEqual({
      realm: "Coding",
      notes: { Coding: "Coding/Projects/Ascend/bugs.md", Core: "Core/Daily/2026-12-14.md" },
      tabs: { Coding: ["Coding/a.md", "Coding/Projects/Ascend/bugs.md"] },
      collapsed: {},
      folders: {},
      positions: {},
      locked: {},
    });
  });

  test("drops anything that is not the expected shape", () => {
    expect(
      normaliseViewState({
        realm: 3,
        notes: { A: 1, B: "", C: "C/x.md" },
        tabs: { A: "A/x.md", B: [], C: ["C/x.md", 2, "", "C/x.md", "C/y.md"] },
        extra: true,
      }),
    ).toEqual({
      realm: null,
      notes: { C: "C/x.md" },
      tabs: { C: ["C/x.md", "C/y.md"] },
      collapsed: {},
      folders: {},
      positions: {},
      locked: {},
    });
    expect(normaliseViewState("nonsense")).toEqual({ realm: null, notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} });
  });

  test("keeps a well-formed collapsed map and reads it back", () => {
    writeViewState(database, {
      realm: "Studying",
      notes: {},
      tabs: {},
      collapsed: { Studying: { notes: true, flashcards: false }, Core: { "task-pool": true } },
    });
    expect(readViewState(database).collapsed).toEqual({
      Studying: { notes: true, flashcards: false },
      Core: { "task-pool": true },
    });
  });

  test("drops a malformed collapsed map, Realm or widget entry", () => {
    expect(normaliseViewState({ collapsed: "notes" }).collapsed).toEqual({});
    expect(normaliseViewState({ collapsed: ["Coding"] }).collapsed).toEqual({});
    expect(normaliseViewState({ collapsed: null }).collapsed).toEqual({});
    expect(
      normaliseViewState({
        collapsed: {
          Coding: { notes: true, tasks: "yes", graph: 1, "": false, review: false },
          Writing: ["notes"],
          Studying: "notes",
          Empty: { notes: null },
          "": { notes: true },
        },
      }).collapsed,
    ).toEqual({ Coding: { notes: true, review: false } });
  });

  test("a stored value that does not parse reads as empty", () => {
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('view_state', '{not json')");
    expect(readViewState(database)).toEqual({ realm: null, notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} });
  });
});

describe("collapsed keys that name Object.prototype members", () => {
  test("are kept as the Realm's and the widget's own entries", () => {
    const state = normaliseViewState(
      JSON.parse('{"collapsed":{"__proto__":{"notes":true},"Coding":{"__proto__":true,"constructor":false}}}'),
    );
    expect(Object.hasOwn(state.collapsed, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(state.collapsed)).toBe(Object.prototype);
    const coding = state.collapsed.Coding ?? {};
    expect(Object.hasOwn(coding, "__proto__")).toBe(true);
    expect(coding["constructor"] as unknown).toBe(false);
  });

  test("keeps folder choices and reading positions, and drops malformed ones", () => {
    const stored = writeViewState(database, {
      folders: { "Studying/Notes": true, "Studying/Old": false, bad: "yes", "": true },
      positions: {
        "Studying/a.md": { scrollTop: 120, anchor: 4, head: 9 },
        "Studying/b.md": { scrollTop: -1, anchor: 0, head: 0 },
        "Studying/c.md": { scrollTop: 1, anchor: "0", head: 0 },
        "Studying/d.md": "nope",
      },
    });
    expect(stored.folders).toEqual({ "Studying/Notes": true, "Studying/Old": false });
    expect(stored.positions).toEqual({ "Studying/a.md": { scrollTop: 120, anchor: 4, head: 9 } });
    expect(readViewState(database)).toEqual(stored);
  });

  test("an older stored state without folders or positions reads back with empty maps", () => {
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('view_state', ?)", [
      JSON.stringify({ realm: "Core", notes: {}, tabs: {}, collapsed: {} }),
    ]);
    const state = readViewState(database);
    expect(state.folders).toEqual({});
    expect(state.positions).toEqual({});
  });

  test("keeps only the newest positions beyond the cap", () => {
    const positions = Object.fromEntries(
      Array.from({ length: MAX_POSITIONS + 5 }, (_, i) => [`R/n${i}.md`, { scrollTop: i, anchor: 0, head: 0 }]),
    );
    const kept = normaliseViewState({ positions }).positions;
    expect(Object.keys(kept)).toHaveLength(MAX_POSITIONS);
    expect(kept["R/n0.md"]).toBeUndefined();
    expect(kept[`R/n${MAX_POSITIONS + 4}.md`]).toBeDefined();
  });

  test("keeps locked notes, drops anything that is not exactly true, and round-trips", () => {
    const stored = writeViewState(database, {
      locked: { "Coding/a.md": true, "Coding/b.md": false, "Coding/c.md": "yes", "Coding/d.md": 1, "": true },
    });
    expect(stored.locked).toEqual({ "Coding/a.md": true });
    expect(readViewState(database).locked).toEqual({ "Coding/a.md": true });
  });

  test("an older stored state without locked reads back unlocked", () => {
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('view_state', ?)", [
      JSON.stringify({ realm: "Core", notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {} }),
    ]);
    expect(readViewState(database).locked).toEqual({});
  });

  test("a malformed locked field reads as empty, and a hostile key is only a key", () => {
    expect(normaliseViewState({ locked: ["a.md"] }).locked).toEqual({});
    expect(normaliseViewState({ locked: "a.md" }).locked).toEqual({});
    const state = normaliseViewState(JSON.parse('{"locked":{"__proto__":true}}'));
    expect(Object.getPrototypeOf(state.locked)).toBe(Object.prototype);
    expect(Object.hasOwn(state.locked, "__proto__")).toBe(true);
  });

  test("keeps only the newest locked notes beyond the cap", () => {
    const locked = Object.fromEntries(Array.from({ length: MAX_LOCKED + 3 }, (_, i) => [`R/n${i}.md`, true]));
    const kept = normaliseViewState({ locked }).locked;
    expect(Object.keys(kept)).toHaveLength(MAX_LOCKED);
    expect(kept["R/n0.md"]).toBeUndefined();
    expect(kept[`R/n${MAX_LOCKED + 2}.md`]).toBe(true);
  });
});
