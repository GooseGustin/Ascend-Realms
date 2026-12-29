/**
 * Resolving a halted sync, note by note (ADR-0039).
 *
 * `git.ts` halts the layer on a conflicting pull and resolves nothing. This
 * module is what the user's choices go through afterwards. It never writes
 * conflict markers into a note, and it never decides anything for the user:
 * every conflicted note needs a choice before a single file is touched.
 */

import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ConflictChoice, GitConflict } from "@ascend/shared";
import { isConflictChoice, localDateString } from "@ascend/shared";
import {
  getHaltedPaths,
  gitResume,
  gitStatus,
  operationInProgress,
  probe,
  runGit,
  type GitContext,
} from "./git.js";

/** How much of each side's text the conflict list shows. */
const PREVIEW_CHARS = 1200;

/** `:(literal)` keeps a name with `*` or `[` from being read as a pattern. */
function literal(relative: string): string {
  return `:(literal)${relative}`;
}

/** Whether `rev` has a file at `relative`. */
async function existsAt(context: GitContext, rev: string, relative: string): Promise<boolean> {
  return (await runGit(context, ["cat-file", "-e", `${rev}:${relative}`])).exitCode === 0;
}

/** The text at the start of a file at `rev`, or `undefined` when it is missing or binary. */
async function previewAt(context: GitContext, rev: string, relative: string): Promise<string | undefined> {
  const blob = await runGit(context, ["cat-file", "blob", `${rev}:${relative}`]);
  if (blob.exitCode !== 0 || blob.stdoutBytes.includes(0)) return undefined;
  return blob.stdout.length > PREVIEW_CHARS ? `${blob.stdout.slice(0, PREVIEW_CHARS)}…` : blob.stdout;
}

/** Why the layer cannot resolve right now, or the repository facts a resolution needs. */
async function readyToResolve(
  context: GitContext,
): Promise<{ ok: false; message: string } | { ok: true; paths: string[]; gitDir: string | undefined }> {
  const found = await probe(context);
  if (!context.available) return { ok: false, message: "Git is not installed" };
  if (!found.repo) return { ok: false, message: "Not a repository" };
  if (context.phase !== "halted") return { ok: false, message: "Sync is not halted, so there is nothing to resolve" };
  const operation = operationInProgress(found.gitDir);
  if (operation) return { ok: false, message: `A ${operation} is in progress in the vault; finish or abort it first` };
  const paths = getHaltedPaths(context.database);
  if (paths.length === 0) {
    return { ok: false, message: "No conflicted notes were recorded; use Resume if you resolved it yourself" };
  }
  return { ok: true, paths, gitDir: found.gitDir };
}

/** Fetches the remote's head and returns its commit, or why that failed. */
async function fetchTheirs(context: GitContext): Promise<{ ok: true; sha: string } | { ok: false; message: string }> {
  const fetched = await runGit(context, ["fetch", "origin", "HEAD"], { network: true });
  if (fetched.exitCode !== 0) return { ok: false, message: `git fetch failed: ${fetched.stderr.trim()}` };
  const parsed = await runGit(context, ["rev-parse", "FETCH_HEAD"]);
  const sha = parsed.stdout.trim();
  if (parsed.exitCode !== 0 || !sha) return { ok: false, message: "The remote's latest version could not be read" };
  return { ok: true, sha };
}

/**
 * What each side has for every note the halt recorded, so the app can show
 * the choices with a preview of both versions. Fetches from the remote and
 * changes nothing in the vault.
 */
export async function listConflicts(
  context: GitContext,
): Promise<{ ok: true; conflicts: GitConflict[] } | { ok: false; message: string }> {
  const ready = await readyToResolve(context);
  if (!ready.ok) return ready;
  const theirs = await fetchTheirs(context);
  if (!theirs.ok) return theirs;
  const conflicts: GitConflict[] = [];
  for (const relative of ready.paths) {
    const [hereExists, thereExists] = await Promise.all([
      existsAt(context, "HEAD", relative),
      existsAt(context, theirs.sha, relative),
    ]);
    conflicts.push({
      path: relative,
      hereExists,
      thereExists,
      herePreview: hereExists ? await previewAt(context, "HEAD", relative) : undefined,
      therePreview: thereExists ? await previewAt(context, theirs.sha, relative) : undefined,
    });
  }
  return { ok: true, conflicts };
}

/**
 * The name for the other computer's copy of a note: beside the original, dated,
 * and never the name of a file that is already there.
 */
export function conflictCopyPath(vault: string, relative: string, date: string): string {
  const directory = path.posix.dirname(relative);
  const extension = path.posix.extname(relative);
  const stem = path.posix.basename(relative, extension);
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt === 1 ? "" : ` ${attempt}`;
    const name = `${stem} (other computer ${date}${suffix})${extension}`;
    const candidate = directory === "." ? name : `${directory}/${name}`;
    if (!existsSync(path.join(vault, candidate))) return candidate;
  }
}

/** The result of {@link resolveConflicts}. `pushed` is false when the choices were saved but the push failed. */
export interface ResolveResult {
  ok: boolean;
  message: string;
  pushed: boolean;
}

/**
 * Applies the user's choices, one per conflicted note, and lifts the halt.
 *
 * Nothing is applied unless the choices cover exactly the notes the halt
 * recorded. A merge that turns up a note the halt did not record, because the
 * remote moved again, is aborted and leaves the vault as it was.
 */
export async function resolveConflicts(
  context: GitContext,
  choices: Record<string, unknown>,
): Promise<ResolveResult> {
  const fail = (message: string): ResolveResult => ({ ok: false, message, pushed: false });
  const ready = await readyToResolve(context);
  if (!ready.ok) return fail(ready.message);

  const missing = ready.paths.filter((relative) => !isConflictChoice(choices[relative]));
  if (missing.length > 0) return fail(`Choose what to keep for: ${missing.join(", ")}`);
  const unknown = Object.keys(choices).filter((relative) => !ready.paths.includes(relative));
  if (unknown.length > 0) return fail(`Not a conflicted note: ${unknown.join(", ")}`);
  const picked = choices as Record<string, ConflictChoice>;

  // A busy phase stops the timer's save and pull from touching the vault
  // while the merge is half done. Whatever happens, the halt is restored
  // unless the resolution is committed.
  context.phase = "syncing";
  let resolved = false;
  let mergeStarted = false;
  try {
    const theirs = await fetchTheirs(context);
    if (!theirs.ok) return fail(theirs.message);

    // Uncommitted edits would be tangled into the merge; save them first.
    const status = await runGit(context, ["status", "--porcelain=v2", "-z"]);
    if (status.exitCode !== 0) return fail(`git status failed: ${status.stderr.trim()}`);
    if (status.stdout.length > 0) {
      const add = await runGit(context, ["add", "-A"]);
      if (add.exitCode !== 0) return fail(`git add failed: ${add.stderr.trim()}`);
      const saved = await runGit(context, ["commit", "-m", "ascend: save before resolving sync conflict"]);
      if (saved.exitCode !== 0) return fail(`git commit failed: ${saved.stderr.trim()}`);
    }

    const merge = await runGit(context, ["merge", "--no-commit", "--no-ff", theirs.sha]);
    const now = await probe(context);
    mergeStarted = operationInProgress(now.gitDir) === "merge";
    if (merge.exitCode !== 0 && !mergeStarted) return fail(`git merge failed: ${merge.stderr.trim() || merge.stdout.trim()}`);

    const abort = async (message: string): Promise<ResolveResult> => {
      if (mergeStarted) await runGit(context, ["merge", "--abort"]);
      mergeStarted = false;
      return fail(message);
    };

    if (mergeStarted) {
      const unmerged = await runGit(context, ["diff", "--name-only", "--diff-filter=U", "-z"]);
      const conflicted = unmerged.stdout.split("\0").filter(Boolean);
      const unexpected = conflicted.filter((relative) => !picked[relative]);
      if (unexpected.length > 0) {
        return abort(`The other computer changed again and now conflicts in: ${unexpected.join(", ")}. Nothing was changed; look at the list again.`);
      }
      for (const relative of conflicted) {
        const choice = picked[relative];
        if (!choice) continue;
        const [hereExists, thereExists] = await Promise.all([
          existsAt(context, "HEAD", relative),
          existsAt(context, theirs.sha, relative),
        ]);
        const keepHere = choice === "mine" || choice === "both";
        const side = keepHere ? "--ours" : "--theirs";
        const sideExists = keepHere ? hereExists : thereExists;
        const step = sideExists
          ? await runGit(context, ["checkout", side, "--", literal(relative)])
          : await runGit(context, ["rm", "-f", "--quiet", "--", literal(relative)]);
        if (step.exitCode !== 0) return abort(`Could not apply the choice for ${relative}: ${step.stderr.trim()}`);
        if (sideExists) {
          const added = await runGit(context, ["add", "--", literal(relative)]);
          if (added.exitCode !== 0) return abort(`Could not stage ${relative}: ${added.stderr.trim()}`);
        }
        if (choice === "both" && thereExists) {
          const blob = await runGit(context, ["cat-file", "blob", `${theirs.sha}:${relative}`]);
          if (blob.exitCode !== 0) return abort(`Could not read the other computer's ${relative}: ${blob.stderr.trim()}`);
          const copy = conflictCopyPath(context.vault, relative, localDateString());
          await writeFile(path.join(context.vault, copy), blob.stdoutBytes);
          const addedCopy = await runGit(context, ["add", "--", literal(copy)]);
          if (addedCopy.exitCode !== 0) {
            await rm(path.join(context.vault, copy), { force: true });
            return abort(`Could not stage ${copy}: ${addedCopy.stderr.trim()}`);
          }
        }
      }

      // SEC-009: the message goes through a file, never as an argument.
      const gitDir = now.gitDir ?? path.join(context.vault, ".git");
      const messagePath = path.join(gitDir, `COMMIT_MSG_${randomUUID()}`);
      const count = conflicted.length;
      await writeFile(messagePath, `ascend: resolve sync conflict (${count} note${count === 1 ? "" : "s"})`, "utf8");
      try {
        const commit = await runGit(context, ["commit", "-F", messagePath]);
        if (commit.exitCode !== 0) return abort(`git commit failed: ${commit.stderr.trim()}`);
        mergeStarted = false;
      } finally {
        await rm(messagePath, { force: true });
      }
    }
    resolved = true;
  } finally {
    // A merge left half done by an error is undone, so the halt stands exactly
    // as it was. The phase goes back to halted either way: when the resolution
    // worked, `gitResume` below is what lifts it.
    if (!resolved && mergeStarted) await runGit(context, ["merge", "--abort"]).catch(() => undefined);
    context.phase = "halted";
  }

  // Resolved: lift the halt, then push. The merge commit has the remote's head
  // as a parent, so the push is a fast-forward and needs no second pull.
  gitResume(context);
  context.phase = "syncing";
  try {
    const push = await runGit(context, ["push", "origin", "HEAD"], { network: true });
    if (push.exitCode !== 0) {
      return {
        ok: true,
        pushed: false,
        message: `Resolved here, but the push failed (${push.stderr.trim()}). It will be tried again at the next sync.`,
      };
    }
    return { ok: true, pushed: true, message: "Resolved and synced" };
  } finally {
    context.phase = "idle";
    await gitStatus(context).catch(() => undefined);
  }
}
