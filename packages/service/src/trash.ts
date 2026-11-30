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
import { resolveVaultEntry, type VaultPathKind } from "./vault-path.js";
import { withFileLock } from "./write-lock.js";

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

/** Every entry keeps its payload under this one name; a manifest naming anything else is refused. */
const CONTENT = "content";

/**
 * What an entry id may look like. Ids are made here from a timestamp, a slug
 * and a random suffix, so anything with a separator or a bare `.`/`..` did not
 * come from this module and would walk out of the trash folder.
 */
function isEntryId(value: unknown): value is string {
  return typeof value === "string" && /^[\w.-]+$/.test(value) && value !== "." && value !== "..";
}

/** A note or an inbox block is restored as a note; a folder may be any vault entry. */
function guardKind(kind: TrashEntry["kind"]): VaultPathKind {
  return kind === "folder" ? "entry" : "note";
}

/**
 * Reads one entry's manifest, or nothing when it is missing or does not
 * describe the folder it sits in. The manifest lives in the cache, which is
 * outside the vault but still writable by anything that can write files, so
 * its fields are checked rather than trusted.
 */
async function readManifest(trashDir: string, entryId: string): Promise<TrashEntry | undefined> {
  try {
    const manifest = JSON.parse(
      await readFile(path.join(trashDir, entryId, "manifest.json"), "utf8"),
    ) as Partial<TrashEntry>;
    if (manifest.id !== entryId || manifest.contentPath !== CONTENT) return undefined;
    if (typeof manifest.originalPath !== "string" || typeof manifest.deletedAt !== "string") {
      return undefined;
    }
    return manifest as TrashEntry;
  } catch {
    return undefined;
  }
}

export async function moveToTrash(
  ctx: TrashContext,
  relPath: string,
  kind: "note" | "folder" | "inbox-block",
  noteId?: string,
  now = new Date(),
): Promise<TrashEntry> {
  // Resolved before anything is created, so a refused path leaves no empty
  // entry behind, and the manifest records the canonical path a restore will
  // check again.
  const source = await resolveVaultEntry(ctx.vault, relPath, guardKind(kind));
  const trashDir = getTrashDir(ctx.cacheDirectory);
  await mkdir(trashDir, { recursive: true });

  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  const slug = slugify(source.relative);
  const entryId = `${timestamp}-${slug}-${randomUUID().slice(0, 8)}`;
  const entryDir = path.join(trashDir, entryId);
  await mkdir(entryDir, { recursive: true });

  const contentPath = path.join(entryDir, CONTENT);

  // Under the note's lock, so a save or a tick cannot land on the old path
  // just after the note left it and bring it back.
  await withFileLock(source.absolute, () => rename(source.absolute, contentPath));

  const manifest: TrashEntry = {
    id: entryId,
    originalPath: source.relative,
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
      if (!isEntryId(entry)) continue;
      const manifest = await readManifest(trashDir, entry);
      if (manifest) results.push(manifest);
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
  // A malformed id is a bad request, not a missing entry, so it throws and
  // the route answers 400.
  if (!isEntryId(entryId)) throw new Error("Invalid trash entry id");
  const trashDir = getTrashDir(ctx.cacheDirectory);
  const entryDir = path.join(trashDir, entryId);

  const manifest = await readManifest(trashDir, entryId);
  if (!manifest) return { ok: false, message: "Trash entry not found" };

  const sourcePath = path.join(entryDir, CONTENT);
  // The original path goes through the same guard as a live request: a
  // manifest is a file, and a file can be edited.
  const target = await resolveVaultEntry(ctx.vault, manifest.originalPath, guardKind(manifest.kind)).catch(
    () => undefined,
  );
  if (!target) return { ok: false, message: "That entry's original path is not in the vault" };
  const targetPath = target.absolute;

  try {
    await mkdir(path.dirname(targetPath), { recursive: true });
    
    let finalTarget = targetPath;
    let counter = 1;
    while (true) {
      // Only a name that does not exist is free. A rename onto a name that
      // could not be checked would replace whatever is there.
      try {
        await stat(finalTarget);
        const ext = path.extname(targetPath);
        const base = targetPath.slice(0, -ext.length);
        finalTarget = `${base} (${counter})${ext}`;
        counter++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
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