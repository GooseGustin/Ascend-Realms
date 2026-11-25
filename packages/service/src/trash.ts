/**
 * Trash operations for the vault.
 * Deleted notes, folders, and inbox blocks go to <cache>/trash/<timestamp>-<slug>/
 * with a manifest.json. After retention period, entries are sent to OS trash.
 */

import { mkdir, readdir, rename, rm, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { TrashEntry } from "@ascend/shared";

export interface TrashContext {
  vault: string;
  cacheDirectory: string;
  database: Database;
}

function getTrashDir(cacheDirectory: string): string {
  return path.join(cacheDirectory, "trash");
}

function slugify(p: string): string {
  return p.replace(/[^a-zA-Z0-9.-]/g, "_").slice(0, 50);
}

export async function moveToTrash(
  ctx: TrashContext,
  relPath: string,
  kind: "note" | "folder" | "inbox-block",
  noteId?: string,
  now = new Date(),
): Promise<TrashEntry> {
  const trashDir = getTrashDir(ctx.cacheDirectory);
  await mkdir(trashDir, { recursive: true });

  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  const slug = slugify(relPath);
  const entryId = `${timestamp}-${slug}-${randomUUID().slice(0, 8)}`;
  const entryDir = path.join(trashDir, entryId);
  await mkdir(entryDir, { recursive: true });

  const sourcePath = path.join(ctx.vault, relPath);
  const contentPath = path.join(entryDir, "content");
  
  await rename(sourcePath, contentPath);

  const manifest: TrashEntry = {
    id: entryId,
    originalPath: relPath,
    deletedAt: now.toISOString(),
    kind,
    noteId: noteId ?? undefined,
    contentPath: "content",
  };

  await writeFile(path.join(entryDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  return manifest;
}

/**
 * Puts a piece of text in the trash rather than a whole file — an inbox block
 * that Drop or the reviewed-item sweep is taking out of `Core/Inbox.md`.
 *
 * The block never existed as a file of its own, so it is written straight into
 * the entry. `originalPath` still names the note it came from, so a restore
 * lands beside the inbox as a note of its own rather than splicing text back
 * into a file that may have moved on since.
 */
export async function trashText(
  ctx: TrashContext,
  originalPath: string,
  content: string,
  kind: "inbox-block",
  now = new Date(),
): Promise<TrashEntry> {
  const trashDir = getTrashDir(ctx.cacheDirectory);
  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  const entryId = `${timestamp}-${slugify(originalPath)}-${randomUUID().slice(0, 8)}`;
  const entryDir = path.join(trashDir, entryId);
  await mkdir(entryDir, { recursive: true });
  await writeFile(path.join(entryDir, "content"), content.endsWith("\n") ? content : `${content}\n`, "utf8");

  const manifest: TrashEntry = {
    id: entryId,
    originalPath,
    deletedAt: now.toISOString(),
    kind,
    noteId: undefined,
    contentPath: "content",
  };
  await writeFile(path.join(entryDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}

export async function listTrash(ctx: TrashContext): Promise<TrashEntry[]> {
  const trashDir = getTrashDir(ctx.cacheDirectory);
  try {
    const entries = await readdir(trashDir);
    const results: TrashEntry[] = [];
    for (const entry of entries) {
      const manifestPath = path.join(trashDir, entry, "manifest.json");
      try {
        const content = await readFile(manifestPath, "utf8");
        const manifest = JSON.parse(content) as TrashEntry;
        results.push(manifest);
      } catch {}
    }
    results.sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime());
    return results;
  } catch {
    return [];
  }
}

export async function restoreFromTrash(
  ctx: TrashContext,
  entryId: string,
): Promise<{ ok: boolean; message: string }> {
  const trashDir = getTrashDir(ctx.cacheDirectory);
  const entryDir = path.join(trashDir, entryId);
  const manifestPath = path.join(entryDir, "manifest.json");

  let manifest: TrashEntry;
  try {
    const content = await readFile(manifestPath, "utf8");
    manifest = JSON.parse(content) as TrashEntry;
  } catch {
    return { ok: false, message: "Trash entry not found" };
  }

  const sourcePath = path.join(entryDir, manifest.contentPath);
  const targetPath = path.join(ctx.vault, manifest.originalPath);

  try {
    await mkdir(path.dirname(targetPath), { recursive: true });
    
    let finalTarget = targetPath;
    let counter = 1;
    while (true) {
      try {
        await stat(finalTarget);
        const ext = path.extname(targetPath);
        const base = targetPath.slice(0, -ext.length);
        finalTarget = `${base} (${counter})${ext}`;
        counter++;
      } catch {
        break;
      }
    }

    await rename(sourcePath, finalTarget);
    await rm(entryDir, { recursive: true, force: true });

    return { ok: true, message: `Restored to ${path.relative(ctx.vault, finalTarget)}` };
  } catch (error) {
    return { ok: false, message: `Restore failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function sendToOsTrash(absPath: string): Promise<{ ok: boolean; message: string }> {
  const { spawn } = await import("bun");
  
  if (process.platform === "win32") {
    const proc = spawn([
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `try { $shell = New-Object -ComObject Shell.Application; $folder = $shell.NameSpace((Get-Item -LiteralPath $env:ASCEND_TRASH_PATH).Parent.FullName); $item = $folder.ParseName((Get-Item -LiteralPath $env:ASCEND_TRASH_PATH).Name); $folder.MoveHere($item, 0x4 | 0x10) } catch { exit 1 }`,
    ], {
      env: { ...process.env, ASCEND_TRASH_PATH: absPath },
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      return { ok: false, message: `PowerShell trash failed: ${stderr}` };
    }
    return { ok: true, message: "Sent to Recycle Bin" };
  } else if (process.platform === "darwin") {
    const proc = spawn(
      ["osascript", "-e", 'tell app "Finder" to delete POSIX file "$ENV:ASCEND_TRASH_PATH"'],
      {
        env: { ...process.env, ASCEND_TRASH_PATH: absPath },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      return { ok: false, message: `osascript trash failed: ${stderr}` };
    }
    return { ok: true, message: "Sent to Trash" };
  } else {
    const proc = spawn(["gio", "trash", absPath]);
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      return { ok: false, message: "gio trash failed" };
    }
    return { ok: true, message: "Sent to Trash" };
  }
}

export async function purgeExpired(
  ctx: TrashContext,
  options: { now?: Date; retentionDays?: number } = {},
): Promise<{ purged: number; failed: number }> {
  const { now = new Date(), retentionDays = 15 } = options;
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  
  const entries = await listTrash(ctx);
  let purged = 0;
  let failed = 0;

  for (const entry of entries) {
    const deletedAt = new Date(entry.deletedAt);
    if (deletedAt < cutoff) {
      const entryDir = path.join(getTrashDir(ctx.cacheDirectory), entry.id);
      const contentPath = path.join(entryDir, entry.contentPath);
      
      const result = await sendToOsTrash(contentPath);
      if (result.ok) {
        await rm(entryDir, { recursive: true, force: true });
        purged++;
      } else {
        failed++;
        console.warn(`Failed to send to OS trash: ${result.message}`);
      }
    }
  }

  return { purged, failed };
}

export async function ensureTrashDir(cacheDirectory: string): Promise<void> {
  await mkdir(getTrashDir(cacheDirectory), { recursive: true });
}