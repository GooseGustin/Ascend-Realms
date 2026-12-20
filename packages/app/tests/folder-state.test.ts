import { describe, expect, test } from "bun:test";
import {
  ancestorFolders,
  folderIsOpen,
  foldersToReveal,
  pruneFolders,
  remapPathKeys,
  revealNote,
  withFolder,
} from "../src/explorer/folderState";

describe("ancestorFolders", () => {
  test("lists the folders above a note, outermost first, without the Realm root", () => {
    expect(ancestorFolders("Studying/Notes/Week 1/a.md")).toEqual(["Studying/Notes", "Studying/Notes/Week 1"]);
    expect(ancestorFolders("Studying/a.md")).toEqual([]);
  });
});

describe("foldersToReveal", () => {
  test("is the union of every open note's folders, skipping nulls", () => {
    expect([...foldersToReveal(["R/a/x.md", null, "R/a/b/y.md", "R/z.md"])].sort()).toEqual(["R/a", "R/a/b"]);
  });
});

describe("folderIsOpen", () => {
  const revealed = new Set(["R/a"]);
  test("an untouched folder follows the default: closed unless an open note is inside", () => {
    expect(folderIsOpen({}, "R/a", revealed)).toBe(true);
    expect(folderIsOpen({}, "R/b", revealed)).toBe(false);
  });
  test("the user's choice wins both ways", () => {
    expect(folderIsOpen({ "R/a": false }, "R/a", revealed)).toBe(false);
    expect(folderIsOpen({ "R/b": true }, "R/b", revealed)).toBe(true);
  });
  test("a folder named like an Object property is not a choice", () => {
    expect(folderIsOpen({}, "constructor", new Set())).toBe(false);
  });
});

describe("revealNote", () => {
  test("opens the folders above the note and leaves the others as they were", () => {
    const before = { "R/other": true, "R/a": false, "R/shut": false };
    expect(revealNote(before, "R/a/b/n.md")).toEqual({
      "R/other": true,
      "R/a": true,
      "R/shut": false,
      "R/a/b": true,
    });
  });
  test("returns the same object when everything above is already open", () => {
    const before = { "R/a": true };
    expect(revealNote(before, "R/a/n.md")).toBe(before);
  });
});

describe("withFolder and pruneFolders", () => {
  test("withFolder records a choice and keeps the object when it is unchanged", () => {
    const before = { "R/a": true };
    expect(withFolder(before, "R/a", true)).toBe(before);
    expect(withFolder(before, "R/a", false)).toEqual({ "R/a": false });
    expect(withFolder(before, "R/b", false)).toEqual({ "R/a": true, "R/b": false });
  });
  test("pruneFolders drops folders that hold no file any more", () => {
    const choices = { "R/a": true, "R/gone": false };
    expect(pruneFolders(choices, ["R/a/n.md", "R/top.md"])).toEqual({ "R/a": true });
    const same = { "R/a": true };
    expect(pruneFolders(same, ["R/a/n.md"])).toBe(same);
  });
});

describe("remapPathKeys", () => {
  const record = { "R/a": 1, "R/a/b": 2, "R/ab": 3, "R/n.md": 4 };
  test("moves a folder's own key and everything beneath it, but not a sibling with the same prefix", () => {
    expect(remapPathKeys(record, "R/a", "R/c")).toEqual({ "R/c": 1, "R/c/b": 2, "R/ab": 3, "R/n.md": 4 });
  });
  test("renames a single note", () => {
    expect(remapPathKeys(record, "R/n.md", "R/m.md")).toEqual({ "R/a": 1, "R/a/b": 2, "R/ab": 3, "R/m.md": 4 });
  });
  test("drops the keys when the path was deleted", () => {
    expect(remapPathKeys(record, "R/a", null)).toEqual({ "R/ab": 3, "R/n.md": 4 });
  });
});
