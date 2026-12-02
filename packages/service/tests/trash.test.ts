import { test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import fs, { mkdtemp, rm, writeFile, mkdir, stat, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  moveToTrash,
  listTrash,
  restoreFromTrash,
  purgeExpired,
  ensureTrashDir,
  trashText,
  osTrashCommand,
} from "../src/trash.js";
import { migrateDatabase } from "../src/migrate.js";
import { reindexNote } from "../src/indexer.js";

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
  // Restore reindexes what it puts back, so the cache needs its real schema.
  await migrateDatabase(db, path.resolve(import.meta.dirname, "..", "src", "db", "schema"));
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

test("restoreFromTrash refuses to overwrite a note that now holds the original path", async () => {
  await writeFile(path.join(vault, "note.md"), "original", "utf8");
  const entry = await moveToTrash(getCtx(), "note.md", "note");
  await writeFile(path.join(vault, "note.md"), "new content", "utf8");

  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result.ok).toBe(false);
  expect(result.message).toContain("note.md");

  // Neither side is lost: the live note is untouched and the entry is still restorable.
  expect(await readFile(path.join(vault, "note.md"), "utf8")).toBe("new content");
  expect((await listTrash(getCtx())).map((e) => e.id)).toEqual([entry.id]);
  expect(await readFile(path.join(cacheDir, "trash", entry.id, "content"), "utf8")).toBe("original");
});

test("restoreFromTrash round-trips a note's exact bytes and reindexes it", async () => {
  const bytes = "---\ntitle: Caf\u00E9\n---\r\n- [ ] keep me\r\nno trailing newline";
  await mkdir(path.join(vault, "Work", "Deep"), { recursive: true });
  await writeFile(path.join(vault, "Work", "Deep", "plan.md"), bytes, "utf8");
  await reindexNote(db, vault, "Work/Deep/plan.md");

  const entry = await moveToTrash(getCtx(), "Work/Deep/plan.md", "note");
  db.run("DELETE FROM notes WHERE path = ?", ["Work/Deep/plan.md"]);
  // The parent folder going too must not stop the restore.
  await rm(path.join(vault, "Work"), { recursive: true, force: true });

  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result).toEqual({ ok: true, message: "Restored to Work/Deep/plan.md" });
  expect(await readFile(path.join(vault, "Work", "Deep", "plan.md"))).toEqual(Buffer.from(bytes, "utf8"));
  expect(db.query("SELECT path FROM notes WHERE path = ?").get("Work/Deep/plan.md")).toEqual({
    path: "Work/Deep/plan.md",
  });
  await expect(stat(path.join(cacheDir, "trash", entry.id))).rejects.toThrow();
});

test("restoreFromTrash round-trips a folder and reindexes the notes inside it", async () => {
  await mkdir(path.join(vault, "Archive", "sub"), { recursive: true });
  await writeFile(path.join(vault, "Archive", "a.md"), "alpha", "utf8");
  await writeFile(path.join(vault, "Archive", "sub", "b.md"), "beta", "utf8");

  const entry = await moveToTrash(getCtx(), "Archive", "folder");
  await expect(stat(path.join(vault, "Archive"))).rejects.toThrow();

  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result.ok).toBe(true);
  expect(await readFile(path.join(vault, "Archive", "a.md"), "utf8")).toBe("alpha");
  expect(await readFile(path.join(vault, "Archive", "sub", "b.md"), "utf8")).toBe("beta");
  const indexed = (db.query("SELECT path FROM notes ORDER BY path").all() as { path: string }[]).map(
    (row) => row.path,
  );
  expect(indexed).toEqual(["Archive/a.md", "Archive/sub/b.md"]);
  expect(await listTrash(getCtx())).toEqual([]);
});

test("restoreFromTrash refuses a folder whose original path is taken", async () => {
  await mkdir(path.join(vault, "Archive"), { recursive: true });
  await writeFile(path.join(vault, "Archive", "a.md"), "alpha", "utf8");
  const entry = await moveToTrash(getCtx(), "Archive", "folder");
  await mkdir(path.join(vault, "Archive"), { recursive: true });

  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result.ok).toBe(false);
  expect(await readdir(path.join(vault, "Archive"))).toEqual([]);
  expect((await listTrash(getCtx())).length).toBe(1);
});

test("restoreFromTrash reports failure when the content has gone missing", async () => {
  await writeFile(path.join(vault, "note.md"), "x", "utf8");
  const entry = await moveToTrash(getCtx(), "note.md", "note");
  await rm(path.join(cacheDir, "trash", entry.id, "content"));

  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result.ok).toBe(false);
  await expect(stat(path.join(vault, "note.md"))).rejects.toThrow();
});

test("restoreFromTrash puts an inbox block beside the inbox, never over it", async () => {
  await mkdir(path.join(vault, "Core"), { recursive: true });
  await writeFile(path.join(vault, "Core", "Inbox.md"), "live inbox\n", "utf8");
  const entry = await trashText(getCtx(), "Core/Inbox.md", "dropped item", "inbox-block");

  const result = await restoreFromTrash(getCtx(), entry.id);
  expect(result).toEqual({ ok: true, message: "Restored to Core/Inbox (1).md" });
  expect(await readFile(path.join(vault, "Core", "Inbox.md"), "utf8")).toBe("live inbox\n");
  expect(await readFile(path.join(vault, "Core", "Inbox (1).md"), "utf8")).toBe("dropped item\n");
});

test("a failed manifest write leaves the note where it was and no entry behind", async () => {
  await writeFile(path.join(vault, "note.md"), "keep", "utf8");
  const spy = spyOn(fs, "writeFile").mockRejectedValue(new Error("disk full"));
  try {
    await expect(moveToTrash(getCtx(), "note.md", "note")).rejects.toThrow("disk full");
  } finally {
    spy.mockRestore();
  }
  expect(await readFile(path.join(vault, "note.md"), "utf8")).toBe("keep");
  expect(await readdir(path.join(cacheDir, "trash"))).toEqual([]);
});

test("the macOS purge hands osascript the path itself, not a PowerShell variable", () => {
  const command = osTrashCommand("darwin", "/Users/me/vault/.ascend/trash/x/content");
  expect(command[0]).toBe("osascript");
  expect(command.join(" ")).not.toContain("$ENV");
  expect(command[command.length - 1]).toBe("/Users/me/vault/.ascend/trash/x/content");
});

test("the Windows purge sends to the Recycle Bin and takes the path from the environment", () => {
  const command = osTrashCommand("win32", "C:\\vault\\.ascend\\trash\\x\\content");
  const script = command[command.length - 1] ?? "";
  expect(command[0]).toBe("powershell");
  expect(script).toContain("SendToRecycleBin");
  expect(script).toContain("$env:ASCEND_TRASH_PATH");
  expect(script).not.toContain("C:\\vault");
  // `|` inside a method call is a pipeline in PowerShell and fails to parse.
  expect(script).not.toMatch(/0x\w+\s*\|/);
});

test.skipIf(process.platform !== "win32")("the Windows purge script parses in PowerShell", async () => {
  const script = osTrashCommand("win32", "unused").at(-1) ?? "";
  const check =
    "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:ASCEND_SCRIPT, [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { [Console]::Error.WriteLine($_.Message) }; exit 1 }";
  const proc = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command", check], {
    env: { ...process.env, ASCEND_SCRIPT: script },
    stderr: "pipe",
  });
  const code = await proc.exited;
  expect(await new Response(proc.stderr).text()).toBe("");
  expect(code).toBe(0);
}, 30_000);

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
