/**
 * The `@` grammar for Tasks: planned day, recurrence, end date and a time of
 * day with an optional length (issue #146, spec #145).
 *
 * This is the one parser. The Service's indexer decides what is planned,
 * repeating or timed; the app's editor decides what to highlight; later the
 * calendar expands rules into days. They share this file so a highlight can
 * never promise something the index does not hold.
 *
 * Dates cross this API as ISO local-date strings (`YYYY-MM-DD`), never as
 * `Date` objects: a `Date` drags a time zone along, and a rule that says "the
 * 31st" must mean the 31st wherever the Service happens to run.
 *
 * Grammar, tokens case-insensitive, each a whole whitespace-separated word:
 *
 * - `@mon` ... `@sun`   repeat on those weekdays (several allowed)
 * - `@daily` `@weekly` `@monthly`
 * - `@every<N>days|weeks|months`
 * - `@YYYY-MM-DD`       the planned day, or the anchor of a repeat
 * - `@until<YYYY-MM-DD>`  the last day a repeat occurs, inclusive
 * - a leading `@HHMM` or `HH:MM`, optionally followed by `+45m`, `+1h` or `+1h30m`
 *
 * Recurrence, date and `@until` tokens form a run at the END of the text, in
 * any order. A word that is not a token (`@bob`) ends the run, so it stays
 * text and so does everything before it.
 */

import { WEEKDAYS, type Weekday } from "./dates.js";

/** An ISO local date, `YYYY-MM-DD`. A plain string alias, kept for readable signatures. */
export type IsoDate = string;

/** The unit of an `@everyN<unit>` rule. */
export type IntervalUnit = "days" | "weeks" | "months";

/**
 * How a rule repeats.
 *
 * - `daily`: every day
 * - `weekdays`: on the days listed in {@link RecurrenceRule.weekdays}
 * - `weekly`: on the weekday of the anchor
 * - `monthly`: on the day-of-month of the anchor, clamped to a short month's last day
 * - `interval`: every {@link RecurrenceRule.interval} {@link RecurrenceRule.unit}, counted from the anchor
 */
export type RecurrenceKind = "daily" | "weekdays" | "weekly" | "monthly" | "interval";

/** A repeat rule. The only input the occurrence functions take. */
export interface RecurrenceRule {
  kind: RecurrenceKind;
  /** Sorted Monday first. Non-empty only for `weekdays`. */
  weekdays: Weekday[];
  /** 1 unless `kind` is `interval`. */
  interval: number;
  /** `days` unless `kind` is `interval`. */
  unit: IntervalUnit;
  /** The `@YYYY-MM-DD` token, or the first Daily commit once {@link withAnchor} has run. */
  anchor: IsoDate | undefined;
  /** The `@until` date: the last day that can occur, inclusive. */
  until: IsoDate | undefined;
}

/** A time of day with an optional length. */
export interface TimeSpan {
  /** Always `HH:MM`, whichever way it was written. */
  time: string;
  /** Minutes, 1 to 1440. `undefined` when the text gave no length. */
  durationMinutes: number | undefined;
  /** How the start was written, so a render can keep the user's form. */
  style: "at" | "colon";
  /** The token's length as written, so a caller can highlight or strip it. */
  length: number;
}

/** What {@link parseTaskTokens} found in a Task's text. */
export interface TaskTokens {
  /** The leading time, if any. */
  time: TimeSpan | undefined;
  /** The repeat rule, if any recurrence token was present. Its `anchor` is {@link date}, its `until` is {@link until}. */
  rule: RecurrenceRule | undefined;
  /** The `@YYYY-MM-DD` token: the planned day of a one-off Task, or the anchor of a repeat. */
  date: IsoDate | undefined;
  /** The `@until` token. */
  until: IsoDate | undefined;
  /** The text with the leading time and the trailing token run removed, trimmed. */
  body: string;
  /**
   * Offset in the parsed text where the trailing token run starts (at the
   * whitespace before its first token), or the text's length when there is
   * none. The editor uses it to highlight exactly the tokens the index read.
   */
  tailStart: number;
}

/** The tokens in a form safe to send to the app: no body, plus what the UI asks first. */
export interface TaskSchedule {
  /** Start `HH:MM` and length of the leading time. */
  time: Pick<TimeSpan, "time" | "durationMinutes"> | undefined;
  rule: RecurrenceRule | undefined;
  /** The planned day of a one-off Task. Never set on a repeating Task: its date is the rule's anchor. */
  plannedDate: IsoDate | undefined;
  /** True when the rule cannot produce occurrences until it has an anchor. */
  needsStart: boolean;
}

// ---------------------------------------------------------------- dates

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** Whether `value` is a real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  return dayNumber(value) !== undefined;
}

/** Days since 1970-01-01 for a valid ISO date, else `undefined`. Pure UTC arithmetic. */
function dayNumber(value: string): number | undefined {
  const match = ISO_DATE.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  // Date.UTC rolls 02-30 into March; the round trip catches that.
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return undefined;
  }
  return ms / DAY_MS;
}

function fromDayNumber(days: number): IsoDate {
  const date = new Date(days * DAY_MS);
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function requireDay(value: string): number {
  const days = dayNumber(value);
  if (days === undefined) throw new RangeError(`Not an ISO date: ${value}`);
  return days;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Monday-first weekday index, 0 to 6, of a day number. 1970-01-01 was a Thursday (3). */
function weekdayIndex(days: number): number {
  return (((days + 3) % 7) + 7) % 7;
}

// ---------------------------------------------------------------- time

/**
 * `HH:MM` or `@HHMM`, then an optional `+<duration>`, then whitespace or the
 * end. The lookahead makes `@0930+`, `@0930+0m` and `09:30+25h` all fail as a
 * whole: a malformed length is text, never "a time with a lost length".
 */
const TIME_SPAN =
  /^(?:([01]\d|2[0-3]):([0-5]\d)|@([01]\d|2[0-3])([0-5]\d))(?:\+(?:(\d{1,2})h(?:(\d{1,2})m)?|(\d{1,4})m))?(?=\s|$)/;

/**
 * The time of day at the start of `text`, with its length when one follows
 * (`@0930+45m`, `09:30+1h30m`), or `undefined`. A bare four-digit number is
 * never a time: the `@` or the colon says it is a clock reading.
 */
export function parseTimeSpan(text: string): TimeSpan | undefined {
  const match = TIME_SPAN.exec(text);
  if (!match) return undefined;
  const hours = match[1] ?? match[3];
  const minutes = match[2] ?? match[4];
  if (hours === undefined || minutes === undefined) return undefined;
  let durationMinutes: number | undefined;
  if (match[5] !== undefined) {
    const extra = match[6] === undefined ? 0 : Number(match[6]);
    if (match[6] !== undefined && extra > 59) return undefined;
    durationMinutes = Number(match[5]) * 60 + extra;
  } else if (match[7] !== undefined) {
    durationMinutes = Number(match[7]);
  }
  // A zero-length or longer-than-a-day span is a typo, so the whole token is text.
  if (durationMinutes !== undefined && (durationMinutes < 1 || durationMinutes > 1440)) return undefined;
  return {
    time: `${hours}:${minutes}`,
    durationMinutes,
    style: match[1] === undefined ? "at" : "colon",
    length: match[0].length,
  };
}

/** A length in minutes as `45m`, `2h` or `1h30m`. */
export function renderDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h${m}m`;
}

/** A {@link TimeSpan} written back in the form it was read: `@0930+45m` or `09:30+45m`. */
export function renderTimeSpan(span: Pick<TimeSpan, "time" | "durationMinutes" | "style">): string {
  const start = span.style === "colon" ? span.time : `@${span.time.replace(":", "")}`;
  return span.durationMinutes === undefined ? start : `${start}+${renderDuration(span.durationMinutes)}`;
}

// ---------------------------------------------------------------- tokens

const EVERY = /^@every(\d{1,3})(days|weeks|months)$/i;
const UNTIL = /^@until(\d{4}-\d{2}-\d{2})$/i;
const DATE = /^@(\d{4}-\d{2}-\d{2})$/;
const WEEKDAY_TOKEN = /^@(mon|tue|wed|thu|fri|sat|sun)$/i;
const SIMPLE = /^@(daily|weekly|monthly)$/i;

interface Draft {
  kind: RecurrenceKind | undefined;
  weekdays: Set<Weekday>;
  interval: number;
  unit: IntervalUnit;
  date: IsoDate | undefined;
  until: IsoDate | undefined;
}

/** Folds one token into the draft; `false` when it conflicts, which ends the run. */
function accept(draft: Draft, word: string): boolean {
  let match = WEEKDAY_TOKEN.exec(word);
  if (match?.[1]) {
    if (draft.kind !== undefined && draft.kind !== "weekdays") return false;
    const day = match[1].toLowerCase() as Weekday;
    if (draft.weekdays.has(day)) return false;
    draft.kind = "weekdays";
    draft.weekdays.add(day);
    return true;
  }
  match = SIMPLE.exec(word);
  if (match?.[1]) {
    if (draft.kind !== undefined) return false;
    draft.kind = match[1].toLowerCase() as RecurrenceKind;
    return true;
  }
  match = EVERY.exec(word);
  if (match?.[1] && match[2]) {
    const interval = Number(match[1]);
    if (draft.kind !== undefined || interval < 1) return false;
    draft.kind = "interval";
    draft.interval = interval;
    draft.unit = match[2].toLowerCase() as IntervalUnit;
    return true;
  }
  match = UNTIL.exec(word);
  if (match?.[1]) {
    if (draft.until !== undefined || !isIsoDate(match[1])) return false;
    draft.until = match[1];
    return true;
  }
  match = DATE.exec(word);
  if (match?.[1]) {
    if (draft.date !== undefined || !isIsoDate(match[1])) return false;
    draft.date = match[1];
    return true;
  }
  return false;
}

/**
 * Reads every `@` token off a Task's text.
 *
 * `text` is what follows the checkbox, with the block id and the carry count
 * already lifted off (as `ParsedTaskLine.text` is). The leading time is read
 * first, then the trailing run of tokens is peeled from the end, so tokens
 * parse in any order and anything else, including an unknown `@word`, stays
 * in `body`.
 */
export function parseTaskTokens(text: string): TaskTokens {
  const time = parseTimeSpan(text);
  let rest = time ? text.slice(time.length) : text;
  const draft: Draft = {
    kind: undefined,
    weekdays: new Set(),
    interval: 1,
    unit: "days",
    date: undefined,
    until: undefined,
  };
  let tailStart = text.length;
  for (;;) {
    const trimmed = rest.trimEnd();
    const cut = Math.max(trimmed.lastIndexOf(" "), trimmed.lastIndexOf("\t"));
    const word = trimmed.slice(cut + 1);
    // The leading word may itself be a token (`@daily` alone is a rule), but
    // a time token has already been taken off the front.
    if (!word.startsWith("@") || !accept(draft, word)) break;
    rest = trimmed.slice(0, Math.max(cut, 0));
    tailStart = (time ? time.length : 0) + rest.length;
  }
  const rule: RecurrenceRule | undefined =
    draft.kind === undefined
      ? undefined
      : {
          kind: draft.kind,
          weekdays: WEEKDAYS.filter((day) => draft.weekdays.has(day)),
          interval: draft.interval,
          unit: draft.unit,
          anchor: draft.date,
          until: draft.until,
        };
  return { time, rule, date: draft.date, until: draft.until, body: rest.trim(), tailStart };
}

/** Whether a Task's text carries a recurrence token. A planned day alone is not a repeat. */
export function isRepeating(text: string): boolean {
  return parseTaskTokens(text).rule !== undefined;
}

/** The recurrence tokens of a rule, in canonical order: `@mon @wed`, `@daily`, `@every2weeks`. */
function ruleWords(rule: RecurrenceRule): string[] {
  switch (rule.kind) {
    case "weekdays":
      return WEEKDAYS.filter((day) => rule.weekdays.includes(day)).map((day) => `@${day}`);
    case "interval":
      return [`@every${rule.interval}${rule.unit}`];
    default:
      return [`@${rule.kind}`];
  }
}

/** The recurrence tokens of a rule as one string, e.g. `@mon @wed` or `@every2weeks`. */
export function renderRecurrence(rule: RecurrenceRule): string {
  return ruleWords(rule).join(" ");
}

/**
 * A Task's text assembled from tokens, in canonical order: time, body,
 * recurrence, `@date`, `@until`. A write that changes one token goes through
 * parse, change, render, so the order never drifts.
 */
export function renderTaskText(tokens: TaskTokens): string {
  const parts: string[] = [];
  if (tokens.time) parts.push(renderTimeSpan(tokens.time));
  if (tokens.body) parts.push(tokens.body);
  if (tokens.rule) parts.push(...ruleWords(tokens.rule));
  if (tokens.date) parts.push(`@${tokens.date}`);
  if (tokens.until) parts.push(`@until${tokens.until}`);
  return parts.join(" ");
}

/**
 * The text a Daily commit copy carries: the planned `@date` is dropped, the
 * recurrence and `@until` tokens stay (spec #145: the date is a plan, and
 * committing is the day it happens). A repeating Task's `@date` is its
 * anchor, and the copy's own Daily Note date replaces it, so it goes too.
 * Text with no date token is returned byte for byte.
 */
export function withoutPlannedDate(text: string): string {
  const tokens = parseTaskTokens(text);
  if (tokens.date === undefined) return text;
  return renderTaskText({ ...tokens, date: undefined, rule: tokens.rule && { ...tokens.rule, anchor: undefined } });
}

/** The scheduling facts of a Task's text, for the index and the app. `anchor` overrides a missing `@date` for a repeat. */
export function taskSchedule(text: string, committedOn?: IsoDate): TaskSchedule {
  const tokens = parseTaskTokens(text);
  const rule = tokens.rule ? withAnchor(tokens.rule, committedOn) : undefined;
  return {
    time: tokens.time && { time: tokens.time.time, durationMinutes: tokens.time.durationMinutes },
    rule,
    plannedDate: tokens.rule ? undefined : tokens.date,
    needsStart: rule ? needsStartDate(rule) : false,
  };
}

// ---------------------------------------------------------------- occurrence

/**
 * The rule with a fallback anchor: its own `@date` wins, otherwise `fallback`,
 * which is the date of the Daily Note the Task was first committed to (the
 * earliest Daily copy that carries its block id).
 */
export function withAnchor(rule: RecurrenceRule, fallback: IsoDate | undefined): RecurrenceRule {
  return rule.anchor !== undefined || fallback === undefined ? rule : { ...rule, anchor: fallback };
}

/**
 * Whether the rule reports "needs a start date". `weekly`, `monthly` and
 * `interval` are defined relative to an anchor and produce nothing without
 * one. `daily` and `weekdays` mean the same on any day, so they do not need
 * one (an anchor, when present, still marks where they begin).
 */
export function needsStartDate(rule: RecurrenceRule): boolean {
  return rule.anchor === undefined && (rule.kind === "weekly" || rule.kind === "monthly" || rule.kind === "interval");
}

/** Whether `rule` occurs on `date`. Both bounds are inclusive; a rule that needs a start date and has none never occurs. */
export function occursOn(rule: RecurrenceRule, date: IsoDate): boolean {
  const day = requireDay(date);
  if (needsStartDate(rule)) return false;
  const anchor = rule.anchor === undefined ? undefined : requireDay(rule.anchor);
  if (anchor !== undefined && day < anchor) return false;
  if (rule.until !== undefined && day > requireDay(rule.until)) return false;

  switch (rule.kind) {
    case "daily":
      return true;
    case "weekdays": {
      const name = WEEKDAYS[weekdayIndex(day)];
      return name !== undefined && rule.weekdays.includes(name);
    }
    case "weekly":
      return anchor !== undefined && (day - anchor) % 7 === 0;
    case "monthly":
      return anchor !== undefined && sameMonthDay(anchor, day);
    case "interval": {
      if (anchor === undefined) return false;
      if (rule.unit === "days") return (day - anchor) % rule.interval === 0;
      if (rule.unit === "weeks") return (day - anchor) % (7 * rule.interval) === 0;
      const a = new Date(anchor * DAY_MS);
      const d = new Date(day * DAY_MS);
      const months = (d.getUTCFullYear() - a.getUTCFullYear()) * 12 + d.getUTCMonth() - a.getUTCMonth();
      return months % rule.interval === 0 && sameMonthDay(anchor, day);
    }
  }
}

/** Whether `day` is the anchor's day-of-month, or the month's last day when the month is too short for it. */
function sameMonthDay(anchor: number, day: number): boolean {
  const wanted = new Date(anchor * DAY_MS).getUTCDate();
  const d = new Date(day * DAY_MS);
  return d.getUTCDate() === Math.min(wanted, daysInMonth(d.getUTCFullYear(), d.getUTCMonth() + 1));
}

/**
 * Every date in `[from, to]`, both inclusive, on which `rule` occurs, in
 * order. An empty list when `from` is after `to` or the rule needs a start date.
 */
export function occurrencesInRange(rule: RecurrenceRule, from: IsoDate, to: IsoDate): IsoDate[] {
  const start = requireDay(from);
  const end = requireDay(to);
  const found: IsoDate[] = [];
  if (needsStartDate(rule)) return found;
  for (let day = start; day <= end; day += 1) {
    const iso = fromDayNumber(day);
    if (occursOn(rule, iso)) found.push(iso);
  }
  return found;
}

/**
 * The first occurrence on or after `from`, looking at most `horizonDays`
 * ahead (default 400, enough for any rule but a yearly gap of months), or
 * `undefined`. Feeds the pool's "next: Wed" label.
 */
export function nextOccurrence(rule: RecurrenceRule, from: IsoDate, horizonDays = 400): IsoDate | undefined {
  const start = requireDay(from);
  if (needsStartDate(rule)) return undefined;
  for (let day = start; day <= start + horizonDays; day += 1) {
    const iso = fromDayNumber(day);
    if (occursOn(rule, iso)) return iso;
  }
  return undefined;
}
