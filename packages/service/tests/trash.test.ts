import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, writeFile, mkdir, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  moveToTrash,
  listTrash,
  restoreFromTrash,
  purgeExpired,
  ensureTrashDir,
} from "../src/trash.js";

let testDir: string;
let vault: string;
let cacheDir: string;
let db: Database;

beforeEach(async () => {
  testDir = await mkdtemp(path.join(tmpdir(), "ascend-trash-test-"));
  vault = path.join(testDir, "vault");
  cacheDir = path.join(testDir, "cache");
  await mkdir(vault, { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  db = new Database(":memory:");
});

afterEach(async () => {
  db.close();
  await rm(testDir, { recursive: true, force: true });
});

const getCtx = () => ({ vault, cacheDirectory: cacheDir, database: db });

test("ensureTrashDir creates directory", async () => {
  await ensureTrashDir(cacheDir);
  const stats = await stat(path.join(cacheDir, "trash"));
  expect(stats.isDirectory()).toBe(true);
});

test("moveToTrash moves a note and creates manifest", async () => {
  await writeFile(path.join(vault, "note.md"), "# Note\n\nContent", "utf8");
  
  const entry = await moveToTrash(getCtx(), "note.md", "note", "note-123");
  
  expect(entry.id).toBeDefined();
  expect(entry.originalPath).toBe("note.md");
  expect(entry.kind).toBe("note");
  expect(entry.noteId).toBe("note-123");
  
  await expect(stat(path.join(vault, "note.md"))).rejects.toThrow();
  
  const trashContent = await readFile(path.join(cacheDir, "trash", entry.id, "manifest.json"), "utf8");
  const manifest = JSON.parse(trashContent);
  expect(manifest.id).toBe(entry.id);
});

test("moveToTrash moves a folder", async () => {
  await mkdir(path.join(vault, "folder"), { recursive: true });
  await writeFile(path.join(vault, "folder", "inner.md"), "inner", "utf8");
  
  const entry = await moveToTrash(getCtx(), "folder", "folder");
  
  expect(entry.kind).toBe("folder");
  await expect(stat(path.join(vault, "folder"))).rejects.toThrow();
});

test("listTrash returns entries sorted by date", async () => {
  await writeFile(path.join(vault, "a.md"), "a", "utf8");
  await writeFile(path.join(vault, "b.md"), "b", "utf8");
  
  const e1 = await moveToTrash(getCtx(), "a.md", "note");
  await new Promise(r => setTimeout(r, 10));
  const e2 = await moveToTrash(getCtx(), "b.md", "note");
  
  const list = await listTrash(getCtx());
  expect(list.length).toBe(2);
  expect(list[0]!.id).toBe(e2.id);
  expect(list[1]!.id).toBe(e1.id);
});

test("restoreFromTrash restores note to original path", async () => {
  await writeFile(path.join(vault, "note.md"), "# Note\n\nContent", "utf8");
  const entry = await moveToTrash(getCtx(), "note.md", "note");
  
  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result.ok).toBe(true);
  
  const content = await readFile(path.join(vault, "note.md"), "utf8");
  expect(content).toBe("# Note\n\nContent");
  
  const list = await listTrash(getCtx());
  expect(list.length).toBe(0);
});

test("restoreFromTrash handles collision with unique name", async () => {
  await writeFile(path.join(vault, "note.md"), "original", "utf8");
  const entry = await moveToTrash(getCtx(), "note.md", "note");
  await writeFile(path.join(vault, "note.md"), "new content", "utf8");
  
  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result.ok).toBe(true);
  expect(result.message).toContain("note (1).md");
  
  const restored = await readFile(path.join(vault, "note (1).md"), "utf8");
  expect(restored).toBe("original");
});

test("restoreFromTrash fails for non-existent entry", async () => {
  const result = await restoreFromTrash(getCtx(), "non-existent-id");
  expect(result.ok).toBe(false);
  expect(result.message).toBe("Trash entry not found");
});

test("moveToTrash inbox-block kind works", async () => {
  await mkdir(path.join(vault, "Core"), { recursive: true });
  await writeFile(path.join(vault, "Core", "Inbox.md"), "item 1\n\nitem 2", "utf8");
  
  const entry = await moveToTrash(getCtx(), "Core/Inbox.md", "inbox-block");
  expect(entry.kind).toBe("inbox-block");
});
