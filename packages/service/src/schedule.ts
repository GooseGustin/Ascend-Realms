import { readFileSync } from "node:fs";
import path from "node:path";
import {
  occurrencesInRange,
  parseSchedule,
  renderScheduleBlock,
  type IsoDate,
  type ParsedSchedule,
  type RecurrenceRule,
  type ScheduleBlock,
  type ScheduleBlockInput,
} from "@ascend/shared";
import { reindexNote } from "./indexer.js";
import { OperationError, type OperationContext } from "./operations.js";
import { ensureNoteIdentity, listRealms, noteVersion, readNote, readTextIfExists, SCHEDULE_PATH, SCHEDULE_SEED, writeFileAtomic } from "./vault.js";
import { withFileLock } from "./write-lock.js";

/**
 * Reading and editing `Core/Schedule.md` (issue #149, spec #145).
 *
 * The file is the user's own Markdown, hand-edited as often as not, so the
 * editor works on LINES: it splits the text keeping every terminator, changes
 * the one line a command targets (or inserts or deletes exactly one), and
 * joins the rest back untouched. Comments, blank lines, CRLF endings and list
 * items the parser cannot read all survive any edit byte for byte.
 */

/** The timetable as the app and the calendar read it. */
export interface ScheduleState extends ParsedSchedule {
  /** The version to quote back as `baseVersion` on the next edit. */
  version: string;
}

/** One block on one day. An overnight block belongs to the day it starts on. */
export interface ScheduleOccurrence {
  date: IsoDate;
  block: ScheduleBlock;
}

function schedulePath(vault: string): string {
  return path.join(vault, ...SCHEDULE_PATH.split("/"));
}

function realmNames(vault: string): Promise<string[]> {
  return listRealms(vault).then((realms) => realms.map((realm) => realm.name));
}

// ---------------------------------------------------------------- reading

/**
 * The blocks of `Schedule.md` that occur between `from` and `to` (inclusive),
 * for one Realm, or for every Realm when `realm` is `undefined`. A block in a
 * Realm's section shows only in that Realm; a block above any heading shows
 * in all; a block under a heading that names no Realm shows in none. One-off
 * blocks occur on their date, repeats by their rule, and a block with a
 * warning that leaves it without a date or start occurs never.
 *
 * Read straight from the file: it is one small note, so no table can drift
 * from it. Synchronous so the calendar can call it where it already is.
 */
export function queryScheduleBlocks(
  context: { vault: string },
  from: IsoDate,
  to: IsoDate,
  realm: string | undefined,
  knownRealms?: readonly string[],
): ScheduleOccurrence[] {
  let text: string;
  try {
    text = readFileSync(schedulePath(context.vault), "utf8");
  } catch {
    return [];
  }
  const found: ScheduleOccurrence[] = [];
  for (const block of parseSchedule(text, knownRealms).blocks) {
    if (block.orphaned) continue;
    if (realm !== undefined && block.realm !== undefined && block.realm.toLowerCase() !== realm.toLowerCase()) continue;
    for (const date of blockDates(block, from, to)) found.push({ date, block });
  }
  return found.sort((a, b) => a.date.localeCompare(b.date) || a.block.start.localeCompare(b.block.start));
}

function blockDates(block: ScheduleBlock, from: IsoDate, to: IsoDate): IsoDate[] {
  if (block.rule) return occurrencesInRange(block.rule, from, to);
  if (block.date !== undefined && block.date >= from && block.date <= to) return [block.date];
  return [];
}

/** Reads and parses the timetable with its version. A missing file reads as empty. */
export async function readSchedule(context: OperationContext): Promise<ScheduleState> {
  const text = (await readTextIfExists(schedulePath(context.vault))) ?? "";
  return { ...parseSchedule(text, await realmNames(context.vault)), version: noteVersion(text) };
}

// ---------------------------------------------------------------- line editing

/** A file as lines with their own terminators, so joining them reproduces it exactly. */
interface Lines {
  text: string[];
  /** `eol[i]` ends `text[i]`; the last is always `""`. */
  eol: string[];
}

function toLines(content: string): Lines {
  const text: string[] = [];
  const eol: string[] = [];
  const pattern = /\r?\n/g;
  let last = 0;
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    text.push(content.slice(last, match.index));
    eol.push(match[0]);
    last = match.index + match[0].length;
  }
  text.push(content.slice(last));
  eol.push("");
  return { text, eol };
}

function fromLines(lines: Lines): string {
  return lines.text.map((line, i) => line + (lines.eol[i] ?? "")).join("");
}

/** The file's own line ending, so an added line matches what is already there. */
function lineEnding(lines: Lines): string {
  return lines.eol.find((value) => value !== "") ?? "\n";
}

const BULLET = /^(\s*[-*+]\s+)/;
const isBlank = (line: string | undefined): boolean => (line ?? "").trim() === "";

/** Inserts `added` lines after index `after`, giving a final line without a terminator one first. */
function insertAfter(lines: Lines, after: number, added: string[]): void {
  const ending = lineEnding(lines);
  if (lines.eol[after] === "") lines.eol[after] = ending;
  // The last entry's terminator is "", so adding at the end keeps it that way.
  const wasLast = after === lines.text.length - 1;
  lines.text.splice(after + 1, 0, ...added);
  lines.eol.splice(after + 1, 0, ...added.map(() => ending));
  if (wasLast) lines.eol[lines.eol.length - 1] = "";
}

/**
 * Where a new block goes, as `{ after, lead, trail }`: the line index to insert
 * behind, whether a blank line should come first (the anchor is prose or a
 * comment, not a list or heading) and whether one should follow (the block
 * lands right in front of a heading).
 */
function blockSlot(
  lines: Lines,
  parsed: ParsedSchedule,
  realm: string | undefined,
): { after: number; lead: boolean; trail: boolean } | undefined {
  let from: number;
  let to: number;
  if (realm === undefined) {
    from = parsed.bodyStart;
    to = (parsed.sections[0]?.line ?? lines.text.length + 1) - 1;
  } else {
    const matches = parsed.sections.filter((section) => section.name.toLowerCase() === realm.toLowerCase());
    const section = matches[matches.length - 1];
    if (!section) return undefined;
    const next = parsed.sections.find((other) => other.line > section.line);
    from = section.line - 1;
    to = (next?.line ?? lines.text.length + 1) - 1;
  }
  // `to` is an exclusive 0-based bound. Walk back to the last non-blank line.
  let anchor = to - 1;
  while (anchor >= from && isBlank(lines.text[anchor])) anchor--;
  if (anchor < from) return { after: from - 1, lead: false, trail: to < lines.text.length && !isBlank(lines.text[to]) };
  const text = lines.text[anchor] ?? "";
  const isItem = BULLET.test(text);
  const isHeading = /^#{1,6}\s/.test(text);
  return { after: anchor, lead: !isItem && !isHeading, trail: false };
}

/** Adds a block line to a realm's section, creating the heading at the end of the file when it is new. */
function addBlockLine(content: string, realm: string | undefined, line: string, knownRealms: readonly string[]): string {
  const lines = toLines(content);
  const parsed = parseSchedule(content, knownRealms);
  const slot = blockSlot(lines, parsed, realm);
  if (slot) {
    const added = [...(slot.lead ? [""] : []), `- ${line}`, ...(slot.trail ? [""] : [])];
    if (slot.after < 0) {
      // Nothing above to hang the line on: it becomes the first line.
      const ending = lineEnding(lines);
      lines.text.unshift(...added);
      lines.eol.unshift(...added.map(() => ending));
    } else {
      insertAfter(lines, slot.after, added);
    }
    return fromLines(lines);
  }
  // A Realm with no section yet: append one.
  let end = lines.text.length - 1;
  while (end >= 0 && isBlank(lines.text[end])) end--;
  const added = [...(end >= 0 ? [""] : []), `## ${realm ?? ""}`, `- ${line}`];
  if (end < 0) {
    const ending = lineEnding(lines);
    lines.text.splice(0, lines.text.length, ...added, "");
    lines.eol.splice(0, lines.eol.length, ...added.map(() => ending), "");
  } else {
    insertAfter(lines, end, added);
  }
  return fromLines(lines);
}

function replaceBlockLine(content: string, block: ScheduleBlock, rendered: string): string {
  const lines = toLines(content);
  const original = lines.text[block.line - 1] ?? "";
  lines.text[block.line - 1] = `${BULLET.exec(original)?.[1] ?? "- "}${rendered}`;
  return fromLines(lines);
}

function removeBlockLine(content: string, block: ScheduleBlock): string {
  const lines = toLines(content);
  lines.text.splice(block.line - 1, 1);
  lines.eol.splice(block.line - 1, 1);
  // Removing a final unterminated line leaves the file ending after the line before it.
  if (lines.eol.length > 0 && block.line - 1 === lines.eol.length) lines.eol[lines.eol.length - 1] = "";
  return fromLines(lines);
}

// ---------------------------------------------------------------- commands

/** What an edit may change. `null` clears an optional part; leaving a key out keeps it. */
export interface ScheduleBlockPatch {
  start?: string;
  end?: string;
  title?: string;
  rule?: RecurrenceRule | null;
  date?: IsoDate | null;
  until?: IsoDate | null;
  /** The Realm section the block lives in; `null` moves it above any heading, to every Realm. */
  realm?: string | null;
}

function inputOf(block: ScheduleBlock, patch: ScheduleBlockPatch): ScheduleBlockInput {
  const pick = <T>(change: T | null | undefined, current: T | undefined): T | undefined =>
    change === undefined ? current : (change ?? undefined);
  return {
    start: patch.start ?? block.start,
    end: patch.end ?? block.end,
    title: patch.title ?? block.title,
    rule: pick(patch.rule, block.rule),
    date: pick(patch.date, block.date),
    until: pick(patch.until, block.until),
  };
}

function render(input: ScheduleBlockInput): string {
  try {
    return renderScheduleBlock(input);
  } catch (error) {
    throw new OperationError("invalid_block", error instanceof Error ? error.message : "Invalid block");
  }
}

function checkRealm(realm: string | undefined | null, known: readonly string[]): string | undefined {
  if (realm === undefined || realm === null) return undefined;
  const match = known.find((name) => name.toLowerCase() === realm.toLowerCase());
  if (!match) throw new OperationError("unknown_realm", `"${realm}" is not a Realm`, 404);
  return match;
}

/**
 * Runs one read-modify-write of `Schedule.md` under its file lock. A
 * `baseVersion` that no longer matches means a hand edit raced the command;
 * it is refused as 409 `note_conflict` with the file as it is now, as a note
 * save is, and nothing is written.
 */
async function mutate(
  context: OperationContext,
  baseVersion: string | undefined,
  change: (content: string, parsed: ParsedSchedule, known: string[]) => string,
): Promise<ScheduleState> {
  if (baseVersion !== undefined && typeof baseVersion !== "string") {
    throw new OperationError("invalid_payload", "A base version must be a string");
  }
  const file = schedulePath(context.vault);
  const known = await realmNames(context.vault);
  await withFileLock(file, async () => {
    const existing = await readTextIfExists(file);
    if (baseVersion !== undefined && noteVersion(existing ?? "") !== baseVersion) {
      throw new OperationError(
        "note_conflict",
        `${SCHEDULE_PATH} changed outside this editor since it was opened`,
        409,
        { current: existing === undefined ? null : await readNote(context.vault, SCHEDULE_PATH) },
      );
    }
    const content = existing ?? ensureNoteIdentity(SCHEDULE_SEED);
    const next = change(content, parseSchedule(content, known), known);
    if (existing === undefined || next !== existing) await writeFileAtomic(file, next);
  });
  await reindexNote(context.database, context.vault, SCHEDULE_PATH);
  context.onChange?.([SCHEDULE_PATH]);
  return readSchedule(context);
}

function target(parsed: ParsedSchedule, line: unknown): ScheduleBlock {
  const block = typeof line === "number" ? parsed.blocks.find((candidate) => candidate.line === line) : undefined;
  if (!block) throw new OperationError("block_not_found", `No block on line ${String(line)}`, 404);
  return block;
}

function requireVersion(baseVersion: unknown): string {
  if (typeof baseVersion !== "string" || baseVersion === "") {
    throw new OperationError("invalid_payload", "An edit needs the baseVersion it was read at");
  }
  return baseVersion;
}

/**
 * Adds a block at the end of its Realm's section (or of the part above any
 * heading), creating the `## <Realm>` heading when the section is new. Only
 * the new line, and a heading and blank line with it, are written.
 */
export async function addScheduleBlock(
  context: OperationContext,
  input: ScheduleBlockInput & { realm?: string | undefined; baseVersion?: string | undefined },
): Promise<ScheduleState> {
  const rendered = render(input);
  return mutate(context, input.baseVersion, (content, _parsed, known) =>
    addBlockLine(content, checkRealm(input.realm, known), rendered, known),
  );
}

/**
 * Rewrites one block's line from its current parts and a patch. Moving a
 * block to another Realm removes its line and adds it to that section; every
 * other line stays as it is. `baseVersion` is required: the line number is
 * only meaningful against the text it was read from.
 */
export async function editScheduleBlock(
  context: OperationContext,
  input: { line: number; baseVersion: string; patch: ScheduleBlockPatch },
): Promise<ScheduleState> {
  const baseVersion = requireVersion(input.baseVersion);
  return mutate(context, baseVersion, (content, parsed, known) => {
    const block = target(parsed, input.line);
    const rendered = render(inputOf(block, input.patch));
    if (input.patch.realm === undefined) return replaceBlockLine(content, block, rendered);
    const realm = checkRealm(input.patch.realm, known);
    if ((realm ?? undefined) === block.realm && !block.orphaned) return replaceBlockLine(content, block, rendered);
    const without = removeBlockLine(content, block);
    return addBlockLine(without, realm, rendered, known);
  });
}

/** Deletes one block's line, and nothing else. */
export async function removeScheduleBlock(
  context: OperationContext,
  input: { line: number; baseVersion: string },
): Promise<ScheduleState> {
  const baseVersion = requireVersion(input.baseVersion);
  return mutate(context, baseVersion, (content, parsed) => removeBlockLine(content, target(parsed, input.line)));
}

/** Ends a repeating block's repeat after `until` (inclusive) by writing `@until<date>`. A one-off cannot be stopped. */
export async function stopScheduleRepeat(
  context: OperationContext,
  input: { line: number; baseVersion: string; until: IsoDate },
): Promise<ScheduleState> {
  const baseVersion = requireVersion(input.baseVersion);
  return mutate(context, baseVersion, (content, parsed) => {
    const block = target(parsed, input.line);
    if (!block.rule) throw new OperationError("not_repeating", "Only a repeating block can be stopped", 409);
    return replaceBlockLine(content, block, render(inputOf(block, { until: input.until })));
  });
}

/** Removes a block's `@until`, so its repeat runs on again. */
export async function reopenScheduleRepeat(
  context: OperationContext,
  input: { line: number; baseVersion: string },
): Promise<ScheduleState> {
  const baseVersion = requireVersion(input.baseVersion);
  return mutate(context, baseVersion, (content, parsed) => {
    const block = target(parsed, input.line);
    if (!block.rule) throw new OperationError("not_repeating", "Only a repeating block can be reopened", 409);
    return replaceBlockLine(content, block, render(inputOf(block, { until: null })));
  });
}
