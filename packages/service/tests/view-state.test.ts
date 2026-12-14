import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { normaliseViewState, readViewState, writeViewState } from "../src/view-state.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let database: Database;

beforeEach(async () => {
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
});

afterEach(() => database.close());

describe("view state", () => {
  test("is empty before anything is stored", () => {
    expect(readViewState(database)).toEqual({ realm: null, notes: {}, tabs: {} });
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
    });
    expect(normaliseViewState("nonsense")).toEqual({ realm: null, notes: {}, tabs: {} });
  });

  test("a stored value that does not parse reads as empty", () => {
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('view_state', '{not json')");
    expect(readViewState(database)).toEqual({ realm: null, notes: {}, tabs: {} });
  });
});
