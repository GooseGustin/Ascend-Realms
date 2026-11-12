/**
 * Git operations for the vault.
 * All operations require explicit user consent (stored in SQLite meta table).
 * A vault is a repository only if its toplevel equals the vault path.
 * Nested vaults report the parent toplevel and never touch it.
 */

import { spawn, spawnSync } from "bun";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { GitStatus } from "@ascend/shared";
import { localDateString } from "@ascend/shared";

const GIT_CONFIG = ["-c", "core.autocrlf=false"];
const ASCEND_IDENTITY = [
  "-c",
  "user.name=Ascend",
  "-c",
  "user.email=ascend@localhost",
];

function runGit(
  vault: string,
  args: string[],
  options: { timeout?: number } = {},
): { stdout: string; stderr: string; exitCode: number } {
  const proc = spawnSync(["git", ...GIT_CONFIG, ...args], {
    cwd: vault,
    timeout: options.timeout ?? 30000,
  });
  return {
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
    exitCode: proc.exitCode,
  };
}

async function runGitAsync(
  vault: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = spawn(["git", ...GIT_CONFIG, ...args], {
    cwd: vault,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exitCode = await proc.exited;
  return { stdout, stderr, exitCode };
}

function normalizePath(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

function getToplevel(vault: string): string | undefined {
  const result = runGit(vault, ["rev-parse", "--show-toplevel"]);
  if (result.exitCode !== 0) return undefined;
  return result.stdout.trim();
}

export function isVaultRepo(vault: string): { repo: boolean; nestedIn?: string } {
  const vaultReal = normalizePath(vault);
  const toplevel = getToplevel(vault);
  if (!toplevel) return { repo: false };
  const toplevelNorm = normalizePath(toplevel);
  if (toplevelNorm === vaultReal) return { repo: true };
  return { repo: false, nestedIn: toplevel };
}

function parseStatus(output: string): {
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

  for (const line of output.split("\n")) {
    if (line.startsWith("# branch.oid ")) continue;
    if (line.startsWith("# branch.head ")) {
      branch = line.slice("# branch.head ".length).trim() || undefined;
      continue;
    }
    if (line.startsWith("# branch.upstream ")) continue;
    if (line.startsWith("# branch.ab ")) {
      const match = line.match(/# branch.ab \+(\d+) -(\d+)/);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
      continue;
    }
    if (line.startsWith("1 ") || line.startsWith("2 ")) {
      dirty++;
      if (line[2] === "U" || line[3] === "U") {
        const parts = line.split(" ");
        const last = parts[parts.length - 1];
        if (last) conflicted.push(last);
      }
    } else if (line.startsWith("?")) {
      dirty++;
    }
  }
  return { dirty, ahead, behind, conflicted, branch };
}

function getRemote(vault: string): string | undefined {
  const result = runGit(vault, ["remote", "get-url", "origin"]);
  if (result.exitCode !== 0) return undefined;
  const url = result.stdout.trim();
  return url || undefined;
}

function getLastCommitAt(vault: string): string | undefined {
  const result = runGit(vault, ["log", "-1", "--format=%ci"]);
  if (result.exitCode !== 0) return undefined;
  const date = result.stdout.trim();
  return date || undefined;
}

function getConsent(db: Database): "unasked" | "granted" | "declined" {
  const row = db.query("SELECT value FROM meta WHERE key = 'git_consent'").get() as
    | { value?: string }
    | null;
  if (!row?.value) return "unasked";
  return row.value as "unasked" | "granted" | "declined";
}

function setConsent(db: Database, consent: "unasked" | "granted" | "declined"): void {
  db.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('git_consent', ?)", [consent]);
}

function getHalted(db: Database): boolean {
  const row = db.query("SELECT value FROM meta WHERE key = 'git_halted'").get() as
    | { value?: string }
    | null;
  return row?.value === "true";
}

function setHalted(db: Database, halted: boolean): void {
  db.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('git_halted', ?)", [String(halted)]);
}

function getLastCommitMeta(db: Database): string | undefined {
  const row = db.query("SELECT value FROM meta WHERE key = 'git_last_commit'").get() as
    | { value?: string }
    | null;
  return row?.value;
}

function setLastCommitMeta(db: Database, time: string): void {
  db.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('git_last_commit', ?)", [time]);
}

export async function gitInit(
  vault: string,
  db: Database,
): Promise<{ ok: boolean; message: string }> {
  const { repo, nestedIn } = isVaultRepo(vault);
  if (repo) return { ok: false, message: "Vault is already a repository" };
  if (nestedIn) return { ok: false, message: `Vault is nested in parent repository at ${nestedIn}` };

  let result = runGit(vault, ["init"]);
  if (result.exitCode !== 0) return { ok: false, message: `git init failed: ${result.stderr}` };

  const { writeFile } = await import("node:fs/promises");
  await writeFile(path.join(vault, ".gitignore"), ".ascend/\n.ascend-dev/\n", "utf8");

  result = runGit(vault, ["config", "user.name", "Ascend"]);
  if (result.exitCode !== 0) return { ok: false, message: `git config user.name failed: ${result.stderr}` };
  result = runGit(vault, ["config", "user.email", "ascend@localhost"]);
  if (result.exitCode !== 0) return { ok: false, message: `git config user.email failed: ${result.stderr}` };

  result = runGit(vault, ["add", "-A"]);
  if (result.exitCode !== 0) return { ok: false, message: `git add failed: ${result.stderr}` };
  result = runGit(vault, ["commit", "-m", "ascend: initial vault snapshot"]);
  if (result.exitCode !== 0) return { ok: false, message: `git commit failed: ${result.stderr}` };

  setConsent(db, "granted");
  setLastCommitMeta(db, new Date().toISOString());
  return { ok: true, message: "Repository initialized and initial snapshot committed" };
}

export async function gitEnable(vault: string, db: Database): Promise<{ ok: boolean; message: string }> {
  const { repo, nestedIn } = isVaultRepo(vault);
  if (!repo) {
    if (nestedIn) return { ok: false, message: `Vault is nested in parent repository at ${nestedIn}` };
    return { ok: false, message: "No repository found. Use gitInit to create one." };
  }
  setConsent(db, "granted");
  return { ok: true, message: "Auto-commit enabled" };
}

export function gitDecline(db: Database): { ok: boolean; message: string } {
  setConsent(db, "declined");
  return { ok: true, message: "Git consent declined" };
}

export function gitStatus(vault: string, db: Database): GitStatus {
  const { repo, nestedIn } = isVaultRepo(vault);
  if (!repo) {
    return { repo: false, nestedIn, dirty: 0, ahead: 0, behind: 0, conflicted: [], remote: undefined, halted: false, lastCommitAt: undefined, consent: getConsent(db) };
  }
  const statusResult = runGit(vault, ["status", "--porcelain=v2", "--branch"]);
  const { dirty, ahead, behind, conflicted } = parseStatus(statusResult.stdout);
  return {
    repo: true,
    nestedIn: undefined,
    dirty,
    ahead,
    behind,
    conflicted,
    remote: getRemote(vault),
    halted: getHalted(db),
    lastCommitAt: getLastCommitAt(vault),
    consent: getConsent(db),
  };
}

export async function gitCommitAll(vault: string, db: Database, message: string): Promise<{ ok: boolean; message: string; committed: boolean }> {
  const { repo, nestedIn } = isVaultRepo(vault);
  if (!repo) return { ok: false, message: nestedIn ? `Vault is nested in parent repository at ${nestedIn}` : "Not a repository", committed: false };
  if (getConsent(db) !== "granted") return { ok: false, message: "Git consent not granted", committed: false };
  if (getHalted(db)) return { ok: false, message: "Auto-commit halted due to conflict", committed: false };
  const statusResult = runGit(vault, ["status", "--porcelain"]);
  if (!statusResult.stdout.trim()) return { ok: true, message: "No changes to commit", committed: false };
  const addResult = runGit(vault, ["add", "-A"]);
  if (addResult.exitCode !== 0) return { ok: false, message: `git add failed: ${addResult.stderr}`, committed: false };
  
  // SEC-009: Write commit message to temp file to avoid injection via -m
  const { writeFile, rm } = await import("node:fs/promises");
  const { randomUUID } = await import("node:crypto");
  const msgPath = path.join(vault, ".git", "COMMIT_MSG_" + randomUUID());
  await writeFile(msgPath, message, "utf8");
  try {
    const commitResult = runGit(vault, ["commit", "-F", msgPath]);
    if (commitResult.exitCode !== 0) return { ok: false, message: `git commit failed: ${commitResult.stderr}`, committed: false };
  } finally {
    await rm(msgPath, { force: true });
  }
  
  setLastCommitMeta(db, new Date().toISOString());
  return { ok: true, message: "Committed", committed: true };
}

export async function gitSync(vault: string, db: Database): Promise<{ ok: boolean; message: string }> {
  const { repo, nestedIn } = isVaultRepo(vault);
  if (!repo) return { ok: false, message: nestedIn ? `Vault is nested in parent repository at ${nestedIn}` : "Not a repository" };
  if (getConsent(db) !== "granted") return { ok: false, message: "Git consent not granted" };
  if (getHalted(db)) return { ok: false, message: "Auto-commit halted due to conflict" };
  const remote = getRemote(vault);
  if (!remote) return { ok: true, message: "No remote configured; pull-rebase and push skipped" };
  const pullResult = await runGitAsync(vault, ["pull", "--rebase", "origin", "HEAD"]);
  if (pullResult.exitCode !== 0) {
    const statusResult = runGit(vault, ["status", "--porcelain"]);
    const conflicted = statusResult.stdout.split("\n").filter(l => l.startsWith("UU") || l.startsWith("AA") || l.startsWith("DD")).map(l => l.slice(3).trim());
    if (conflicted.length > 0) { runGit(vault, ["rebase", "--abort"]); setHalted(db, true); return { ok: false, message: `Pull failed with conflicts in: ${conflicted.join(", ")}` }; }
    return { ok: false, message: `git pull failed: ${pullResult.stderr}` };
  }
  const pushResult = await runGitAsync(vault, ["push", "origin", "HEAD"]);
  if (pushResult.exitCode !== 0) return { ok: false, message: `git push failed: ${pushResult.stderr}` };
  return { ok: true, message: "Synced" };
}

export function gitResume(db: Database): { ok: boolean; message: string } {
  setHalted(db, false);
  return { ok: true, message: "Resumed auto-commit" };
}

export function buildCommitMessage(fileCount: number, isQuit = false): string {
  const date = localDateString();
  const time = new Date().toTimeString().slice(0, 5);
  return isQuit ? `ascend: save on quit ${date} ${time} (${fileCount} files)` : `ascend: save ${date} ${time} (${fileCount} files)`;
}