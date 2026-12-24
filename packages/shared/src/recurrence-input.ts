/**
 * What the recurrence picker writes, and how an edit is made to a Task's text
 * (issue #151, spec #145).
 *
 * The picker holds a {@link RepeatChoice}; {@link repeatWrite} turns it into
 * the three values the Service takes (`rule` as tokens, `date`, `until`), and
 * {@link applyRepeat} is the one place a Task line's recurrence is changed:
 * parse, change one token, render. The Service calls it, so a client never
 * assembles a Task line of its own and a line's other tokens, time and block
 * id are never reordered or lost.
 */

import { WEEKDAYS, type Weekday } from "./dates.js";
import {
  isIsoDate,
  parseTaskTokens,
  renderRecurrence,
  renderTaskText,
  type IntervalUnit,
  type IsoDate,
  type RecurrenceKind,
  type RecurrenceRule,
  type TaskSchedule,
} from "./recurrence.js";

/** What the picker has chosen. `none` is a one-off Task, optionally with a planned day. */
export interface RepeatChoice {
  kind: "none" | RecurrenceKind;
  /** Used when `kind` is `weekdays`. */
  weekdays: Weekday[];
  /** Used when `kind` is `interval`. */
  interval: number;
  unit: IntervalUnit;
  /** The planned day, or the start (anchor) of a repeat; `""` for none. */
  date: IsoDate | "";
  /** The last day a repeat occurs, inclusive; `""` for no end. */
  until: IsoDate | "";
}

/**
 * The three values `task.repeat.set` takes. `rule` is the tokens a user would
 * type (`@mon @wed`), or `null` for no repeat; `date` and `until` are ISO or
 * `null` to clear.
 */
export interface RepeatWrite {
  rule: string | null;
  date: IsoDate | null;
  until: IsoDate | null;
}

/** A choice with nothing selected. */
export function emptyChoice(date: IsoDate | "" = ""): RepeatChoice {
  return { kind: "none", weekdays: [], interval: 2, unit: "weeks", date, until: "" };
}

/** The picker's starting state for a Task whose index row says `schedule`. */
export function choiceOf(schedule: TaskSchedule | undefined): RepeatChoice {
  const rule = schedule?.rule;
  if (!rule) return emptyChoice(schedule?.plannedDate ?? "");
  return {
    kind: rule.kind,
    weekdays: [...rule.weekdays],
    interval: rule.interval,
    unit: rule.unit,
    date: rule.anchor ?? "",
    until: rule.until ?? "",
  };
}

/** The rule a choice stands for, or `undefined` for `none`. Not validated; see {@link repeatWrite}. */
export function ruleOfChoice(choice: RepeatChoice): RecurrenceRule | undefined {
  if (choice.kind === "none") return undefined;
  return {
    kind: choice.kind,
    weekdays: WEEKDAYS.filter((day) => choice.weekdays.includes(day)),
    interval: choice.kind === "interval" ? choice.interval : 1,
    unit: choice.kind === "interval" ? choice.unit : "days",
    anchor: choice.date === "" ? undefined : choice.date,
    until: choice.until === "" ? undefined : choice.until,
  };
}

/** Whether a rule needs its own start date to mean anything: everything but `daily` and `weekdays`. */
export function choiceNeedsDate(kind: RepeatChoice["kind"]): boolean {
  return kind === "weekly" || kind === "monthly" || kind === "interval";
}

/**
 * Validates a choice and turns it into a {@link RepeatWrite}, or says in a
 * plain sentence what is missing. A one-off choice clears `rule` and
 * `until` and sets the planned day.
 */
export function repeatWrite(choice: RepeatChoice): { ok: true; write: RepeatWrite } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  if (choice.date !== "" && !isIsoDate(choice.date)) return bad("The day is not a real date");
  if (choice.until !== "" && !isIsoDate(choice.until)) return bad("The end date is not a real date");
  if (choice.kind === "none") {
    return { ok: true, write: { rule: null, date: choice.date === "" ? null : choice.date, until: null } };
  }
  if (choice.kind === "weekdays" && choice.weekdays.length === 0) return bad("Pick at least one weekday");
  if (choice.kind === "interval" && (!Number.isInteger(choice.interval) || choice.interval < 1 || choice.interval > 999)) {
    return bad("Every N needs a whole number from 1 to 999");
  }
  if (choiceNeedsDate(choice.kind) && choice.date === "") return bad("This repeat counts from a start date, so pick one");
  if (choice.date !== "" && choice.until !== "" && choice.until < choice.date) {
    return bad("The end date is before the start date");
  }
  const rule = ruleOfChoice(choice);
  if (!rule) return bad("Pick how it repeats");
  return {
    ok: true,
    write: {
      rule: renderRecurrence(rule),
      date: choice.date === "" ? null : choice.date,
      until: choice.until === "" ? null : choice.until,
    },
  };
}

/**
 * Parses a string of only recurrence tokens (`@mon @wed`, `@every2weeks`)
 * into a rule. `undefined` when it holds anything else: a date, an `@until`,
 * words, or nothing.
 */
export function parseRuleTokens(value: string): RecurrenceRule | undefined {
  const tokens = parseTaskTokens(value);
  if (!tokens.rule || tokens.body !== "" || tokens.date !== undefined || tokens.until !== undefined || tokens.time) {
    return undefined;
  }
  return tokens.rule;
}

/** A change to a Task's recurrence tokens: `undefined` leaves a part as it is, `null` removes it. */
export interface RepeatPatch {
  rule?: RecurrenceRule | null;
  date?: IsoDate | null;
  until?: IsoDate | null;
}

/**
 * A Task's text with its recurrence tokens changed and nothing else: the time,
 * body and every untouched token keep their place, and the tokens come out in
 * the canonical order.
 */
export function applyRepeat(text: string, patch: RepeatPatch): string {
  const tokens = parseTaskTokens(text);
  const rule = patch.rule === undefined ? tokens.rule : (patch.rule ?? undefined);
  const date = patch.date === undefined ? tokens.date : (patch.date ?? undefined);
  const until = patch.until === undefined ? tokens.until : (patch.until ?? undefined);
  return renderTaskText({ ...tokens, rule, date, until });
}

/**
 * "Remove repeat": the recurrence and its end go, the text and the `@date`
 * stay, so the Task is a one-off. The date is not a recurrence token: for a
 * one-off it is a planned day, and the user can clear it from the picker.
 */
export function removeRepeat(text: string): string {
  return applyRepeat(text, { rule: null, until: null });
}

/** Whether a rule has ended: its `@until` is before `today`. A rule ending today still occurs today. */
export function isEnded(rule: Pick<RecurrenceRule, "until"> | undefined, today: IsoDate): boolean {
  return rule?.until !== undefined && rule.until < today;
}

/** Whether a Task's schedule is a repeat that has ended. */
export function hasEnded(schedule: TaskSchedule | undefined, today: IsoDate): boolean {
  return isEnded(schedule?.rule, today);
}

/**
 * The warning for ending a repeat on `until`: a date before today takes the
 * later Schedule blocks off the calendar view, since the calendar draws no
 * occurrence past `@until`. `undefined` when nothing disappears from view.
 */
export function endingWarning(until: IsoDate, today: IsoDate): string | undefined {
  if (until >= today) return undefined;
  return `${until} is in the past. Occurrences after it, including ones already on the calendar, will leave the calendar view. Only this line changes.`;
}

/**
 * The choice after the user picks a different kind of repeat. A kind that
 * counts from a start date gets `today` when there is no date yet (so it can
 * be saved at once), and a weekday rule starts with the weekday of its date,
 * so "On these days" never opens with nothing selected.
 */
export function chooseKind(choice: RepeatChoice, kind: RepeatChoice["kind"], today: IsoDate): RepeatChoice {
  const next: RepeatChoice = { ...choice, kind };
  if (kind === "none") return { ...next, until: "" };
  if (choiceNeedsDate(kind) && next.date === "") next.date = today;
  if (kind === "weekdays" && next.weekdays.length === 0) {
    const from = next.date === "" ? today : next.date;
    const day = WEEKDAYS[(new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7];
    if (day) next.weekdays = [day];
  }
  return next;
}

/** What "Remove repeat" says before it does anything. */
export const REMOVE_REPEAT_WARNING =
  "This keeps the Task as a one-off and deletes only its repeat. Past Schedule blocks that came from the repeat will leave the calendar.";
