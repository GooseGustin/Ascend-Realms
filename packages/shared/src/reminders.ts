/**
 * Reminder grammar (CONTEXT.md "Reminder", IMPLEMENTATION.md "Task grammar").
 *
 * A Reminder is a 24-hour local time at the very start of a Task's text,
 * written `14:30` or `@1430`. It lives here, in the shared package, because
 * two processes must agree on it exactly: the Service's indexer decides what
 * fires, and the app's editor decides what to highlight. A highlight that
 * disagreed with the scheduler would be a promise the Service does not keep.
 *
 * A bare four-digit number such as `2024` or `1200` is never a time. The colon
 * or the `@` is what says "this is a clock reading" rather than a year, a
 * quantity or a ticket number, so ordinary text is not misread as an alarm.
 */

/**
 * `HH:MM` or `@HHMM` at the start, followed by whitespace or the end of the
 * text. Hours run 00–23 and minutes 00–59; anything else (`24:00`, `9:30`,
 * `14:30pm`) is ordinary text, as DESIGN.md §5 says an unparseable time is.
 */
const REMINDER = /^(?:([01]\d|2[0-3]):([0-5]\d)|@([01]\d|2[0-3])([0-5]\d))(?=\s|$)/;

/** A recognised leading time: its normalised `HH:MM` and how many characters it spans. */
export interface ReminderTime {
  /** Always `HH:MM`, whichever way it was written. */
  time: string;
  /** The length of the token as written, so a caller can highlight or strip it. */
  length: number;
}

/**
 * The Reminder time at the start of a Task's text, or `undefined` when the
 * text does not start with one. `text` is what follows the checkbox.
 */
export function parseReminderTime(text: string): ReminderTime | undefined {
  const match = REMINDER.exec(text);
  if (!match) return undefined;
  const hours = match[1] ?? match[3];
  const minutes = match[2] ?? match[4];
  if (hours === undefined || minutes === undefined) return undefined;
  return { time: `${hours}:${minutes}`, length: match[0].length };
}

/** A Task's text with its leading Reminder time, and the space after it, removed. */
export function stripReminderTime(text: string): string {
  const reminder = parseReminderTime(text);
  return reminder ? text.slice(reminder.length).trimStart() : text;
}

/** The vault-relative path of one day's Daily Note, the only note whose times fire. */
export function dailyNotePath(date: string): string {
  return `Core/Daily/${date}.md`;
}

/** A Reminder the Service has scheduled: one open, timed Task line in today's Daily Note. */
export interface Reminder {
  /** The Daily Note, vault-relative. */
  path: string;
  /** 1-based, as every line in the protocol is. */
  line: number;
  /** `HH:MM`, local time. */
  time: string;
  /** The Task's text without its leading time. */
  text: string;
  blockId: string | undefined;
  /** The local date, `YYYY-MM-DD`, the Reminder belongs to. */
  date: string;
  /** When it is due, in epoch milliseconds. */
  dueAt: number;
}

/** The payload of a `reminder.fired` event. */
export interface ReminderFired extends Reminder {
  /** When the Service fired it, in epoch milliseconds. */
  firedAt: number;
  /**
   * True when it fired late because the Service was not running (or the
   * machine was asleep) at its time. The notice then says "missed at HH:MM".
   */
  missed: boolean;
}
