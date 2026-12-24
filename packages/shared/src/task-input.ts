/**
 * Natural-language dates and repeats in the add field (issue #151, spec #145).
 *
 * "Water the plants every other tuesday" becomes the text
 * `Water the plants @every2weeks @2026-03-03`. A relative word is never
 * written to a file: this runs in the app before saving and always resolves
 * to ISO dates and `@` tokens, against a `today` the caller passes in.
 *
 * Only the END of the input is read, because a Task's title is free text and
 * "Write daily report" must stay a title. The longest tail that reads as a
 * whole phrase wins, so "Buy milk tomorrow" takes `tomorrow` and leaves the
 * title alone. Input with no phrase is returned as it was typed. Input that
 * clearly meant a phrase (`every 0 days`, `until feb 30`) is refused with a
 * plain sentence rather than saved as a title nobody meant.
 *
 * Recognised, case-insensitive:
 *
 * - dates: `today`, `tomorrow`, `day after tomorrow`, `next week`, `friday`,
 *   `next friday`, `in 3 days|weeks|months`, `jan 5`, `5 jan 2027`, `2026-03-02`
 * - repeats: `daily`, `weekly`, `monthly`, `every day|week|month|weekday|weekend`,
 *   `every monday and thursday`, `every 3 weeks`, `every other day|week|month|tuesday`
 * - then, in either order: `from <date>` (also `starting`, `since`) and
 *   `until <date>` (also `till`, `through`)
 */

import { WEEKDAYS, shiftDate, weekdayOf, type Weekday } from "./dates.js";
import {
  isIsoDate,
  parseTaskTokens,
  renderTaskText,
  type IntervalUnit,
  type IsoDate,
  type RecurrenceRule,
} from "./recurrence.js";

/** The outcome of {@link resolveTaskInput}. */
export type TaskInputResult =
  | {
      ok: true;
      /** The Task text to write: title, then tokens in canonical order. */
      text: string;
      /** Whether a date or repeat was found in the words; `false` means `text` is the input as typed. */
      resolved: boolean;
    }
  | { ok: false; message: string };

const WEEKDAY_NAMES: Record<string, Weekday> = {
  mon: "mon", monday: "mon",
  tue: "tue", tues: "tue", tuesday: "tue",
  wed: "wed", weds: "wed", wednesday: "wed",
  thu: "thu", thur: "thu", thurs: "thu", thursday: "thu",
  fri: "fri", friday: "fri",
  sat: "sat", saturday: "sat",
  sun: "sun", sunday: "sun",
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const FROM_WORDS = new Set(["from", "starting", "since"]);
const UNTIL_WORDS = new Set(["until", "till", "through"]);

interface Phrase {
  date?: IsoDate;
  rule?: RecurrenceRule;
  until?: IsoDate;
}

type Parsed = Phrase | { error: string } | undefined;

function iso(year: number, month: number, day: number): IsoDate | undefined {
  const text = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isIsoDate(text) ? text : undefined;
}

/** `date` moved by whole months, clamped to the last day of a shorter month. */
function addMonths(date: IsoDate, months: number): IsoDate {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7)) - 1 + months;
  const day = Number(date.slice(8));
  const first = new Date(Date.UTC(year, month, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(day, last)) ?? date;
}

/** The first date on or after `from` that falls on `day`; strictly after when `after` is set. */
function nextWeekday(from: IsoDate, day: Weekday, after = false): IsoDate {
  let date = after ? shiftDate(from, 1) : from;
  while (weekdayOf(date) !== day) date = shiftDate(date, 1);
  return date;
}

function clean(word: string): string {
  return word.toLowerCase().replace(/[,;.]+$/, "");
}

/** A day-of-month word: `5`, `5th`, `22nd`. */
function dayNumber(word: string): number | undefined {
  const match = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(word);
  return match?.[1] ? Number(match[1]) : undefined;
}

/**
 * Reads one date starting at `words[at]`. Returns the date and how many words
 * it took, or `undefined` when the words there are not a date.
 */
function readDate(words: string[], at: number, today: IsoDate): { date: IsoDate; used: number } | undefined {
  const word = words[at];
  if (word === undefined) return undefined;
  const next = words[at + 1];
  const third = words[at + 2];
  if (word === "today") return { date: today, used: 1 };
  if (word === "tomorrow") return { date: shiftDate(today, 1), used: 1 };
  if (word === "day" && next === "after" && third === "tomorrow") return { date: shiftDate(today, 2), used: 3 };
  if (word === "next" && next === "week") return { date: shiftDate(today, 7), used: 2 };
  if ((word === "next" || word === "this") && next !== undefined && WEEKDAY_NAMES[next]) {
    return { date: nextWeekday(today, WEEKDAY_NAMES[next], word === "next"), used: 2 };
  }
  const named = WEEKDAY_NAMES[word];
  if (named) return { date: nextWeekday(today, named), used: 1 };
  if (word === "in" && next !== undefined && third !== undefined && /^\d{1,3}$/.test(next)) {
    const count = Number(next);
    if (/^days?$/.test(third)) return { date: shiftDate(today, count), used: 3 };
    if (/^weeks?$/.test(third)) return { date: shiftDate(today, count * 7), used: 3 };
    if (/^months?$/.test(third)) return { date: addMonths(today, count), used: 3 };
    return undefined;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(word)) return isIsoDate(word) ? { date: word, used: 1 } : undefined;

  // `jan 5`, `jan 5th 2027`, `5 jan`, `5th january 2027`
  const month = MONTH_NAMES[word];
  const first = dayNumber(word);
  let monthNumber: number | undefined;
  let day: number | undefined;
  let used = 0;
  if (month !== undefined && next !== undefined && dayNumber(next) !== undefined) {
    monthNumber = month;
    day = dayNumber(next);
    used = 2;
  } else if (first !== undefined && next !== undefined && MONTH_NAMES[next] !== undefined) {
    monthNumber = MONTH_NAMES[next];
    day = first;
    used = 2;
  }
  if (monthNumber === undefined || day === undefined) return undefined;
  const yearWord = words[at + used];
  if (yearWord !== undefined && /^\d{4}$/.test(yearWord)) {
    const date = iso(Number(yearWord), monthNumber, day);
    return date ? { date, used: used + 1 } : undefined;
  }
  // No year: this year's date if it has not passed, else next year's.
  const year = Number(today.slice(0, 4));
  const thisYear = iso(year, monthNumber, day);
  if (thisYear === undefined) return undefined;
  if (thisYear >= today) return { date: thisYear, used };
  const nextYear = iso(year + 1, monthNumber, day);
  return nextYear ? { date: nextYear, used } : undefined;
}

/** `[from <date>] [until <date>]` in either order, consuming every word from `at`. */
function readBounds(words: string[], at: number, today: IsoDate): { from?: IsoDate; until?: IsoDate } | undefined {
  const found: { from?: IsoDate; until?: IsoDate } = {};
  let i = at;
  while (i < words.length) {
    const lead = words[i] ?? "";
    const kind = FROM_WORDS.has(lead) ? "from" : UNTIL_WORDS.has(lead) ? "until" : undefined;
    if (kind === undefined || found[kind] !== undefined) return undefined;
    const read = readDate(words, i + 1, today);
    if (!read) return undefined;
    found[kind] = read.date;
    i += 1 + read.used;
  }
  return found;
}

/** The weekdays in `every monday, wednesday and fri`, or `undefined` when a word is not one. */
function readWeekdays(words: string[]): Weekday[] | undefined {
  const days = new Set<Weekday>();
  for (const word of words) {
    if (word === "and" || word === "&") continue;
    const day = WEEKDAY_NAMES[word];
    if (!day) return undefined;
    days.add(day);
  }
  return days.size === 0 ? undefined : WEEKDAYS.filter((day) => days.has(day));
}

function rule(kind: RecurrenceRule["kind"], extra: Partial<RecurrenceRule> = {}): RecurrenceRule {
  return { kind, weekdays: [], interval: 1, unit: "days", anchor: undefined, until: undefined, ...extra };
}

/** Reads a whole phrase, or `undefined` when `words` is not one. */
function parsePhrase(raw: string[], today: IsoDate): Parsed {
  const words = raw[0] === "on" ? raw.slice(1) : raw;
  if (words.length === 0) return undefined;

  // One day: the whole phrase is a date.
  const single = readDate(words, 0, today);
  if (single && single.used === words.length) return { date: single.date };

  // A repeat: its head, then optional bounds.
  let head: { rule: RecurrenceRule; used: number; anchorWeekday?: Weekday } | undefined;
  const first = words[0];
  const second = words[1];
  const third = words[2];
  if (first === "daily") head = { rule: rule("daily"), used: 1 };
  else if (first === "weekly") head = { rule: rule("weekly"), used: 1 };
  else if (first === "monthly") head = { rule: rule("monthly"), used: 1 };
  else if (first === "every" && second !== undefined) {
    if (second === "day") head = { rule: rule("daily"), used: 2 };
    else if (second === "week") head = { rule: rule("weekly"), used: 2 };
    else if (second === "month") head = { rule: rule("monthly"), used: 2 };
    else if (second === "weekday") head = { rule: rule("weekdays", { weekdays: ["mon", "tue", "wed", "thu", "fri"] }), used: 2 };
    else if (second === "weekend") head = { rule: rule("weekdays", { weekdays: ["sat", "sun"] }), used: 2 };
    else if (second === "other" && third !== undefined) {
      const day = WEEKDAY_NAMES[third];
      if (day) head = { rule: rule("interval", { interval: 2, unit: "weeks" }), used: 3, anchorWeekday: day };
      else if (/^days?$/.test(third)) head = { rule: rule("interval", { interval: 2, unit: "days" }), used: 3 };
      else if (/^weeks?$/.test(third)) head = { rule: rule("interval", { interval: 2, unit: "weeks" }), used: 3 };
      else if (/^months?$/.test(third)) head = { rule: rule("interval", { interval: 2, unit: "months" }), used: 3 };
    } else if (/^\d{1,3}$/.test(second) && third !== undefined) {
      const count = Number(second);
      const unit = /^days?$/.test(third) ? "days" : /^weeks?$/.test(third) ? "weeks" : /^months?$/.test(third) ? "months" : undefined;
      if (count >= 1 && unit) head = { rule: rule("interval", { interval: count, unit: unit as IntervalUnit }), used: 3 };
    } else {
      // `every mon, wed and fri`: take weekday words up to a bound's lead word.
      let end = 1;
      while (end < words.length && !FROM_WORDS.has(words[end] ?? "") && !UNTIL_WORDS.has(words[end] ?? "")) end += 1;
      const days = readWeekdays(words.slice(1, end));
      if (days) head = { rule: rule("weekdays", { weekdays: days }), used: end };
    }
  }
  if (!head) return undefined;

  const bounds = readBounds(words, head.used, today);
  if (!bounds) return undefined;
  const result: Phrase = { rule: head.rule };
  // `every other tuesday` counts from a Tuesday, so a bare one starts on the next.
  let date = bounds.from;
  if (head.anchorWeekday) date = nextWeekday(date ?? today, head.anchorWeekday);
  else if (date === undefined && (head.rule.kind === "weekly" || head.rule.kind === "monthly" || head.rule.kind === "interval")) {
    date = today;
  }
  if (date !== undefined) result.date = date;
  if (bounds.until !== undefined) {
    if (date !== undefined && bounds.until < date) return { error: "The end date is before the start date." };
    result.until = bounds.until;
  }
  return result;
}

const TRY_AGAIN =
  'Try "tomorrow", "every other tuesday" or "every 3 weeks from jan 5", or write the @ tokens yourself.';

/**
 * Whether the trailing words clearly meant a date or a repeat that did not
 * parse. Deliberately narrow: `every item` is a title and `from the shop` is a
 * title, but `every 0 days` and `until feb 30` are mistakes worth refusing.
 */
function meantAPhrase(words: string[]): boolean {
  const looksDate = (word: string | undefined): boolean =>
    word !== undefined &&
    (/^\d/.test(word) || MONTH_NAMES[word] !== undefined || WEEKDAY_NAMES[word] !== undefined || word === "tomorrow" || word === "today");
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] ?? "";
    const next = words[i + 1];
    if (/^\d{4}-\d{2}-\d{2}$/.test(word)) return true;
    if (word === "every" && next !== undefined && (/^\d/.test(next) || next === "other" || /^(days?|weeks?|months?|weekdays?|weekends?)$/.test(next) || WEEKDAY_NAMES[next] !== undefined)) {
      return true;
    }
    if ((FROM_WORDS.has(word) || UNTIL_WORDS.has(word)) && looksDate(next)) return true;
  }
  return false;
}

/**
 * Resolves the words in a new Task's text to tokens, against `today`.
 *
 * Tokens the user already typed (`@daily`, `@2026-03-02`) are kept; a word
 * phrase that would set the same part again is refused rather than guessed
 * at. A leading time (`09:30`) is kept as it is.
 */
export function resolveTaskInput(input: string, today: IsoDate): TaskInputResult {
  const text = input.trim();
  if (text === "") return { ok: true, text: "", resolved: false };
  const tokens = parseTaskTokens(text);
  const words = tokens.body === "" ? [] : tokens.body.split(/\s+/);
  const lowered = words.map(clean);

  for (let start = 0; start < lowered.length; start += 1) {
    const parsed = parsePhrase(lowered.slice(start), today);
    if (!parsed) continue;
    if ("error" in parsed) return { ok: false, message: parsed.error };
    const title = words.slice(0, start).join(" ");
    if (title === "") {
      return { ok: false, message: `Say what the Task is before "${words.slice(start).join(" ")}".` };
    }
    if ((parsed.rule && tokens.rule) || (parsed.date && tokens.date) || (parsed.until && tokens.until)) {
      return { ok: false, message: "That Task already has a date or repeat written as @ tokens. Use one or the other." };
    }
    const rule = parsed.rule ?? tokens.rule;
    const date = parsed.date ?? tokens.date;
    const until = parsed.until ?? tokens.until;
    return {
      ok: true,
      resolved: true,
      text: renderTaskText({ ...tokens, body: title, rule, date, until }),
    };
  }

  if (meantAPhrase(lowered)) {
    return { ok: false, message: `I could not read the date or repeat at the end of "${text}". ${TRY_AGAIN}` };
  }
  return { ok: true, text, resolved: false };
}
