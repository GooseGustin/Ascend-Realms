import { readFile } from "node:fs/promises";
import type { Database } from "bun:sqlite";
import {
  applyRepeat,
  isIsoDate,
  localDateString,
  parseRuleTokens,
  parseTaskTokens,
  renderTaskText,
  stripReminderTime,
  type RepeatPatch,
} from "@ascend/shared";
import {
  createDailyNote,
  dailyNotePath,
  isDailyNotePath,
  noteVersion,
  parseTaskLine,
  readTextIfExists,
  renderTaskLine,
  StaleNoteError,
  writeFileAtomic,
  type ParsedTaskLine,
} from "./vault.js";

import { isRepeating } from "./vault.js";

export { isRepeating };
import { queryTasksByBlockId } from "./indexer.js";
import { resolveVaultNote, type VaultPath } from "./vault-path.js";
import { withFileLock, withFileLocks } from "./write-lock.js";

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

/** One file a multi-file write changed: what it held, and what was written. */
interface WrittenFile {
  file: string;
  before: string;
  after: string;
}

/**
 * Undoes a multi-file write, newest first. Each file goes back only if it
 * still holds exactly what this write put there. The lock keeps other Ascend
 * writes out, but Obsidian is a second writer, and restoring over its edit
 * would lose that edit to save one already lost.
 */
async function rollBack(written: WrittenFile[]): Promise<void> {
  for (const entry of [...written].reverse()) {
    // One file that cannot be read or restored must not stop the others, and
    // the caller rethrows the failure that started the rollback.
    try {
      if ((await readTextIfExists(entry.file)) === entry.after) {
        await writeFileAtomic(entry.file, entry.before);
      }
    } catch {
      continue;
    }
  }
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
 * Repeating tasks (a recurrence token such as `@daily`) are the exception to write-back. Their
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
  const primary = await resolveVaultNote(vault, target.path);
  // The twins are only known once the primary line has been read, and every
  // file must be locked before any is read, in one fixed order, or ticking the
  // source and its Daily copy at once would deadlock. So the files are found
  // first, then locked together, then read again under the lock; if the set
  // changed in between, the lock is released and the files found again.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const twins = await findTwins(database, vault, primary, target);
    if (twins === undefined) return { written: [], changed: 0 };
    const files = [primary.absolute, ...twins.map((twin) => twin.absolute)];
    const result = await withFileLocks(files, async () => {
      const current = await findTwins(database, vault, primary, target);
      if (current === undefined) return { written: [], changed: 0 };
      if (!sameFiles(current, twins)) return undefined;
      return completeLocked(primary, twins, target);
    });
    if (result) return result;
  }
  throw new Error(`The copies of that task kept changing while it was being completed; try again`);
}

/**
 * The other files that hold the task's block id, or `undefined` when the
 * primary line is not a task. Read from the index; a repeating task has no
 * twins in this sense (see {@link completeTask}).
 */
async function findTwins(
  database: Database,
  vault: string,
  primary: VaultPath,
  target: CompletionTarget,
): Promise<VaultPath[] | undefined> {
  const lines = (await readFile(primary.absolute, "utf8")).split(/\r?\n/);
  const at = locate(lines, target);
  const parsed = at < 0 ? undefined : parseTaskLine(lines[at] ?? "", at + 1);
  if (!parsed) return undefined;
  if (!parsed.blockId || isRepeating(parsed.text)) return [];
  const paths = [
    ...new Set(
      queryTasksByBlockId(database, parsed.blockId)
        .map((task) => task.path)
        .filter((twinPath) => twinPath !== primary.relative),
    ),
  ];
  return Promise.all(paths.map((twinPath) => resolveVaultNote(vault, twinPath)));
}

function sameFiles(left: VaultPath[], right: VaultPath[]): boolean {
  const key = (files: VaultPath[]) => files.map((file) => file.absolute).sort().join("\n");
  return key(left) === key(right);
}

/** The completion itself, with the primary file and every twin already locked. */
async function completeLocked(
  primary: VaultPath,
  twins: VaultPath[],
  target: CompletionTarget,
): Promise<CompletionResult> {
  const primaryBefore = await readFile(primary.absolute, "utf8");
  const primaryLines = primaryBefore.split(/\r?\n/);
  const at = locate(primaryLines, target);
  const parsed = at < 0 ? undefined : parseTaskLine(primaryLines[at] ?? "", at + 1);
  if (!parsed) return { written: [], changed: 0 };

  let next = applyCompletion(primaryLines, at, target.done);
  if (parsed.blockId) {
    const siblings = applyToBlockId(next.lines, parsed.blockId, target.done);
    next = { lines: siblings.lines, changed: next.changed + siblings.changed };
  }
  // No early return when nothing changed here: an editor tick saves the note
  // with the box already flipped and then calls this (HANDOFF.md §8, trap 7),
  // so the primary file is often already in the requested state and the work
  // that remains is reaching the other copy.

  const written: WrittenFile[] = [];
  const writtenPaths: string[] = [];
  try {
    const primaryAfter = next.lines.join("\n");
    await writeFileAtomic(primary.absolute, primaryAfter);
    written.push({ file: primary.absolute, before: primaryBefore, after: primaryAfter });
    writtenPaths.push(target.path);

    for (const twin of twins) {
      const before = await readFile(twin.absolute, "utf8");
      const updated = applyToBlockId(before.split(/\r?\n/), parsed.blockId ?? "", target.done);
      if (updated.changed === 0) continue;
      const after = updated.lines.join("\n");
      await writeFileAtomic(twin.absolute, after);
      written.push({ file: twin.absolute, before, after });
      writtenPaths.push(twin.relative);
    }
  } catch (error) {
    // Every file already written goes back, rather than leave one copy
    // ticked and another not.
    await rollBack(written);
    throw error;
  }

  return { written: writtenPaths, changed: next.changed };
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
  const filePath = (await resolveVaultNote(vault, target.path)).absolute;
  return withFileLock(filePath, async () => {
    const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
    const at = locate(lines, { ...target, done: false });
    if (at < 0) return false;
    const parsed = parseTaskLine(lines[at] ?? "", at + 1);
    if (!parsed) return false;

    lines[at] = renderTaskLine({ ...parsed, done: false, deferred: true });
    await writeFileAtomic(filePath, lines.join("\n"));
    return true;
  });
}

/**
 * Carries yesterday's line into today: the old line is marked deferred, and a
 * fresh copy joins today's Plan with its carry count raised.
 *
 * The copy arrives untimed. Its leading time was a decision about yesterday's
 * shape, and re-arming it silently would fire a notification at an hour that
 * already failed once (DESIGN.md §5).
 *
 * Carrying is idempotent. A line already deferred or done has been dealt with,
 * so a double click carries once. And when today's Plan already holds an open
 * copy with the same block id, as a crash between the two writes leaves it,
 * only yesterday's line is deferred. If the second write fails, the first is
 * rolled back.
 */
export async function carryTask(
  vault: string,
  target: { path: string; line?: number; blockId?: string },
  date = localDateString(),
): Promise<CarryResult> {
  const source = await resolveVaultNote(vault, target.path);
  const daily = await resolveVaultNote(vault, dailyNotePath(date));
  if (source.absolute === daily.absolute) {
    throw new Error("A task cannot be carried into the note it is already in");
  }
  return withFileLocks([source.absolute, daily.absolute], () =>
    carryLocked(vault, source.absolute, target, date),
  );
}

async function carryLocked(
  vault: string,
  filePath: string,
  target: { path: string; line?: number; blockId?: string },
  date: string,
): Promise<CarryResult> {
  const sourceBefore = await readFile(filePath, "utf8");
  const lines = sourceBefore.split(/\r?\n/);
  const at = locate(lines, { ...target, done: false });
  if (at < 0) return { written: [], carried: 0 };
  const parsed = parseTaskLine(lines[at] ?? "", at + 1);
  if (!parsed || parsed.deferred || parsed.done) return { written: [], carried: 0 };

  const dailyPath = await createDailyNote(vault, date);
  const dailyFile = (await resolveVaultNote(vault, dailyPath)).absolute;
  const dailyBefore = await readFile(dailyFile, "utf8");
  const dailyLines = dailyBefore.split(/\r?\n/);
  const alreadyCarried =
    parsed.blockId !== undefined &&
    dailyLines.some((text, index) => {
      const copy = parseTaskLine(text, index + 1);
      return copy !== undefined && copy.blockId === parsed.blockId && !copy.done && !copy.deferred;
    });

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

  const written: WrittenFile[] = [];
  try {
    if (!alreadyCarried) {
      const planAt = dailyLines.indexOf("## Plan");
      dailyLines.splice(planAt === -1 ? dailyLines.length : planAt + 1, 0, line);
      const dailyAfter = dailyLines.join("\n");
      await writeFileAtomic(dailyFile, dailyAfter);
      written.push({ file: dailyFile, before: dailyBefore, after: dailyAfter });
    }

    lines[at] = renderTaskLine({ ...parsed, done: false, deferred: true });
    await writeFileAtomic(filePath, lines.join("\n"));
  } catch (error) {
    // Today's copy goes back rather than leave the task open in both days.
    await rollBack(written);
    throw error;
  }

  return { written: alreadyCarried ? [target.path] : [dailyPath, target.path], carried };
}

/** What {@link planTask} needs: the line, the new day, and optionally the version the caller saw. */
export interface PlanTarget {
  path: string;
  line?: number;
  blockId?: string;
  /** The new Planned day, `YYYY-MM-DD`. */
  date: string;
  /** The version of the note the caller read; a note that changed since is refused. */
  baseVersion?: string | undefined;
}

/**
 * Moves a one-off Task to another Planned day (calendar drag, spec #145). Only
 * that line's `@YYYY-MM-DD` changes: the text goes through the shared parse,
 * change, render path, so the time, length and block id are kept and the token
 * order stays canonical. A repeating Task is refused (its date is an Anchor,
 * and moving it would change every occurrence), and so is a line in a Daily
 * Note, whose copy carries no planned date by design (ADR-0037).
 *
 * `line` is trusted only while the line there is a Task with the given
 * `blockId`; otherwise the block id finds it, so a note edited since the
 * calendar was drawn does not move the wrong line.
 */
export async function planTask(vault: string, target: PlanTarget): Promise<{ written: boolean }> {
  if (!isIsoDate(target.date)) throw new Error(`"${target.date}" is not a date; use YYYY-MM-DD`);
  return rewriteSourceTask(
    vault,
    target,
    "A Task in a Daily Note has no planned day to move; drag its source Task instead",
    (text) => {
      const tokens = parseTaskTokens(text);
      if (tokens.rule) throw new Error("A repeating Task cannot be dragged to a day; edit its repeat instead");
      return renderTaskText({ ...tokens, date: target.date });
    },
  );
}

/**
 * Rewrites the text of one source Task line, and nothing else in the file.
 * The one path for every calendar-style edit of a line ({@link planTask},
 * {@link repeatTask}): the file lock, the version check, the line-or-block-id
 * lookup and CRLF all live here, so each edit is only "text in, text out".
 * A line whose text would not change is not written.
 */
async function rewriteSourceTask(
  vault: string,
  target: Pick<PlanTarget, "path" | "line" | "blockId" | "baseVersion">,
  dailyRefusal: string,
  edit: (text: string) => string,
): Promise<{ written: boolean }> {
  const file = await resolveVaultNote(vault, target.path);
  if (isDailyNotePath(file.relative)) throw new Error(dailyRefusal);
  return withFileLock(file.absolute, async () => {
    const content = await readFile(file.absolute, "utf8");
    if (target.baseVersion !== undefined && noteVersion(content) !== target.baseVersion) {
      throw new StaleNoteError(file.relative, undefined);
    }
    // Split on "\n" only, so a CRLF file keeps its "\r" and is written back as it was.
    const lines = content.split("\n");
    const bare = lines.map((text) => text.replace(/\r$/, ""));
    const at = locatePlanned(bare, target);
    if (at < 0) return { written: false };
    const parsed = parseTaskLine(bare[at] ?? "", at + 1);
    if (!parsed) return { written: false };
    const text = edit(parsed.text);
    if (text === parsed.text) return { written: false };
    const ending = (lines[at] ?? "").endsWith("\r") ? "\r" : "";
    lines[at] = renderTaskLine({ ...parsed, text }) + ending;
    await writeFileAtomic(file.absolute, lines.join("\n"));
    return { written: true };
  });
}

/**
 * What {@link repeatTask} changes. A field left `undefined` is kept as it is;
 * `null` removes it. `rule` is the recurrence tokens a user would type
 * (`@mon @wed`), so a client never builds a rule object of its own.
 */
export interface RepeatTarget {
  path: string;
  line?: number;
  blockId?: string;
  rule?: string | null | undefined;
  date?: string | null | undefined;
  until?: string | null | undefined;
  /** The version of the note the caller read; a note that changed since is refused. */
  baseVersion?: string | undefined;
}

/**
 * Sets, changes or removes a Task's recurrence (`task.repeat.set`: the
 * picker, "Stop repeating after", "Remove repeat"). Only the recurrence,
 * `@date` and `@until` tokens of that one line change; its time, body, other
 * tokens and block id keep their place, and no other line or file is written.
 */
export async function repeatTask(vault: string, target: RepeatTarget): Promise<{ written: boolean }> {
  const patch: RepeatPatch = {};
  if (target.rule !== undefined) {
    if (target.rule === null) patch.rule = null;
    else {
      const rule = parseRuleTokens(target.rule);
      if (!rule) throw new Error(`"${target.rule}" is not a repeat; use tokens like @mon @wed, @daily or @every2weeks`);
      patch.rule = rule;
    }
  }
  for (const key of ["date", "until"] as const) {
    const value = target[key];
    if (value === undefined) continue;
    if (value !== null && !isIsoDate(value)) throw new Error(`"${value}" is not a date; use YYYY-MM-DD`);
    patch[key] = value;
  }
  return rewriteSourceTask(
    vault,
    target,
    "A Task in a Daily Note has no repeat of its own; edit its source Task instead",
    (text) => {
      const next = applyRepeat(text, patch);
      const tokens = parseTaskTokens(next);
      if (tokens.until && tokens.date && tokens.until < tokens.date) {
        throw new Error("The end date is before the start date");
      }
      return next;
    },
  );
}

/** The index of the Task line a plan names: its line if that still holds the block id, else the block id. */
function locatePlanned(lines: string[], target: Pick<PlanTarget, "line" | "blockId">): number {
  const taskAt = (index: number) => parseTaskLine(lines[index] ?? "", index + 1);
  if (target.line !== undefined && target.line > 0) {
    const at = target.line - 1;
    const parsed = taskAt(at);
    if (parsed && (target.blockId === undefined || parsed.blockId === target.blockId)) return at;
  }
  if (!target.blockId) return -1;
  return lines.findIndex((_, index) => taskAt(index)?.blockId === target.blockId);
}
