/**
 * What `calendar.range` answers (spec #145, issue #148). The Service expands
 * Tasks, Sessions and Schedule blocks into one list per date, so the calendar
 * widget never parses Markdown. The shapes live here, apart from the logic, so
 * the widget and the Schedule.md slice share one definition.
 */

import type { IsoDate } from "./recurrence.js";

/** Which Tasks, Sessions and blocks a calendar query covers. */
export type CalendarScope = "realm" | "all";

/** The widest range `calendar.range` answers, in days, both ends included. */
export const CALENDAR_MAX_DAYS = 62;

/** How a Task came to be on its date. */
export type CalendarTaskKind =
  /** A one-off Task planned with `@YYYY-MM-DD`. */
  | "planned"
  /** One occurrence of a repeating Task. */
  | "repeat"
  /** A line that sits in that date's Daily Note. */
  | "daily";

/** A Task on a date. */
export interface CalendarTask {
  kind: CalendarTaskKind;
  /** The text with the time and the `@` tokens removed. */
  text: string;
  /** Vault-relative path of the line shown: the source note, or the Daily Note for `daily`. */
  path: string;
  /** 1-based line of that note. */
  line: number;
  blockId: string | null;
  /** The Realm folder the Task belongs to; `Core` for a Core Task, `null` for a Daily line with no source. */
  realm: string | null;
  /** Start `HH:MM`, or `null` for an all-day Task. */
  time: string | null;
  durationMinutes: number | null;
  /** For `repeat`, whether a ticked Daily copy with the same block id exists on this date. */
  done: boolean;
  /** True when the repeat rule cannot produce dates without a start date. Such a Task is never in a day; see {@link CalendarRange.needsStart}. */
  needsStart: boolean;
  /** The rule's `@until` date, or `null`. */
  until: IsoDate | null;
  /** True when this date is the rule's last: nothing follows it. */
  ended: boolean;
}

/** A Session that started on a date, read from `Core/Sessions/<date>.md`. */
export interface CalendarSession {
  /** Realm named in the Session's heading; `Core` for a run with no Realm. */
  realm: string;
  preset: string | null;
  /** Start and end `HH:MM`. */
  start: string;
  end: string;
  focusMinutes: number;
  /** How the run ended. A Session file written before the reason was recorded reads as `completed`. */
  reason: "completed" | "ended-early" | "recovered";
  /** The Session note. */
  path: string;
}

/** A line of `Core/Schedule.md` on a date. An overnight block is on the date it starts. */
export interface CalendarBlock {
  date: IsoDate;
  /** `HH:MM`. */
  start: string;
  end: string;
  /** True when the end is earlier than the start: the block runs into the next day. */
  overnight: boolean;
  durationMinutes: number;
  title: string;
  /** Realm folder the block belongs to, or `null` for none. */
  realm: string | null;
  /** 1-based line in `Schedule.md`. */
  sourceLine: number;
  /** True when the line is shown but has a problem the user should see, such as an overlap. */
  warning: boolean;
}

/** Everything on one date. */
export interface CalendarDay {
  tasks: CalendarTask[];
  sessions: CalendarSession[];
  blocks: CalendarBlock[];
}

/** The answer to `calendar.range`. */
export interface CalendarRange {
  from: IsoDate;
  to: IsoDate;
  scope: CalendarScope;
  /** The Realm the scope resolved to; `null` for scope `all`, or when the app has none in front (then nothing is filtered). */
  realm: string | null;
  /** One entry for every date in `[from, to]`, empty days included. */
  days: Record<IsoDate, CalendarDay>;
  /** Repeating Tasks in scope whose rule needs a start date, so the widget can say so. */
  needsStart: CalendarTask[];
}
