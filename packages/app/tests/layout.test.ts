import { describe, expect, test } from "bun:test";
import type { Realm } from "@ascend/shared";
import { isDotfileNote, widgetIsOpen, widgetsFor, withWidgetCollapsed, type WidgetConfig } from "../src/layout";

describe("widget collapse state", () => {
  test("a widget with no saved state starts from its open: in .realm.md", () => {
    expect(widgetIsOpen({}, "Coding", "notes", true)).toBe(true);
    expect(widgetIsOpen({}, "Coding", "notes", false)).toBe(false);
    // Saved state for another Realm or widget says nothing about this one.
    const collapsed = { Writing: { notes: true }, Coding: { "task-pool": true } };
    expect(widgetIsOpen(collapsed, "Coding", "notes", true)).toBe(true);
  });

  test("saved state wins over open: in both directions", () => {
    expect(widgetIsOpen({ Coding: { notes: true } }, "Coding", "notes", true)).toBe(false);
    expect(widgetIsOpen({ Coding: { notes: false } }, "Coding", "notes", false)).toBe(true);
  });

  test("a toggle saves one widget and leaves every other entry alone", () => {
    const before = { Coding: { notes: true }, Writing: { notes: false } };
    const after = withWidgetCollapsed(before, "Coding", "task-pool", true);
    expect(after).toEqual({ Coding: { notes: true, "task-pool": true }, Writing: { notes: false } });
    expect(before).toEqual({ Coding: { notes: true }, Writing: { notes: false } });
    expect(withWidgetCollapsed({}, "Core", "notes", false)).toEqual({ Core: { notes: false } });
  });
});

/** A Realm shaped just enough to exercise widgetsFor's config.widgets branch. */
function realmWith(widgets: unknown): Realm {
  return { path: "Coding", name: "Coding", config: { widgets } };
}

describe("widgetsFor", () => {
  test("returns the default pair when the Realm itself is undefined", () => {
    expect(widgetsFor(undefined)).toEqual<WidgetConfig[]>([
      { id: "notes", key: "notes", open: true, span: "full" },
      { id: "task-pool", key: "task-pool", open: true, span: "full" },
    ]);
  });

  test("returns the default pair when .realm.md declares no widgets key", () => {
    expect(widgetsFor(realmWith(undefined))).toEqual<WidgetConfig[]>([
      { id: "notes", key: "notes", open: true, span: "full" },
      { id: "task-pool", key: "task-pool", open: true, span: "full" },
    ]);
  });

  test("returns the default pair when widgets is present but malformed", () => {
    // A hand-edited .realm.md could easily have this typo'd as a string.
    const realm = realmWith("notes, task-pool");
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "notes", key: "notes", open: true, span: "full" },
      { id: "task-pool", key: "task-pool", open: true, span: "full" },
    ]);
  });

  test("honours a declared list, defaulting open to true and span to full", () => {
    const realm = realmWith([{ id: "notes" }, { id: "backlinks", key: "backlinks", open: false, span: "half" }]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "notes", key: "notes", open: true, span: "full" },
      { id: "backlinks", key: "backlinks", open: false, span: "half" },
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
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([{ id: "notes", key: "notes", open: true, span: "full" }]);
  });

  test("clamps any span outside half/third to full", () => {
    const realm = realmWith([
      { id: "garden", span: "third" },
      { id: "chart", span: "quarter" }, // not a real Span value
      { id: "gallery" }, // no span declared
    ]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "garden", key: "garden", open: true, span: "third" },
      { id: "chart", key: "chart", open: true, span: "full" },
      { id: "gallery", key: "gallery", open: true, span: "full" },
    ]);
  });
});

describe("collapse keys that name Object.prototype members", () => {
  test("are read as saved state only when the Realm saved them", () => {
    const collapsed = { Coding: {} as Record<string, boolean> };
    expect(widgetIsOpen(collapsed, "Coding", "constructor", true)).toBe(true);
    expect(widgetIsOpen(collapsed, "Coding", "toString", true)).toBe(true);
    expect(widgetIsOpen({}, "constructor", "notes", false)).toBe(false);
    const saved = withWidgetCollapsed({}, "Coding", "constructor", true);
    expect(widgetIsOpen(saved, "Coding", "constructor", true)).toBe(false);
  });
});

describe("widget instances (ADR-0035)", () => {
  test("two entries of one widget with their own keys are two widgets, each with its options", () => {
    const realm = realmWith([
      { id: "flashcards", span: "half" },
      { id: "flashcards", key: "anatomy", title: "Anatomy", span: "half", source: "Coding/Anatomy/" },
    ]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([
      { id: "flashcards", key: "flashcards", open: true, span: "half" },
      {
        id: "flashcards",
        key: "anatomy",
        open: true,
        span: "half",
        title: "Anatomy",
        source: "Coding/Anatomy/",
      },
    ]);
  });

  test("an entry with no key is keyed by its id, so its saved collapse state still applies", () => {
    const [notes] = widgetsFor(realmWith([{ id: "notes" }]));
    expect(notes?.key).toBe("notes");
    expect(widgetIsOpen({ Coding: { notes: true } }, "Coding", notes?.key ?? "", true)).toBe(false);
  });

  test("ignores options it does not know, and options of the wrong type", () => {
    const realm = realmWith([{ id: "chart", key: 7, title: "", source: ["x"], series: "weekly" }]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([{ id: "chart", key: "chart", open: true, span: "full" }]);
  });

  test("keeps the first of two entries that share a key, since they would share their state", () => {
    const realm = realmWith([
      { id: "notes", span: "half" },
      { id: "notes", span: "full" },
      { id: "backlinks", key: "notes" },
    ]);
    expect(widgetsFor(realm)).toEqual<WidgetConfig[]>([{ id: "notes", key: "notes", open: true, span: "half" }]);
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
