/**
 * Trash operations for the vault.
 * Deleted notes, folders, and inbox blocks go to <cache>/trash/<timestamp>-<slug>/
 * with a manifest.json. After retention period, entries are sent to OS trash.
 */

// The default export rather than named imports, so a test can make one call
// fail and check what a half-finished trash leaves behind.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { TrashEntry } from "@ascend/shared";
import { resolveVaultEntry, type VaultPathKind } from "./vault-path.js";
import { reindexNote, scanVault } from "./indexer.js";
import { withFileLock } from "./write-lock.js";

/** What every trash operation needs: the vault, the cache that holds the trash, and the index. */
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
      await fs.readFile(path.join(trashDir, entryId, "manifest.json"), "utf8"),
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

/**
 * Moves a note or folder out of the vault into a new trash entry, and returns
 * the entry's manifest. Throws, leaving the vault untouched, when the path is
 * refused or the entry cannot be written.
 */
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
  await fs.mkdir(trashDir, { recursive: true });

  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  const slug = slugify(source.relative);
  const entryId = `${timestamp}-${slug}-${randomUUID().slice(0, 8)}`;
  const entryDir = path.join(trashDir, entryId);
  await fs.mkdir(entryDir, { recursive: true });

  const contentPath = path.join(entryDir, CONTENT);

  const manifest: TrashEntry = {
    id: entryId,
    originalPath: source.relative,
    deletedAt: now.toISOString(),
    kind,
    noteId: noteId ?? undefined,
    contentPath: "content",
  };

  // The manifest goes first. An entry without one is invisible and cannot be
  // restored, so moving the note before the manifest was safely on disk could
  // lose it; a manifest without content is only an empty entry, and a restore
  // of it reports failure. Either step failing takes the entry folder away
  // again and leaves the note where it was.
  try {
    await fs.writeFile(path.join(entryDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
    // Under the note's lock, so a save or a tick cannot land on the old path
    // just after the note left it and bring it back.
    await withFileLock(source.absolute, () => fs.rename(source.absolute, contentPath));
  } catch (error) {
    await fs.rm(entryDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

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
  await fs.mkdir(entryDir, { recursive: true });
  await fs.writeFile(path.join(entryDir, "content"), content.endsWith("\n") ? content : `${content}\n`, "utf8");

  const manifest: TrashEntry = {
    id: entryId,
    originalPath,
    deletedAt: now.toISOString(),
    kind,
    noteId: undefined,
    contentPath: "content",
  };
  await fs.writeFile(path.join(entryDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}

/** Every readable trash entry, newest first. */
export async function listTrash(ctx: TrashContext): Promise<TrashEntry[]> {
  const trashDir = getTrashDir(ctx.cacheDirectory);
  try {
    const entries = await fs.readdir(trashDir);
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

/** True when something already sits at `absolute`; throws when that cannot be checked. */
async function exists(absolute: string): Promise<boolean> {
  try {
    await fs.stat(absolute);
    return true;
  } catch (error) {
    // Only a name that does not exist is free. Treating a name that could not
    // be checked as free would let the rename below replace what is there.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The first free sibling of `absolute`: `Inbox.md`, then `Inbox (1).md`, and
 * so on. `path.parse` keeps a name with no extension whole, which slicing by
 * the extension's length did not: `slice(0, -0)` is the empty string.
 */
async function freeSibling(absolute: string): Promise<string> {
  const { dir, name, ext } = path.parse(absolute);
  let candidate = absolute;
  for (let counter = 1; await exists(candidate); counter++) {
    candidate = path.join(dir, `${name} (${counter})${ext}`);
  }
  return candidate;
}

/**
 * Moves a trash entry's content back into the vault and reindexes it.
 *
 * A note or a folder goes back to exactly its original path, and is refused
 * when something now lives there: overwriting would destroy whatever the user
 * made since. The entry stays in the trash, so nothing is lost and the restore
 * can be tried again once the path is free. An inbox block is the exception —
 * its original path is `Core/Inbox.md`, which always exists — so it becomes a
 * note of its own beside the inbox.
 *
 * `ok` is true only once the content is back on disk, and the entry is
 * removed only after that.
 */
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

  try {
    if (!(await exists(sourcePath))) {
      return { ok: false, message: "Restore failed: the entry's content is missing from the trash" };
    }
    let finalTarget = target.absolute;
    if (manifest.kind === "inbox-block") {
      finalTarget = await freeSibling(target.absolute);
    } else if (await exists(finalTarget)) {
      return {
        ok: false,
        message: `${target.relative} already exists. Move or rename it, then restore again.`,
      };
    }

    await fs.mkdir(path.dirname(finalTarget), { recursive: true });
    // rename keeps the bytes exactly as they were trashed. On Windows it would
    // replace an existing file, which is why the target was checked above.
    await fs.rename(sourcePath, finalTarget);
    const restored = path.relative(ctx.vault, finalTarget).split(path.sep).join("/");

    // The content is back, so a reindex or cleanup failure must not turn this
    // into a reported failure: the next rescan picks the note up regardless.
    if (manifest.kind === "folder") {
      await scanVault(ctx.database, ctx.vault).catch(() => undefined);
    } else {
      await reindexNote(ctx.database, ctx.vault, restored).catch(() => undefined);
    }
    await fs.rm(entryDir, { recursive: true, force: true }).catch(() => undefined);

    return { ok: true, message: `Restored to ${restored}` };
  } catch (error) {
    return { ok: false, message: `Restore failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * The command that sends one file or folder to the OS trash. Every platform
 * receives the path as data — PowerShell through the `ASCEND_TRASH_PATH`
 * environment variable, osascript and gio as an argument — and none splices it
 * into script text, where a quote in a file name would become code.
 */
export function osTrashCommand(platform: NodeJS.Platform, absPath: string): string[] {
  if (platform === "win32") {
    // The old script never worked: `0x4 | 0x10` is a pipeline in PowerShell,
    // not a bitwise OR, so it failed to parse, and MoveHere on the item's own
    // parent folder would only have moved it onto itself. The VisualBasic
    // FileSystem API sends a file or a folder to the Recycle Bin and throws on
    // failure. The path still arrives through the environment, never the
    // script text, so no quoting can break out of it.
    const recycle =
      "[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin";
    return [
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "try { Add-Type -AssemblyName Microsoft.VisualBasic; $p = $env:ASCEND_TRASH_PATH; " +
        `if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, ${recycle}) } ` +
        `elseif (Test-Path -LiteralPath $p -PathType Leaf) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, ${recycle}) } ` +
        "else { exit 2 } } catch { [Console]::Error.WriteLine($_); exit 1 }",
    ];
  }
  if (platform === "darwin") {
    // AppleScript has no `$ENV:` syntax. The old script handed Finder that
    // literal text, so every purge on macOS failed. `on run argv` takes the
    // path as a script argument instead.
    return [
      "osascript",
      "-e",
      "on run argv",
      "-e",
      'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)',
      "-e",
      "end run",
      absPath,
    ];
  }
  return ["gio", "trash", absPath];
}

async function sendToOsTrash(absPath: string): Promise<{ ok: boolean; message: string }> {
  const { spawn } = await import("bun");
  const proc = spawn(osTrashCommand(process.platform, absPath), {
    env: { ...process.env, ASCEND_TRASH_PATH: absPath },
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    return { ok: false, message: `OS trash failed: ${stderr}` };
  }
  return { ok: true, message: process.platform === "win32" ? "Sent to Recycle Bin" : "Sent to Trash" };
}

/**
 * Sends every entry older than the retention period to the OS trash and
 * removes it from the Ascend trash.
 */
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
        await fs.rm(entryDir, { recursive: true, force: true });
        purged++;
      } else {
        failed++;
        console.warn(`Failed to send to OS trash: ${result.message}`);
      }
    }
  }

  return { purged, failed };
}

/** Creates the trash folder under the cache if it is not there yet. */
export async function ensureTrashDir(cacheDirectory: string): Promise<void> {
  await fs.mkdir(getTrashDir(cacheDirectory), { recursive: true });
}
