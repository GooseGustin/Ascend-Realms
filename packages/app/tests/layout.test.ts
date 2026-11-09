import { describe, expect, test } from "bun:test";
import type { Realm } from "@ascend/shared";
import { isDotfileNote, widgetsFor, type WidgetConfig } from "../src/layout";

/** A Realm shaped just enough to exercise widgetsFor's config.widgets branch. */
function realmWith(widgets: unknown): Realm {
  return { path: "Coding", name: "Coding", config: { widgets } };
}

describe("widgetsFor", () => {
  test("returns the default pair when the Realm itself is undefined", () => {
    expect(widgetsFor(undefined)).toEqual<WidgetConfig[]>([
      { id: "notes", open: true, span: "full" },
      { id: "task-pool", open: true, span: "full" },
    ]);
  });

  test("returns the default pair when .realm.md declares no widgets key", () => {
    expect(widgetsFor(realmWith(undefined))).toEqual<WidgetConfig[]>([
      { id: "notes", open: true, span: "full" },
      { id: "task-pool", open: true, span: "full" },
    ]);
  });

  test("returns the default pair when widgets is present but malformed", () => {
    // A hand-edited .realm.md could easily have this typo'd as a string.
    const realm = realmWith("notes, task-pool");
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "notes", open: true, span: "full" },
      { id: "task-pool", open: true, span: "full" },
    ]);
  });

  test("honours a declared list, defaulting open to true and span to full", () => {
    const realm = realmWith([{ id: "notes" }, { id: "backlinks", open: false, span: "half" }]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "notes", open: true, span: "full" },
      { id: "backlinks", open: false, span: "half" },
    ]);
  });

  test("skips entries with no string id, or that are not objects at all", () => {
    const realm = realmWith([
      { id: "notes" },
      { id: 42 }, // id must be a string
      "backlinks", // not an object
      null,
      { open: true }, // no id at all
    ]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([{ id: "notes", open: true, span: "full" }]);
  });

  test("clamps any span outside half/third to full", () => {
    const realm = realmWith([
      { id: "garden", span: "third" },
      { id: "chart", span: "quarter" }, // not a real Span value
      { id: "gallery" }, // no span declared
    ]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "garden", open: true, span: "third" },
      { id: "chart", open: true, span: "full" },
      { id: "gallery", open: true, span: "full" },
    ]);
  });
});

describe("isDotfileNote", () => {
  test("is true for a top-level dotfile", () => {
    expect(isDotfileNote(".realm.md")).toBe(true);
  });

  test("is true for a dotfile nested inside a Realm", () => {
    expect(isDotfileNote("Coding/.realm.md")).toBe(true);
  });

  test("checks every path segment, not only the last", () => {
    expect(isDotfileNote("Coding/.hidden/Note.md")).toBe(true);
  });

  test("is false for an ordinary note, including one inside a Project folder", () => {
    expect(isDotfileNote("Coding/Projects/Launch/index.md")).toBe(false);
  });

  test("is false for the empty path", () => {
    expect(isDotfileNote("")).toBe(false);
  });
});
