/**
 * The `Core/Schedule.md` grammar: weekly timetable blocks (issue #149, spec #145).
 *
 * ```
 * ## Coding
 * - 09:00-10:30 Deep work @mon @wed
 * - 14:00-15:00 Review @weekly @2026-12-21
 *
 * - 23:00-07:00 Sleep @daily
 * ```
 *
 * A block is a list item that starts with `HH:MM-HH:MM`, then a title, then
 * the shared recurrence, anchor and `@until` tokens of `recurrence.ts`. An end
 * earlier than the start means the block crosses midnight. A `## <Realm>`
 * heading groups the blocks below it; blocks above any heading show in every
 * Realm.
 *
 * The parser never judges a line it cannot read as wrong to keep: every line
 * of the file stays where it is, and an unreadable list item is reported as a
 * warning with its line number. That is what lets the Service's editor change
 * one line and leave the rest of a hand-written file byte for byte alone.
 */

import {
  isIsoDate,
  needsStartDate,
  parseTaskTokens,
  renderRecurrence,
  type IsoDate,
  type RecurrenceRule,
} from "./recurrence.js";

/** Why a line or a block needs the user's attention. */
export type ScheduleWarningKind =
  /** A list item that does not start with a valid time range. */
  | "unreadable"
  /** A `## ` heading that names no known Realm. Its blocks show in no Realm. */
  | "unknown-realm"
  /** A block with neither a repeat rule nor a date. */
  | "no-schedule"
  /** A weekly, monthly or interval repeat with no `@YYYY-MM-DD` to count from. */
  | "needs-start";

/** One thing the parser could not fully accept. */
export interface ScheduleWarning {
  /** 1-based line in the file. */
  line: number;
  kind: ScheduleWarningKind;
  message: string;
}

/** A timetable block as read from one line of `Schedule.md`. */
export interface ScheduleBlock {
  /** 1-based line in the file; the key every edit command targets. */
  line: number;
  /** `HH:MM`. */
  start: string;
  /** `HH:MM`. */
  end: string;
  /** True when the end is earlier than the start: the block runs into the next day. */
  overnight: boolean;
  /** Minutes from start to end, across midnight when {@link overnight}. */
  durationMinutes: number;
  title: string;
  /** The repeat rule, with `anchor` and `until` filled from the date tokens. */
  rule: RecurrenceRule | undefined;
  /** The `@YYYY-MM-DD` token: the day of a one-off block or the anchor of a repeat. */
  date: IsoDate | undefined;
  /** The `@until` token. */
  until: IsoDate | undefined;
  /** The Realm heading above the block, as the Realm is spelled; `undefined` above any heading. */
  realm: string | undefined;
  /** True when the heading names no known Realm: the block then shows in no Realm. */
  orphaned: boolean;
  /** The first problem with this block, or `undefined` when it is sound. */
  warning: ScheduleWarning | undefined;
  /** The line exactly as the file holds it, so a panel can show a block it must not rewrite. */
  raw: string;
}

/** What {@link parseSchedule} read. */
export interface ParsedSchedule {
  blocks: ScheduleBlock[];
  warnings: ScheduleWarning[];
  /** Every `## ` heading, in file order, so an editor can find where a Realm's blocks end. */
  sections: ScheduleSection[];
  /** 0-based index of the first line after any frontmatter. */
  bodyStart: number;
}

/** A `## <Realm>` heading. */
export interface ScheduleSection {
  /** 1-based line of the heading. */
  line: number;
  /** The heading text, as written. */
  name: string;
}

/** The parts of a block a caller supplies to add or rewrite one. */
export interface ScheduleBlockInput {
  /** `HH:MM`. */
  start: string;
  /** `HH:MM`. */
  end: string;
  title: string;
  /** The repeat rule; its own `anchor` and `until` are ignored in favour of {@link date} and {@link until}. */
  rule?: RecurrenceRule | undefined;
  date?: IsoDate | undefined;
  until?: IsoDate | undefined;
}

const TIME_RANGE = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})(?=\s|$)/;
const LIST_ITEM = /^(\s*[-*+]\s+)(.*)$/;
const REALM_HEADING = /^##\s+(.+?)\s*#*\s*$/;

/** Splits text into lines on `\n` or `\r\n`; the terminators are not part of the lines. */
export function splitScheduleLines(text: string): string[] {
  return text.split(/\r?\n/);
}

function minutesOf(hours: number, minutes: number): number | undefined {
  if (hours > 23 || minutes > 59) return undefined;
  return hours * 60 + minutes;
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Whether `value` is `HH:MM`, 00:00 to 23:59. */
export function isClockTime(value: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return match !== null && minutesOf(Number(match[1]), Number(match[2])) !== undefined;
}

interface Head {
  start: string;
  end: string;
  overnight: boolean;
  durationMinutes: number;
  rest: string;
}

/** Reads the time range off the front of a list item's text. Zero-length ranges are refused. */
function readHead(text: string): Head | undefined {
  const match = TIME_RANGE.exec(text);
  if (!match) return undefined;
  const start = minutesOf(Number(match[1]), Number(match[2]));
  const end = minutesOf(Number(match[3]), Number(match[4]));
  if (start === undefined || end === undefined || start === end) return undefined;
  const overnight = end < start;
  return {
    start: clock(start),
    end: clock(end),
    overnight,
    durationMinutes: overnight ? 1440 - start + end : end - start,
    rest: text.slice(match[0].length).trim(),
  };
}

/**
 * Reads `Schedule.md`.
 *
 * `knownRealms` are the Realm names that exist; a `## ` heading outside the
 * list is a warning and orphans its blocks. Left out, every heading is taken
 * as a Realm. Frontmatter, HTML comments and fenced code are skipped, so the
 * seeded format note, whose examples look like blocks, adds none.
 */
export function parseSchedule(text: string, knownRealms?: readonly string[]): ParsedSchedule {
  const blocks: ScheduleBlock[] = [];
  const sections: ScheduleSection[] = [];
  const warnings: ScheduleWarning[] = [];
  const lines = splitScheduleLines(text);
  const known = knownRealms?.map((name) => [name.toLowerCase(), name] as const);

  let realm: string | undefined;
  let orphaned = false;
  let inComment = false;
  let inFence = false;
  let index = 0;

  // A leading `---` block is frontmatter; its lines are never blocks.
  if ((lines[0] ?? "").replace(/^﻿/, "").trimEnd() === "---") {
    const close = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
    if (close > 0) index = close + 1;
  }

  const bodyStart = index;
  for (; index < lines.length; index++) {
    const raw = lines[index] ?? "";
    const lineNumber = index + 1;
    const trimmed = raw.trim();

    if (inComment) {
      if (trimmed.includes("-->")) inComment = false;
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (trimmed.startsWith("<!--")) {
      if (!trimmed.includes("-->", 4)) inComment = true;
      continue;
    }

    const heading = REALM_HEADING.exec(raw);
    if (heading && heading[1] !== undefined) {
      const name = heading[1];
      const match = known?.find(([lower]) => lower === name.toLowerCase());
      sections.push({ line: lineNumber, name });
      realm = match ? match[1] : name;
      orphaned = known !== undefined && match === undefined;
      if (orphaned) {
        warnings.push({
          line: lineNumber,
          kind: "unknown-realm",
          message: `"${name}" is not a Realm, so its blocks show in no Realm`,
        });
      }
      continue;
    }

    const item = LIST_ITEM.exec(raw);
    if (!item || item[2] === undefined) continue;
    const head = readHead(item[2]);
    if (!head) {
      warnings.push({
        line: lineNumber,
        kind: "unreadable",
        message: "Not a block: a block starts with a time range like 09:00-10:30",
      });
      continue;
    }

    const tokens = parseTaskTokens(head.rest);
    let warning: ScheduleWarning | undefined;
    if (!tokens.rule && tokens.date === undefined) {
      warning = { line: lineNumber, kind: "no-schedule", message: "Add a day (@2026-12-21) or a repeat (@daily, @mon)" };
    } else if (tokens.rule && needsStartDate(tokens.rule)) {
      warning = { line: lineNumber, kind: "needs-start", message: "This repeat needs a start day, like @2026-12-21" };
    }
    if (warning) warnings.push(warning);
    blocks.push({
      line: lineNumber,
      start: head.start,
      end: head.end,
      overnight: head.overnight,
      durationMinutes: head.durationMinutes,
      title: tokens.body,
      rule: tokens.rule,
      date: tokens.date,
      until: tokens.until,
      realm,
      orphaned,
      warning,
      raw,
    });
  }
  return { blocks, warnings: warnings.sort((a, b) => a.line - b.line), sections, bodyStart };
}

/**
 * The text of a block after its list marker, in canonical order: time range,
 * title, recurrence, `@date`, `@until`. Throws a `RangeError` for input the
 * parser would read back differently (a bad time, a title that ends in an
 * `@` token or spans lines), so a command can never write a line it cannot
 * parse.
 */
export function renderScheduleBlock(input: ScheduleBlockInput): string {
  if (!isClockTime(input.start) || !isClockTime(input.end) || input.start === input.end) {
    throw new RangeError("A block needs a start and a different end time, as HH:MM");
  }
  for (const [name, value] of [["date", input.date], ["until", input.until]] as const) {
    if (value !== undefined && !isIsoDate(value)) throw new RangeError(`The ${name} must be YYYY-MM-DD`);
  }
  const title = input.title.trim();
  if (title === "" || /[\r\n]/.test(title)) throw new RangeError("A block needs a one-line title");
  const parts = [`${input.start}-${input.end}`, title];
  if (input.rule) parts.push(renderRecurrence(input.rule));
  if (input.date) parts.push(`@${input.date}`);
  if (input.until) parts.push(`@until${input.until}`);
  const rendered = parts.join(" ");
  // Round trip: a title like "Call @mon" would be swallowed into the rule.
  const head = readHead(rendered);
  if (!head || parseTaskTokens(head.rest).body !== title) {
    throw new RangeError("The title cannot end in an @ token; it would be read as part of the schedule");
  }
  return rendered;
}
