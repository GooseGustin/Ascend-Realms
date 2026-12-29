/**
 * Git operations for the vault (ADR-0014).
 *
 * All operations require explicit user consent (stored in the SQLite meta
 * table). A vault is a repository only if its toplevel equals the vault path;
 * nested vaults report the parent toplevel and never touch it.
 *
 * The layer is a small state machine held on a {@link GitContext}: `idle`,
 * `committing`, `syncing` and `halted`. Only one operation runs at a time. A
 * pull-rebase that conflicts is aborted, which leaves our commits where they
 * were and theirs on the remote, and the layer goes to `halted`: nothing
 * commits or syncs again until the user resumes. The halt is kept in the
 * database so a restart does not quietly lift it.
 *
 * Every git call is an async `Bun.spawn` with a timeout. The Service's event
 * loop also drives HTTP, the WebSocket and the one-second Dungeon clock, so a
 * blocking call or a credential prompt waiting for ever would freeze all of
 * them. Git also runs unattended here, so the vault's own hooks and fsmonitor
 * are switched off: a repository should not get to run code just because the
 * Service saved a note.
 */

import { spawn } from "bun";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { CommitFrequency, GitOperation, GitPhase, GitStatus } from "@ascend/shared";
import { DEFAULT_COMMIT_FREQUENCY, isCommitFrequency, localDateString } from "@ascend/shared";

/** How long a local git command may run before it is killed. */
const LOCAL_TIMEOUT_MS = 30_000;
/** How long a pull or push may run; a slow remote should not hold the layer for ever. */
const NETWORK_TIMEOUT_MS = 120_000;
/** How long to wait for output after a timed-out git is killed; a helper it spawned can hold the pipes open. */
const DRAIN_GRACE_MS = 1_000;

/** The lines `gitInit` makes sure the vault's `.gitignore` carries. */
const IGNORED_CACHE_DIRECTORIES = [".ascend/", ".ascend-dev/"];

/** Why the layer halted, as the halt callback and the status report it. */
export interface GitHalt {
  paths: string[];
  message: string;
}

/**
 * Everything the git layer needs, and its state. One per running Service; the
 * phase lives here because two overlapping operations on one repository is
 * exactly what the state machine exists to prevent.
 */
export interface GitContext {
  vault: string;
  database: Database;
  /** The program to run; `git` outside tests, which point it at a missing name. */
  gitBinary: string;
  /** Whether the last {@link detectGit} found the program; while false nothing is spawned. */
  available: boolean;
  /** An empty directory outside the vault, given to git as `core.hooksPath`. */
  hooksPath: string;
  phase: GitPhase;
  /** The last status read, for callers that cannot wait for git (the status bar, snapshots). */
  status: GitStatus | undefined;
  localTimeoutMs: number;
  networkTimeoutMs: number;
  /** Told when a conflict halts the layer, so the user hears about it (ADR-0014). */
  onHalted: ((halt: GitHalt) => void) | undefined;
}

/** Options for {@link createGitContext}. */
export interface GitContextOptions {
  hooksPath: string;
  /** Overrides the program name; tests use a name that does not exist. */
  gitBinary?: string | undefined;
  localTimeoutMs?: number | undefined;
  networkTimeoutMs?: number | undefined;
  onHalted?: ((halt: GitHalt) => void) | undefined;
}

/** Creates the git layer for a vault, starting halted if a halt was recorded before a restart. */
export async function createGitContext(
  vault: string,
  database: Database,
  options: GitContextOptions,
): Promise<GitContext> {
  await mkdir(options.hooksPath, { recursive: true });
  const context: GitContext = {
    vault,
    database,
    gitBinary: options.gitBinary ?? "git",
    available: false,
    hooksPath: options.hooksPath,
    phase: getHalted(database) ? "halted" : "idle",
    status: undefined,
    localTimeoutMs: options.localTimeoutMs ?? LOCAL_TIMEOUT_MS,
    networkTimeoutMs: options.networkTimeoutMs ?? NETWORK_TIMEOUT_MS,
    onHalted: options.onHalted,
  };
  await detectGit(context);
  return context;
}

/**
 * Probes `git --version` and records whether the program exists. Run at start
 * and whenever Settings opens, so installing git later is noticed without a
 * restart. A missing binary makes `spawn` throw; that is the answer, not an
 * error, so it never escapes.
 */
export async function detectGit(context: GitContext): Promise<boolean> {
  try {
    const proc = spawn([context.gitBinary, "--version"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // The Service runs without a console on Windows, so git would otherwise
      // open one and flash it on screen for as long as git runs.
      windowsHide: true,
    });
    const limit = delay(context.localTimeoutMs);
    const finished = await Promise.race([proc.exited.then(() => true), limit.promise.then(() => false)]);
    limit.cancel();
    if (!finished) proc.kill();
    context.available = finished && (await proc.exited) === 0;
  } catch {
    context.available = false;
  }
  return context.available;
}

/** What one git call produced. `stdoutBytes` is for blobs that may not be text. */
export interface GitResult {
  stdoutBytes: Uint8Array;
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

/** Resolves after `ms`, with a timer that does not keep the process alive. */
function delay(ms: number): { promise: Promise<void>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

/** Runs one git command in the vault with the timeout, hooks and prompts rules above. */
export async function runGit(
  context: GitContext,
  args: string[],
  options: { network?: boolean; cwd?: string } = {},
): Promise<GitResult> {
  // Without the program there is nothing to run; failing here keeps every
  // route from spawning git, so each reports "not a repository" or a refusal.
  if (!context.available) return { stdout: "", stdoutBytes: new Uint8Array(0), stderr: "git is not installed", exitCode: -1, timedOut: false };
  const proc = spawn(
    [
      context.gitBinary,
      "-c",
      "core.autocrlf=false",
      "-c",
      `core.hooksPath=${context.hooksPath}`,
      "-c",
      "core.fsmonitor=false",
      ...args,
    ],
    {
      cwd: options.cwd ?? context.vault,
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        // Nobody is at a terminal to answer a credential prompt, and Git
        // Credential Manager would otherwise open a window and wait.
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        // A status poll should not take index.lock from under the user's own git.
        GIT_OPTIONAL_LOCKS: "0",
      },
    },
  );
  const output = Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text()]);
  const limit = delay(options.network ? context.networkTimeoutMs : context.localTimeoutMs);
  const finished = await Promise.race([proc.exited.then(() => true), limit.promise.then(() => false)]);
  limit.cancel();
  if (!finished) proc.kill();
  const exitCode = await proc.exited;
  const grace = delay(DRAIN_GRACE_MS);
  const drained = await Promise.race([output, grace.promise.then(() => [new ArrayBuffer(0), ""] as const)]);
  grace.cancel();
  return {
    stdout: new TextDecoder().decode(drained[0]),
    stdoutBytes: new Uint8Array(drained[0]),
    stderr: finished ? drained[1] : `git ${args[0] ?? ""} timed out`,
    exitCode: finished ? exitCode : -1,
    timedOut: !finished,
  };
}

function normalizePath(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

/** What {@link probe} found out about the vault. */
export interface Probe {
  repo: boolean;
  nestedIn: string | undefined;
  gitDir: string | undefined;
}

/** Whether the vault is its own repository, the parent it is nested in, and its git directory. */
export async function probe(context: GitContext): Promise<Probe> {
  const result = await runGit(context, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
  if (result.exitCode !== 0) return { repo: false, nestedIn: undefined, gitDir: undefined };
  const [toplevel, gitDir] = result.stdout.split("\n").map((line) => line.trim());
  if (!toplevel) return { repo: false, nestedIn: undefined, gitDir: undefined };
  if (normalizePath(toplevel) !== normalizePath(context.vault)) {
    return { repo: false, nestedIn: toplevel, gitDir: undefined };
  }
  return { repo: true, nestedIn: undefined, gitDir: gitDir || undefined };
}

/** The operation git is in the middle of, read from the marker files it leaves in its directory. */
export function operationInProgress(gitDir: string | undefined): GitOperation | undefined {
  if (!gitDir) return undefined;
  if (existsSync(path.join(gitDir, "rebase-merge")) || existsSync(path.join(gitDir, "rebase-apply"))) {
    return "rebase";
  }
  if (existsSync(path.join(gitDir, "MERGE_HEAD"))) return "merge";
  if (existsSync(path.join(gitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  if (existsSync(path.join(gitDir, "REVERT_HEAD"))) return "revert";
  return undefined;
}

/** Everything after the first `fields` space-separated fields: the path, spaces and all. */
function pathAfter(entry: string, fields: number): string {
  let index = 0;
  for (let seen = 0; seen < fields; seen++) {
    index = entry.indexOf(" ", index) + 1;
    if (index === 0) return "";
  }
  return entry.slice(index);
}

/**
 * Parses `git status --porcelain=v2 --branch -z`. Unmerged paths are `u`
 * entries, whatever their XY code (DD, AU, UD, UA, DU, AA, UU), and every one
 * of them is a conflict. With `-z` paths are never quoted, and a rename's
 * original path is the entry after it.
 */
export function parseStatus(output: string): {
  dirty: number;
  ahead: number;
  behind: number;
  conflicted: string[];
  branch: string | undefined;
} {
  let dirty = 0;
  let ahead = 0;
  let behind = 0;
  const conflicted: string[] = [];
  let branch: string | undefined;

  const entries = output.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? "";
    if (entry.startsWith("# branch.head ")) {
      const head = entry.slice("# branch.head ".length).trim();
      branch = head && head !== "(detached)" ? head : undefined;
    } else if (entry.startsWith("# branch.ab ")) {
      const match = entry.match(/# branch\.ab \+(\d+) -(\d+)/);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (entry.startsWith("1 ")) {
      dirty++;
    } else if (entry.startsWith("2 ")) {
      dirty++;
      i++; // The original path of the rename or copy.
    } else if (entry.startsWith("u ")) {
      dirty++;
      const conflictPath = pathAfter(entry, 10);
      if (conflictPath) conflicted.push(conflictPath);
    } else if (entry.startsWith("? ")) {
      dirty++;
    }
  }
  return { dirty, ahead, behind, conflicted, branch };
}

function readMeta(db: Database, key: string): string | undefined {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value?: string } | null;
  return row?.value;
}

function writeMeta(db: Database, key: string, value: string): void {
  db.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", [key, value]);
}

/**
 * The auto-commit cadence this machine uses. It lives in the SQLite meta table,
 * not the vault: the right cadence is a property of the machine, and a vault
 * synced to another machine must not carry this one's choice with it.
 */
export function getCommitFrequency(db: Database): CommitFrequency {
  const value = readMeta(db, "git_commit_frequency");
  return isCommitFrequency(value) ? value : DEFAULT_COMMIT_FREQUENCY;
}

/** Stores the cadence. Refuses anything unknown so a bad value cannot be persisted. */
export function setCommitFrequency(db: Database, frequency: CommitFrequency): void {
  if (!isCommitFrequency(frequency)) throw new Error(`Unknown commit frequency: ${String(frequency)}`);
  writeMeta(db, "git_commit_frequency", frequency);
}

/** Whether the user agreed to auto-commit, declined, or was never asked. */
export function getConsent(db: Database): "unasked" | "granted" | "declined" {
  const value = readMeta(db, "git_consent");
  return value === "granted" || value === "declined" ? value : "unasked";
}

function getHalted(db: Database): boolean {
  return readMeta(db, "git_halted") === "true";
}

/** The paths recorded when the layer halted. */
export function getHaltedPaths(db: Database): string[] {
  const raw = readMeta(db, "git_halted_paths");
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

/** Enters `halted`: recorded first so a crash cannot lose it, then announced. */
function halt(context: GitContext, paths: string[], message: string): void {
  writeMeta(context.database, "git_halted", "true");
  writeMeta(context.database, "git_halted_paths", JSON.stringify(paths));
  context.phase = "halted";
  context.onHalted?.({ paths, message });
}

/**
 * Why the layer cannot start an operation now, or undefined when it can. A
 * busy layer refuses rather than queues: the timer will try again, and a user
 * who pressed a button sees why nothing happened.
 */
function refusal(context: GitContext, found: Probe): string | undefined {
  if (!context.available) return "Git is not installed";
  if (!found.repo) {
    return found.nestedIn ? `Vault is nested in parent repository at ${found.nestedIn}` : "Not a repository";
  }
  if (getConsent(context.database) !== "granted") return "Git consent not granted";
  if (context.phase === "halted") return "Auto-commit halted due to conflict";
  if (context.phase !== "idle") return `Git is busy (${context.phase})`;
  const operation = operationInProgress(found.gitDir);
  if (operation) return `A ${operation} is in progress in the vault; finish or abort it first`;
  return undefined;
}

/** Initialises the vault as a repository, makes sure the cache is ignored, and commits a first snapshot. */
export async function gitInit(context: GitContext): Promise<{ ok: boolean; message: string }> {
  if (!context.available) return { ok: false, message: "Git is not installed" };
  const found = await probe(context);
  if (found.repo) return { ok: false, message: "Vault is already a repository" };
  if (found.nestedIn) return { ok: false, message: `Vault is nested in parent repository at ${found.nestedIn}` };
  if (context.phase !== "idle") return { ok: false, message: `Git is busy (${context.phase})` };

  context.phase = "committing";
  try {
    let result = await runGit(context, ["init"]);
    if (result.exitCode !== 0) return { ok: false, message: `git init failed: ${result.stderr}` };

    await ensureIgnored(path.join(context.vault, ".gitignore"));

    result = await runGit(context, ["config", "user.name", "Ascend"]);
    if (result.exitCode !== 0) return { ok: false, message: `git config user.name failed: ${result.stderr}` };
    result = await runGit(context, ["config", "user.email", "ascend@localhost"]);
    if (result.exitCode !== 0) return { ok: false, message: `git config user.email failed: ${result.stderr}` };

    result = await runGit(context, ["add", "-A"]);
    if (result.exitCode !== 0) return { ok: false, message: `git add failed: ${result.stderr}` };
    result = await runGit(context, ["commit", "-m", "ascend: initial vault snapshot"]);
    if (result.exitCode !== 0) return { ok: false, message: `git commit failed: ${result.stderr}` };
  } finally {
    context.phase = "idle";
  }

  writeMeta(context.database, "git_consent", "granted");
  writeMeta(context.database, "git_last_commit", new Date().toISOString());
  await gitStatus(context);
  return { ok: true, message: "Repository initialized and initial snapshot committed" };
}

/**
 * Adds the cache directories to a `.gitignore`, appending to one the user
 * already has. The file is the user's; overwriting it would drop their rules.
 */
async function ensureIgnored(file: string): Promise<void> {
  let existing = "";
  try {
    existing = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = IGNORED_CACHE_DIRECTORIES.filter((line) => !present.has(line));
  if (missing.length === 0) return;
  const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  await appendFile(file, separator + missing.map((line) => `${line}\n`).join(""), "utf8");
}

/**
 * Takes a path out of git's index with `git rm --cached`, leaving the file on
 * disk, so a path that was committed before it became Private stops being
 * committed from now on. Earlier commits keep it; that is the caller's to
 * report. Does nothing without git, outside the vault's own repository, or
 * without consent, because the user's own repository is theirs until they
 * agreed to let Ascend run git in it.
 */
export async function gitUntrack(
  context: GitContext,
  relative: string,
): Promise<{ tracked: boolean; untracked: boolean; message: string | undefined }> {
  const none = { tracked: false, untracked: false, message: undefined };
  if (!context.available) return none;
  const found = await probe(context);
  if (!found.repo) return none;
  // `:(literal)` keeps a name with `*` or `[` from being read as a pattern.
  const pathspec = `:(literal)${relative}`;
  const listed = await runGit(context, ["ls-files", "-z", "--", pathspec]);
  if (listed.exitCode !== 0 || listed.stdout.length === 0) return none;
  if (getConsent(context.database) !== "granted") {
    return { tracked: true, untracked: false, message: "Git consent not granted, so it was left tracked" };
  }
  if (context.phase !== "idle") {
    return { tracked: true, untracked: false, message: `Git is busy (${context.phase}), so it was left tracked` };
  }
  context.phase = "committing";
  try {
    const removed = await runGit(context, ["rm", "-r", "-f", "--cached", "--quiet", "--", pathspec]);
    if (removed.exitCode !== 0) {
      return { tracked: true, untracked: false, message: `git rm --cached failed: ${removed.stderr.trim()}` };
    }
    return { tracked: true, untracked: true, message: undefined };
  } finally {
    context.phase = "idle";
  }
}

/** Records consent for a vault that is already its own repository. */
export async function gitEnable(context: GitContext): Promise<{ ok: boolean; message: string }> {
  if (!context.available) return { ok: false, message: "Git is not installed" };
  const found = await probe(context);
  if (!found.repo) {
    if (found.nestedIn) return { ok: false, message: `Vault is nested in parent repository at ${found.nestedIn}` };
    return { ok: false, message: "No repository found. Use gitInit to create one." };
  }
  writeMeta(context.database, "git_consent", "granted");
  return { ok: true, message: "Auto-commit enabled" };
}

/** Records that the user declined git, so the app stops asking. */
export function gitDecline(context: GitContext): { ok: boolean; message: string } {
  writeMeta(context.database, "git_consent", "declined");
  return { ok: true, message: "Git consent declined" };
}

/** Reads the vault's git status and keeps it on the context for callers that cannot wait. */
export async function gitStatus(context: GitContext): Promise<GitStatus> {
  const found = await probe(context);
  const halted = getHalted(context.database);
  const common = {
    available: context.available,
    halted,
    haltedPaths: halted ? getHaltedPaths(context.database) : [],
    phase: context.phase,
    consent: getConsent(context.database),
  };
  if (!found.repo) {
    const status: GitStatus = {
      repo: false,
      nestedIn: found.nestedIn,
      dirty: 0,
      ahead: 0,
      behind: 0,
      conflicted: [],
      remote: undefined,
      operation: undefined,
      lastCommitAt: undefined,
      ...common,
    };
    context.status = status;
    return status;
  }
  const [porcelain, remote, lastCommit] = await Promise.all([
    runGit(context, ["status", "--porcelain=v2", "--branch", "-z"]),
    runGit(context, ["remote", "get-url", "origin"]),
    runGit(context, ["log", "-1", "--format=%ci"]),
  ]);
  const { dirty, ahead, behind, conflicted } = parseStatus(porcelain.stdout);
  const status: GitStatus = {
    repo: true,
    nestedIn: undefined,
    dirty,
    ahead,
    behind,
    conflicted,
    remote: (remote.exitCode === 0 && remote.stdout.trim()) || undefined,
    operation: operationInProgress(found.gitDir),
    lastCommitAt: (lastCommit.exitCode === 0 && lastCommit.stdout.trim()) || undefined,
    ...common,
  };
  context.status = status;
  return status;
}

/** Stages and commits everything, unless a conflict, an operation in progress or a halt says not to. */
export async function gitCommitAll(
  context: GitContext,
  message: string,
): Promise<{ ok: boolean; message: string; committed: boolean }> {
  const found = await probe(context);
  const refused = refusal(context, found);
  if (refused) return { ok: false, message: refused, committed: false };

  context.phase = "committing";
  try {
    const status = await runGit(context, ["status", "--porcelain=v2", "-z"]);
    if (status.exitCode !== 0) return { ok: false, message: `git status failed: ${status.stderr}`, committed: false };
    const { dirty, conflicted } = parseStatus(status.stdout);
    // `add -A` on an unmerged path stages the conflict markers as content;
    // committing that is the corruption ADR-0014 rules out.
    if (conflicted.length > 0) {
      return { ok: false, message: `Unmerged paths in the vault: ${conflicted.join(", ")}`, committed: false };
    }
    if (dirty === 0) return { ok: true, message: "No changes to commit", committed: false };

    const add = await runGit(context, ["add", "-A"]);
    if (add.exitCode !== 0) return { ok: false, message: `git add failed: ${add.stderr}`, committed: false };

    // SEC-009: the message goes through a file, never as an argument.
    const messagePath = path.join(found.gitDir ?? path.join(context.vault, ".git"), `COMMIT_MSG_${randomUUID()}`);
    await writeFile(messagePath, message, "utf8");
    try {
      const commit = await runGit(context, ["commit", "-F", messagePath]);
      if (commit.exitCode !== 0) return { ok: false, message: `git commit failed: ${commit.stderr}`, committed: false };
    } finally {
      await rm(messagePath, { force: true });
    }
  } finally {
    context.phase = "idle";
    await gitStatus(context).catch(() => undefined);
  }

  writeMeta(context.database, "git_last_commit", new Date().toISOString());
  return { ok: true, message: "Committed", committed: true };
}

/**
 * Pull-rebases, then pushes. A pull that fails with unmerged paths, or leaves
 * a rebase behind, is aborted and halts the layer: our commits are restored,
 * theirs stay on the remote, and nothing is resolved unattended.
 */
export async function gitSync(context: GitContext): Promise<{ ok: boolean; message: string }> {
  const found = await probe(context);
  const refused = refusal(context, found);
  if (refused) return { ok: false, message: refused };

  context.phase = "syncing";
  try {
    const remote = await runGit(context, ["remote", "get-url", "origin"]);
    if (remote.exitCode !== 0 || !remote.stdout.trim()) {
      return { ok: true, message: "No remote configured; pull-rebase and push skipped" };
    }

    const pull = await runGit(context, ["pull", "--rebase", "origin", "HEAD"], { network: true });
    if (pull.exitCode !== 0) {
      const unmerged = await runGit(context, ["diff", "--name-only", "--diff-filter=U", "-z"]);
      const paths = unmerged.stdout.split("\0").filter(Boolean);
      const operation = operationInProgress(found.gitDir);
      if (paths.length > 0 || operation) {
        const abort =
          operation === "merge"
            ? await runGit(context, ["merge", "--abort"])
            : await runGit(context, ["rebase", "--abort"]);
        const aborted = abort.exitCode === 0 ? "" : ` The abort failed too: ${abort.stderr.trim()}`;
        const message = `Pull failed with conflicts in: ${paths.join(", ") || "the vault"}.${aborted}`;
        halt(context, paths, message);
        return { ok: false, message };
      }
      return { ok: false, message: `git pull failed: ${pull.stderr}` };
    }

    const push = await runGit(context, ["push", "origin", "HEAD"], { network: true });
    if (push.exitCode !== 0) return { ok: false, message: `git push failed: ${push.stderr}` };
    return { ok: true, message: "Synced" };
  } finally {
    if (context.phase === "syncing") context.phase = "idle";
    await gitStatus(context).catch(() => undefined);
  }
}

/** Lifts a halt. The user has looked at the conflict; commit and sync may run again. */
export function gitResume(context: GitContext): { ok: boolean; message: string } {
  writeMeta(context.database, "git_halted", "false");
  writeMeta(context.database, "git_halted_paths", "[]");
  if (context.phase === "halted") context.phase = "idle";
  if (context.status) context.status = { ...context.status, halted: false, haltedPaths: [], phase: context.phase };
  return { ok: true, message: "Resumed auto-commit" };
}

/**
 * Brings in the other machine's commits when this vault has nothing of its own
 * to save (#194). {@link gitAutoSave} only syncs when something is dirty or
 * ahead, so a clean, idle machine would otherwise stay behind for days and
 * then meet a much larger rebase on its first edit. This runs at start and on
 * a timer. It is the same pull-rebase as {@link gitSync}, so a conflict halts
 * the layer and resolves nothing.
 *
 * It does nothing in three cases. With uncommitted edits, `pull --rebase`
 * would refuse, and the next save commits first and then syncs. With the
 * "manual" commit choice, the user decides when history moves. With no
 * consent, the Service has not been asked to touch the repository at all.
 */
export async function gitAutoPull(context: GitContext): Promise<void> {
  if (context.phase !== "idle") return;
  const status = await gitStatus(context);
  if (!status.repo || status.consent !== "granted" || status.operation || !status.remote) return;
  if (status.dirty > 0) return;
  if (getCommitFrequency(context.database) === "manual") return;
  await gitSync(context);
}

/**
 * The timer's and the quit's save: commit what changed, then pull-rebase and
 * push. Does nothing unless the layer is idle and consent was given. On quit
 * it only commits: a network call should not hold up shutdown.
 */
export async function gitAutoSave(context: GitContext, options: { quit?: boolean } = {}): Promise<void> {
  if (context.phase !== "idle") return;
  const status = await gitStatus(context);
  if (!status.repo || status.consent !== "granted" || status.operation) return;
  if (status.dirty > 0) await gitCommitAll(context, buildCommitMessage(status.dirty, options.quit ?? false));
  if (options.quit) return;
  if (status.dirty > 0 || status.ahead > 0) await gitSync(context);
}

/** The message an automatic save commits with. */
export function buildCommitMessage(fileCount: number, isQuit = false): string {
  const date = localDateString();
  const time = new Date().toTimeString().slice(0, 5);
  return isQuit ? `ascend: save on quit ${date} ${time} (${fileCount} files)` : `ascend: save ${date} ${time} (${fileCount} files)`;
}
