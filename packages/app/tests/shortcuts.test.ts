import { describe, expect, test } from "bun:test";
import { shortcutFor, type KeyChord } from "../src/shortcuts";
import { ApiError, describeError } from "../src/api";
import { treeKeyMove, type TreeRow } from "../src/explorer/treeKeys";
import { switcherCandidates } from "../src/notes/NoteSwitcher";

/** A key with no modifiers unless the test adds some. */
function chord(key: string, modifiers: Partial<Omit<KeyChord, "key">> = {}): KeyChord {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers };
}

describe("shortcutFor", () => {
  test("Ctrl and Cmd both act as Mod", () => {
    expect(shortcutFor(chord("p", { ctrlKey: true }))).toEqual({ type: "switcher" });
    expect(shortcutFor(chord("p", { metaKey: true }))).toEqual({ type: "switcher" });
  });

  test("maps K to search and S to save", () => {
    expect(shortcutFor(chord("k", { ctrlKey: true }))).toEqual({ type: "search" });
    expect(shortcutFor(chord("s", { metaKey: true }))).toEqual({ type: "save" });
  });

  test("is not fooled by Caps Lock", () => {
    expect(shortcutFor(chord("S", { ctrlKey: true }))).toEqual({ type: "save" });
  });

  test("maps Mod+1..9 to the Realm with that number", () => {
    expect(shortcutFor(chord("1", { ctrlKey: true }))).toEqual({ type: "realm", number: 1 });
    expect(shortcutFor(chord("9", { metaKey: true }))).toEqual({ type: "realm", number: 9 });
    expect(shortcutFor(chord("0", { ctrlKey: true }))).toBeNull();
  });

  test("bare Escape closes the panel; a modified Escape does not", () => {
    expect(shortcutFor(chord("Escape"))).toEqual({ type: "close-panel" });
    expect(shortcutFor(chord("Escape", { shiftKey: true }))).toBeNull();
  });

  test("leaves plain typing, Alt and Shift combinations alone", () => {
    expect(shortcutFor(chord("p"))).toBeNull();
    expect(shortcutFor(chord("k", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(shortcutFor(chord("s", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(shortcutFor(chord("z", { ctrlKey: true }))).toBeNull();
  });
});

describe("describeError", () => {
  test("names what failed and carries the Service's reason", () => {
    const report = describeError(new ApiError(404, "Note not found"), "Unable to open Core/a.md");
    expect(report.message).toBe("Unable to open Core/a.md: Note not found");
    expect(report.hint).toContain("rescan");
  });

  test("says to reload on an expired session", () => {
    expect(describeError(new ApiError(401, "Unauthorized"), "x").hint).toContain("Reload");
  });

  test("says the Service is not answering when fetch itself failed", () => {
    const report = describeError(new TypeError("Failed to fetch"), "Unable to save");
    expect(report.message).toBe("Unable to save: the Service is not answering.");
    expect(report.hint).toContain("bun run start");
  });
});

describe("treeKeyMove", () => {
  // Inbox, an open folder with two notes, a closed folder, a note.
  const rows: TreeRow[] = [
    { level: 1, expanded: undefined },
    { level: 1, expanded: true },
    { level: 2, expanded: undefined },
    { level: 2, expanded: undefined },
    { level: 1, expanded: false },
    { level: 1, expanded: undefined },
  ];

  test("Up and Down step and stop at either end", () => {
    expect(treeKeyMove(rows, 0, "ArrowDown")).toEqual({ focus: 1 });
    expect(treeKeyMove(rows, 5, "ArrowDown")).toEqual({ focus: 5 });
    expect(treeKeyMove(rows, 0, "ArrowUp")).toEqual({ focus: 0 });
  });

  test("Home and End jump", () => {
    expect(treeKeyMove(rows, 3, "Home")).toEqual({ focus: 0 });
    expect(treeKeyMove(rows, 1, "End")).toEqual({ focus: 5 });
  });

  test("Right opens a closed folder, then steps into an open one", () => {
    expect(treeKeyMove(rows, 4, "ArrowRight")).toEqual({ toggle: 4 });
    expect(treeKeyMove(rows, 1, "ArrowRight")).toEqual({ focus: 2 });
    expect(treeKeyMove(rows, 5, "ArrowRight")).toBeNull();
  });

  test("Left closes an open folder, or climbs to the parent", () => {
    expect(treeKeyMove(rows, 1, "ArrowLeft")).toEqual({ toggle: 1 });
    expect(treeKeyMove(rows, 3, "ArrowLeft")).toEqual({ focus: 1 });
    expect(treeKeyMove(rows, 0, "ArrowLeft")).toBeNull();
  });

  test("lets every other key through", () => {
    expect(treeKeyMove(rows, 0, "a")).toBeNull();
  });
});

describe("switcherCandidates", () => {
  const files = [
    "Core/Goals.md",
    "Coding/.realm.md",
    "Coding/api.md",
    "Coding/drill.md",
    "Writing/draft.md",
  ];

  test("with no query, lists recent notes then open tabs, without repeats", () => {
    expect(switcherCandidates(["Coding/api.md"], ["Core/Goals.md", "Coding/api.md"], files, "")).toEqual(
      ["Coding/api.md", "Core/Goals.md"],
    );
  });

  test("a query widens to every note, recent first, and skips dotfiles", () => {
    expect(switcherCandidates(["Writing/draft.md"], [], files, "dr")).toEqual([
      "Writing/draft.md",
      "Coding/drill.md",
    ]);
    expect(switcherCandidates([], [], files, "realm")).toEqual([]);
  });

  test("matches case-insensitively on the path", () => {
    expect(switcherCandidates([], [], files, "GOALS")).toEqual(["Core/Goals.md"]);
  });
});
