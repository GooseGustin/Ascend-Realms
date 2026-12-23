import path from "node:path";
import { readTextIfExists, writeFileAtomic } from "./vault.js";
import type { PrivateAddResult } from "@ascend/shared";
import { gitUntrack, type GitContext } from "./git.js";
import { remapPath, resolveVaultEntry } from "./vault-path.js";
import { withFileLock } from "./write-lock.js";

/**
 * Private notes: the vault's `.gitignore` entries that keep a note, folder or
 * Realm out of git, and the bookkeeping that keeps them right when it moves.
 *
 * The `.gitignore` is the user's file and may hold rules of their own, so
 * Ascend writes only inside one marked block and never reads meaning into a
 * line outside it. Any git tool still reads the file as a plain `.gitignore`:
 * the markers are comments.
 *
 * Writing the entry needs no git. A user who installs git later and accepts
 * the first snapshot would otherwise commit the notes they meant to keep
 * private, so the line goes in whether or not git or consent exist.
 */

const BEGIN = "# >>> ascend: private (managed by Ascend; edit outside this block, not inside it)";
const END = "# <<< ascend: private";

interface Parsed {
  eol: string;
  /** Lines before the block, or the whole file when it has none. */
  before: string[];
  /** The entries inside the block, as written to the file. */
  entries: string[];
  after: string[];
  hadBlock: boolean;
}

function parse(text: string): Parsed {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  // A file ending in a newline splits to a final empty string that is not a line.
  if (lines[lines.length - 1] === "") lines.pop();
  const begin = lines.indexOf(BEGIN);
  const end = begin === -1 ? -1 : lines.indexOf(END, begin + 1);
  if (begin === -1 || end === -1) return { eol, before: lines, entries: [], after: [], hadBlock: false };
  return {
    eol,
    before: lines.slice(0, begin),
    entries: lines.slice(begin + 1, end),
    after: lines.slice(end + 1),
    hadBlock: true,
  };
}

function render(parsed: Parsed): string {
  const { before, entries, after, eol } = parsed;
  if (entries.length === 0) {
    // A block that held nothing is removed with the blank line that set it apart.
    const kept = [...before];
    if (parsed.hadBlock && kept[kept.length - 1] === "") kept.pop();
    const lines = [...kept, ...after];
    return lines.length === 0 ? "" : lines.join(eol) + eol;
  }
  const separator = !parsed.hadBlock && before.length > 0 && before[before.length - 1] !== "" ? [""] : [];
  return [...before, ...separator, BEGIN, ...entries, END, ...after].join(eol) + eol;
}

/** The `.gitignore` line for a vault-relative path: anchored at the vault root, glob characters escaped. */
function toPattern(relative: string): string {
  return `/${relative.replace(/[*?[\]\\]/g, "\\$&")}`;
}

function fromPattern(line: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("/")) return undefined;
  return trimmed.slice(1).replace(/\\(.)/g, "$1");
}

function readPaths(parsed: Parsed): string[] {
  return parsed.entries.flatMap((line) => fromPattern(line) ?? []);
}

/** Reads, edits and writes the block under one lock; the file is untouched when nothing changed. */
async function edit(vault: string, change: (paths: string[]) => string[]): Promise<{ before: string[]; after: string[] }> {
  const file = path.join(vault, ".gitignore");
  return withFileLock(file, async () => {
    const text = (await readTextIfExists(file)) ?? "";
    const parsed = parse(text);
    const before = readPaths(parsed);
    const after = change(before);
    if (after.length === before.length && after.every((value, index) => value === before[index])) {
      return { before, after };
    }
    const next = render({ ...parsed, entries: after.map(toPattern) });
    await writeFileAtomic(file, next);
    return { before, after };
  });
}

/** The vault-relative paths marked Private, in the order they were added. */
export async function listPrivate(vault: string): Promise<string[]> {
  const text = (await readTextIfExists(path.join(vault, ".gitignore"))) ?? "";
  return readPaths(parse(text));
}

/**
 * Marks a note, folder or Realm Private: writes its `.gitignore` line, and, if
 * git already tracks it, runs `git rm --cached` so it stops being committed.
 * Whatever was committed before stays in history, and the result says so.
 * `git` is optional because the line is written without it.
 */
export async function addPrivate(vault: string, value: string, git?: GitContext): Promise<PrivateAddResult> {
  const { relative } = await resolveVaultEntry(vault, value.replace(/\/+$/, ""), "entry");
  const { before } = await edit(vault, (paths) => (paths.includes(relative) ? paths : [...paths, relative]));
  const untrack = git ? await gitUntrack(git, relative) : { tracked: false, untracked: false, message: undefined };
  return { path: relative, added: !before.includes(relative), ...untrack };
}

/** Takes a path off the Private list; other lines, the user's included, stay. Returns whether it was listed. */
export async function removePrivate(vault: string, value: string): Promise<boolean> {
  const { relative } = await resolveVaultEntry(vault, value.replace(/\/+$/, ""), "entry");
  const { before } = await edit(vault, (paths) => paths.filter((entry) => entry !== relative));
  return before.includes(relative);
}

/**
 * Keeps the list in step with a rename or move (ADR-0030): an entry equal to
 * `from`, or beneath it, now names the same thing at `to`. Without this a
 * moved private note would be unlisted and the next commit would take it.
 */
export async function remapPrivate(vault: string, from: string, to: string): Promise<void> {
  await edit(vault, (paths) => paths.map((entry) => remapPath(entry, from, to)));
}

/**
 * Whether `relative` is Private: listed itself, or inside a listed folder or
 * Realm. Matches the app's lock icon, so the two cannot disagree.
 */
export function isPrivate(paths: readonly string[], relative: string): boolean {
  return paths.some((entry) => relative === entry || relative.startsWith(`${entry}/`));
}
