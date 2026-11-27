import { randomUUID } from "node:crypto";
import path from "node:path";
import { readFile, rename, writeFile } from "node:fs/promises";
import type { Database } from "bun:sqlite";
import { localDateString, stripReminderTime } from "@ascend/shared";
import {
  createDailyNote,
  parseTaskLine,
  renderTaskLine,
  resolveInside,
  type ParsedTaskLine,
} from "./vault.js";

import { isRepeating } from "./vault.js";

export { isRepeating };
import { queryTasksByBlockId } from "./indexer.js";

/**
 * Completing a task.
 *
 * Two rules make this more than a line edit. Subtasks cascade — IMPLEMENTATION.md
 * §5: "a parent completes only when all children complete; ticking the parent
 * ticks every child and ticking the last child ticks the parent". And a
 * committed task exists twice — ADR-0008 — so ticking either copy has to tick
 * the other, which means writing two files or neither.
 */

const MAX_LEVEL = 2;

export interface CompletionTarget {
  path: string;
  blockId?: string;
  line?: number;
  done: boolean;
}

export interface CompletionResult {
  /** Every file this write touched, in the order it touched them. */
  written: string[];
  /** Lines changed in the file the request named. */
  changed: number;
}

interface Line {
  index: number;
  parsed: ParsedTaskLine;
}

function parseAll(lines: string[]): Line[] {
  return lines.flatMap((text, index) => {
    const parsed = parseTaskLine(text, index + 1);
    return parsed ? [{ index, parsed }] : [];
  });
}

/** The contiguous run of lines nested under `at`, to any depth. */
function childrenOf(tasks: Line[], at: number): Line[] {
  const start = tasks.findIndex((line) => line.index === at);
  if (start === -1) return [];
  const parentIndent = tasks[start]?.parsed.indent ?? 0;
  const children: Line[] = [];
  for (const line of tasks.slice(start + 1)) {
    if (line.parsed.indent <= parentIndent) break;
    children.push(line);
  }
  return children;
}

/** The nearest line above `at` that is less indented than it. */
function parentOf(tasks: Line[], at: number): Line | undefined {
  const start = tasks.findIndex((line) => line.index === at);
  if (start <= 0) return undefined;
  const indent = tasks[start]?.parsed.indent ?? 0;
  for (let cursor = start - 1; cursor >= 0; cursor -= 1) {
    const candidate = tasks[cursor];
    if (candidate && candidate.parsed.indent < indent) return candidate;
  }
  return undefined;
}

/** How deep a line sits, flattened at three levels as the spec requires. */
export function levelOf(tasks: Line[], at: number): number {
  let depth = 0;
  let cursor = parentOf(tasks, at);
  while (cursor && depth < MAX_LEVEL) {
    depth += 1;
    cursor = parentOf(tasks, cursor.index);
  }
  return depth;
}

function locate(lines: string[], target: CompletionTarget): number {
  if (target.line !== undefined && target.line > 0) return target.line - 1;
  if (!target.blockId) return -1;
  return lines.findIndex(
    (text, index) => parseTaskLine(text, index + 1)?.blockId === target.blockId,
  );
}

/**
 * Applies a completion to one file's lines, cascading down to children and up
 * to a parent. Returns the new lines and how many changed.
 */
export function applyCompletion(
  lines: string[],
  at: number,
  done: boolean,
): { lines: string[]; changed: number } {
  const next = [...lines];
  const tasks = parseAll(next);
  const target = tasks.find((line) => line.index === at);
  if (!target) return { lines: next, changed: 0 };

  let changed = 0;
  const set = (line: Line, state: boolean) => {
    if (line.parsed.done === state) return;
    next[line.index] = renderTaskLine(line.parsed, state);
    line.parsed.done = state;
    changed += 1;
  };

  set(target, done);
  // Ticking a parent ticks everything under it; un-ticking it frees them again.
  for (const child of childrenOf(tasks, at)) set(child, done);

  // And a parent is done exactly when all of its children are.
  let parent = parentOf(tasks, at);
  while (parent) {
    const siblings = childrenOf(tasks, parent.index);
    set(parent, siblings.length > 0 && siblings.every((line) => line.parsed.done));
    parent = parentOf(tasks, parent.index);
  }

  return { lines: next, changed };
}

/** True when a parent still has unfinished children, which blocks committing it. */
export function hasOpenChildren(lines: string[], at: number): boolean {
  const tasks = parseAll(lines);
  return childrenOf(tasks, at).some((line) => !line.parsed.done);
}

async function writeAtomic(filePath: string, contents: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, contents, "utf8");
  await rename(temporary, filePath);
}

/**
 * Applies a completion to every line in one file that carries `blockId`,
 * skipping lines already in the requested state. Two Daily copies of one
 * repeating task share an id (ADR-0008), so they complete together and never
 * twice: dedup is by id and by current state, which also keeps a second tick
 * from toggling a finished line back open.
 */
function applyToBlockId(
  lines: string[],
  blockId: string,
  done: boolean,
): { lines: string[]; changed: number } {
  let next = lines;
  let changed = 0;
  next.forEach((text, index) => {
    const parsed = parseTaskLine(text, index + 1);
    if (parsed?.blockId !== blockId || parsed.done === done) return;
    const result = applyCompletion(next, index, done);
    next = result.lines;
    changed += result.changed;
  });
  return { lines: next, changed };
}

/**
 * Completes a task in the file that holds it, and in the other copy of it if
 * the task has been committed to a Daily Note.
 *
 * Either both files land or neither does: the original contents are kept and
 * restored if the second write fails. The vault is the source of truth, so a
 * half-applied completion is the one outcome that must not happen.
 *
 * Repeating tasks (`#daily`, `#weekly`) are the exception to write-back. Their
 * source line is a standing rule and each Daily copy is one day's instance of
 * it, so completing today's copy must not tick the rule — that would retire it
 * from the pool after one day — and ticking the rule must not rewrite the
 * history of days already lived. Copies of the same id inside one Daily Note
 * are still one instance and complete together.
 */
export async function completeTask(
  database: Database,
  vault: string,
  target: CompletionTarget,
): Promise<CompletionResult> {
  const primaryPath = resolveInside(vault, target.path);
  const primaryBefore = await readFile(primaryPath, "utf8");
  const primaryLines = primaryBefore.split(/\r?\n/);
  const at = locate(primaryLines, target);
  if (at < 0) return { written: [], changed: 0 };

  const parsed = parseTaskLine(primaryLines[at] ?? "", at + 1);
  if (!parsed) return { written: [], changed: 0 };

  let primary = applyCompletion(primaryLines, at, target.done);
  if (parsed.blockId) {
    const siblings = applyToBlockId(primary.lines, parsed.blockId, target.done);
    primary = { lines: siblings.lines, changed: primary.changed + siblings.changed };
  }
  // No early return when nothing changed here: an editor tick saves the note
  // with the box already flipped and then calls this (HANDOFF.md §8, trap 7),
  // so the primary file is often already in the requested state and the work
  // that remains is reaching the other copy.

  // Every other file holding the block id gets the same state. A repeating
  // task has no twins in this sense: see the note above.
  const twins =
    parsed.blockId && !isRepeating(parsed.text)
      ? [
          ...new Set(
            queryTasksByBlockId(database, parsed.blockId)
              .map((task) => task.path)
              .filter((twinPath) => twinPath !== target.path),
          ),
        ]
      : [];

  const written: string[] = [];
  await writeAtomic(primaryPath, primary.lines.join("\n"));
  written.push(target.path);

  try {
    for (const twin of twins) {
      const twinPath = resolveInside(vault, twin);
      const twinLines = (await readFile(twinPath, "utf8")).split(/\r?\n/);
      const updated = applyToBlockId(twinLines, parsed.blockId ?? "", target.done);
      if (updated.changed === 0) continue;
      await writeAtomic(twinPath, updated.lines.join("\n"));
      written.push(twin);
    }
  } catch (error) {
    // Put the first file back rather than leave one copy ticked and one not.
    await writeAtomic(primaryPath, primaryBefore);
    throw error;
  }

  return { written, changed: primary.changed };
}

export function taskFileOf(vault: string, notePath: string): string {
  return path.join(vault, notePath);
}

export interface CarryResult {
  written: string[];
  carried: number;
}

/**
 * Marks a line deferred — `- [>]`, Obsidian's convention. DESIGN.md §5: it
 * separates a task the user moved on from one they abandoned, which is the
 * distinction the postponement count depends on, and it stops every past day
 * reading as a failure.
 */
export async function deferTask(
  vault: string,
  target: { path: string; line?: number; blockId?: string },
): Promise<boolean> {
  const filePath = resolveInside(vault, target.path);
  const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
  const at = locate(lines, { ...target, done: false });
  if (at < 0) return false;
  const parsed = parseTaskLine(lines[at] ?? "", at + 1);
  if (!parsed) return false;

  lines[at] = renderTaskLine({ ...parsed, done: false, deferred: true });
  await writeAtomic(filePath, lines.join("\n"));
  return true;
}

/**
 * Carries yesterday's line into today: the old line is marked deferred, and a
 * fresh copy joins today's Plan with its carry count raised.
 *
 * The copy arrives untimed. Its leading time was a decision about yesterday's
 * shape, and re-arming it silently would fire a notification at an hour that
 * already failed once (DESIGN.md §5).
 */
export async function carryTask(
  vault: string,
  target: { path: string; line?: number; blockId?: string },
  date = localDateString(),
): Promise<CarryResult> {
  const filePath = resolveInside(vault, target.path);
  const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
  const at = locate(lines, { ...target, done: false });
  if (at < 0) return { written: [], carried: 0 };
  const parsed = parseTaskLine(lines[at] ?? "", at + 1);
  if (!parsed) return { written: [], carried: 0 };

  const dailyPath = await createDailyNote(vault, date);
  const dailyFile = resolveInside(vault, dailyPath);
  const dailyLines = (await readFile(dailyFile, "utf8")).split(/\r?\n/);

  const carried = (parsed.carried ?? 0) + 1;
  // Through the shared grammar, so an `@1430` is dropped as surely as `14:30`.
  const text = stripReminderTime(parsed.text);
  const line = renderTaskLine({
    ...parsed,
    text,
    done: false,
    deferred: false,
    carried,
    indent: 0,
    marker: "-",
  });

  const planAt = dailyLines.indexOf("## Plan");
  dailyLines.splice(planAt === -1 ? dailyLines.length : planAt + 1, 0, line);
  await writeAtomic(dailyFile, dailyLines.join("\n"));

  lines[at] = renderTaskLine({ ...parsed, done: false, deferred: true });
  await writeAtomic(filePath, lines.join("\n"));

  return { written: [dailyPath, target.path], carried };
}
