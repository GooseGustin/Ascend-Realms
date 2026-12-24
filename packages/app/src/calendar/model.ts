import {
  applyRepeat,
  parseLocalDate,
  parseRuleTokens,
  renderTaskText,
  shiftDate,
  type CalendarBlock,
  type CalendarDay,
  type CalendarScope,
  type CalendarSession,
  type CalendarTask,
  type IsoDate,
  type RepeatWrite,
} from "@ascend/shared";

/**
 * The calendar widget's pure logic (#150): which dates a view shows, how
 * timed items stack in a day column, what a drag may do, and the text a new
 * Task is written as. The component only draws what these return, so none of
 * it needs a DOM to test. The Service expands everything dated into
 * `calendar.range`; nothing here reads Markdown.
 */

// ---------------------------------------------------------------- views

/** The three ways to look at a range. */
export type CalendarView = "day" | "week" | "month";

/** Every view, in the order the switcher shows them. */
export const CALENDAR_VIEWS: readonly CalendarView[] = ["day", "week", "month"];

/** The view a widget opens in when its Layout names none. */
export const DEFAULT_VIEW: CalendarView = "week";

/** A `view:` option as a view; anything else (a typo, a number) reads as the default. */
export function viewOf(value: unknown): CalendarView {
  return CALENDAR_VIEWS.find((view) => view === value) ?? DEFAULT_VIEW;
}

// ---------------------------------------------------------------- dates

/** `date` moved by `days` (negative goes back). */
export function addDays(date: IsoDate, days: number): IsoDate {
  return shiftDate(date, days);
}

/** The Monday of the week holding `date`; weeks start on Monday, as the Service's weekday rules do. */
export function weekStart(date: IsoDate): IsoDate {
  const jsDay = parseLocalDate(date).getDay();
  return addDays(date, -((jsDay + 6) % 7));
}

/** The first of the month holding `date`. */
export function monthStart(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

/**
 * `date` moved by whole months, its day clamped to the target month's length
 * so 31 January plus one month is the end of February, never March.
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const base = parseLocalDate(date);
  const target = new Date(base.getFullYear(), base.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(base.getDate(), last));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`;
}

/** Every date from `from` to `to`, both ends included; empty when `to` is before `from`. */
export function datesBetween(from: IsoDate, to: IsoDate): IsoDate[] {
  const dates: IsoDate[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/**
 * The dates a view draws around `anchor`: the day itself, its Monday-to-Sunday
 * week, or the whole weeks that cover its month (so the grid has no ragged
 * rows). A month grid is at most six weeks, 42 days, inside the Service's
 * 62-day limit on one `calendar.range`.
 */
export function visibleDates(view: CalendarView, anchor: IsoDate): IsoDate[] {
  if (view === "day") return [anchor];
  if (view === "week") {
    const first = weekStart(anchor);
    return datesBetween(first, addDays(first, 6));
  }
  const first = monthStart(anchor);
  const last = addDays(addMonths(first, 1), -1);
  return datesBetween(weekStart(first), addDays(weekStart(last), 6));
}

/** The `from` and `to` to ask `calendar.range` for: exactly what the view draws. */
export function rangeOf(view: CalendarView, anchor: IsoDate): { from: IsoDate; to: IsoDate } {
  const dates = visibleDates(view, anchor);
  return { from: dates[0] ?? anchor, to: dates[dates.length - 1] ?? anchor };
}

/** The anchor one step earlier (-1) or later (1): a day, a week or a month. */
export function stepAnchor(view: CalendarView, anchor: IsoDate, direction: -1 | 1): IsoDate {
  if (view === "day") return addDays(anchor, direction);
  if (view === "week") return addDays(anchor, 7 * direction);
  return addMonths(monthStart(anchor), direction);
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The heading of a view: `March 2026`, `2 to 8 March 2026`, or `Monday 2 March 2026`. */
export function rangeTitle(view: CalendarView, anchor: IsoDate): string {
  const month = (date: IsoDate) => MONTHS[parseLocalDate(date).getMonth()] ?? "";
  const day = (date: IsoDate) => String(parseLocalDate(date).getDate());
  if (view === "month") return `${month(anchor)} ${anchor.slice(0, 4)}`;
  if (view === "day") {
    return `${WEEKDAY_NAMES[parseLocalDate(anchor).getDay()] ?? ""} ${day(anchor)} ${month(anchor)} ${anchor.slice(0, 4)}`;
  }
  const dates = visibleDates("week", anchor);
  const first = dates[0] ?? anchor;
  const last = dates[6] ?? anchor;
  if (first.slice(0, 7) === last.slice(0, 7)) return `${day(first)} to ${day(last)} ${month(last)} ${last.slice(0, 4)}`;
  const tail = first.slice(0, 4) === last.slice(0, 4) ? "" : ` ${first.slice(0, 4)}`;
  return `${day(first)} ${month(first)}${tail} to ${day(last)} ${month(last)} ${last.slice(0, 4)}`;
}

/** A short column heading, `Mon 2`. */
export function dayLabel(date: IsoDate): string {
  const parsed = parseLocalDate(date);
  return `${(WEEKDAY_NAMES[parsed.getDay()] ?? "").slice(0, 3)} ${parsed.getDate()}`;
}

/** A date spelled out for a label or a button name, `Monday 2 March`. */
export function longDate(date: IsoDate): string {
  const parsed = parseLocalDate(date);
  return `${WEEKDAY_NAMES[parsed.getDay()] ?? ""} ${parsed.getDate()} ${MONTHS[parsed.getMonth()] ?? ""}`;
}

// ---------------------------------------------------------------- layers

/** Which kinds of thing the calendar draws; each can be switched off. */
export interface Layers {
  tasks: boolean;
  sessions: boolean;
  blocks: boolean;
}

/** Every layer on, the starting state. */
export const ALL_LAYERS: Layers = { tasks: true, sessions: true, blocks: true };

// ---------------------------------------------------------------- time

/** Minutes in a day. */
export const DAY_MINUTES = 1440;

/** How long a timed Task with no length is drawn, so its marker is still a block you can hit. */
export const DEFAULT_MARKER_MINUTES = 30;

/** `HH:MM` as minutes after midnight. */
export function toMinutes(time: string): number {
  const [hours = "0", minutes = "0"] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** Minutes after midnight as `HH:MM`. */
export function fromMinutes(total: number): string {
  const clamped = Math.max(0, Math.min(DAY_MINUTES - 1, Math.round(total)));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

/** The thing a timed entry stands for. */
export type TimedSource =
  | { kind: "task"; task: CalendarTask }
  | { kind: "session"; session: CalendarSession }
  | { kind: "block"; block: CalendarBlock };

/** One thing with a start and an end, before and after it is given a column. */
export interface TimedEntry {
  /** Stable within a day, for React keys. */
  key: string;
  /** Minutes after midnight. */
  start: number;
  /** Minutes after midnight, never past 1440: a run that crosses midnight is cut there. */
  end: number;
  source: TimedSource;
}

/** A {@link TimedEntry} with the column it sits in, out of how many its overlap group needs. */
export interface PlacedEntry extends TimedEntry {
  lane: number;
  lanes: number;
}

/**
 * Gives each entry a column so overlapping ones sit side by side. Entries
 * that overlap, directly or through a chain, form a group; every member of a
 * group is drawn `lanes` wide, where `lanes` is the most columns the group
 * needed at once, so a lone entry still takes the full width. Input order
 * does not matter; the result is by start, then end.
 */
export function placeEntries(entries: readonly TimedEntry[]): PlacedEntry[] {
  const sorted = [...entries].sort((a, b) => a.start - b.start || a.end - b.end || a.key.localeCompare(b.key));
  const placed: PlacedEntry[] = [];
  let group: PlacedEntry[] = [];
  let groupEnd = -1;
  let laneEnds: number[] = [];

  const closeGroup = () => {
    for (const entry of group) entry.lanes = laneEnds.length;
    placed.push(...group);
    group = [];
    laneEnds = [];
  };

  for (const entry of sorted) {
    // A new group starts when nothing so far reaches this entry's start.
    if (group.length > 0 && entry.start >= groupEnd) closeGroup();
    let lane = laneEnds.findIndex((end) => end <= entry.start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = entry.end;
    groupEnd = Math.max(groupEnd, entry.end);
    group.push({ ...entry, lane, lanes: 1 });
  }
  closeGroup();
  return placed;
}

/** What one date holds once the layers are applied. */
export interface DayContent {
  /** Tasks with no time of day, for the all-day strip. */
  allDay: CalendarTask[];
  /** Everything with a start and an end, placed in columns. */
  timed: PlacedEntry[];
}

function taskEntry(task: CalendarTask, index: number): TimedEntry | undefined {
  if (task.time === null) return undefined;
  const start = toMinutes(task.time);
  const length = task.durationMinutes ?? DEFAULT_MARKER_MINUTES;
  return { key: `task-${index}`, start, end: Math.min(DAY_MINUTES, start + Math.max(1, length)), source: { kind: "task", task } };
}

/**
 * Splits one `CalendarDay` into the all-day strip and the placed timed items,
 * leaving out any layer that is off. A block that runs past midnight is drawn
 * to the end of the day it starts on; a Session that ends before it starts is
 * cut the same way. Every view reads a day through this, so they cannot
 * disagree about what a day holds.
 */
export function dayContent(day: CalendarDay | undefined, layers: Layers): DayContent {
  const allDay: CalendarTask[] = [];
  const entries: TimedEntry[] = [];
  if (day && layers.tasks) {
    day.tasks.forEach((task, index) => {
      const entry = taskEntry(task, index);
      if (entry) entries.push(entry);
      else allDay.push(task);
    });
  }
  if (day && layers.sessions) {
    day.sessions.forEach((session, index) => {
      const start = toMinutes(session.start);
      const end = toMinutes(session.end);
      entries.push({
        key: `session-${index}`,
        start,
        end: end > start ? end : DAY_MINUTES,
        source: { kind: "session", session },
      });
    });
  }
  if (day && layers.blocks) {
    day.blocks.forEach((block, index) => {
      const start = toMinutes(block.start);
      const end = toMinutes(block.end);
      entries.push({
        key: `block-${index}`,
        start,
        end: block.overnight || end <= start ? DAY_MINUTES : end,
        source: { kind: "block", block },
      });
    });
  }
  return { allDay, timed: placeEntries(entries) };
}

/** How many things a date holds with these layers; the month grid's count and the empty check. */
export function itemCount(day: CalendarDay | undefined, layers: Layers): number {
  if (!day) return 0;
  return (layers.tasks ? day.tasks.length : 0) + (layers.sessions ? day.sessions.length : 0) + (layers.blocks ? day.blocks.length : 0);
}

/** The clock time under a click `fraction` (0 to 1) of the way down a day column, snapped to `step` minutes. */
export function timeAtFraction(fraction: number, step = 30): string {
  const raw = Math.max(0, Math.min(1, fraction)) * DAY_MINUTES;
  return fromMinutes(Math.min(DAY_MINUTES - step, Math.floor(raw / step) * step));
}

// ---------------------------------------------------------------- actions

/**
 * Whether a Task can be dragged to another day. Only a one-off Task has a
 * planned day to move: a repeat occurrence stands for a rule, and a Daily
 * line is where the day actually happened (ADR-0037). A Task with no
 * location to rewrite is refused too.
 */
export function canDrag(task: CalendarTask): boolean {
  return task.kind === "planned" && !task.needsStart;
}

/** The request a drop makes, or `undefined` when nothing should be written: not draggable, or the same day. */
export function dropRequest(
  task: CalendarTask,
  from: IsoDate,
  to: IsoDate,
): { path: string; line: number; blockId?: string; date: IsoDate } | undefined {
  if (!canDrag(task) || from === to) return undefined;
  return {
    path: task.path,
    line: task.line,
    ...(task.blockId === null ? {} : { blockId: task.blockId }),
    date: to,
  };
}

/** The input a new Task is written from. */
export interface TaskDraft {
  /** What the user typed; the `@` tokens are added here, so any the user typed is kept as text. */
  title: string;
  date: IsoDate;
  /** `HH:MM`, or empty for an all-day Task. */
  time: string;
  /** Minutes, or `null` for no length. Only meaningful with a time. */
  durationMinutes: number | null;
  /** What the recurrence picker chose; its rule, start and end are added as tokens. */
  repeat?: RepeatWrite | undefined;
}

/**
 * The line text for a new Task: `09:30+45m Standup @2026-03-02`. The time
 * and the planned day go through the shared renderer, so the line reads
 * back as the same Task the calendar drew. A picker choice adds its rule and
 * end the same way, so a new repeat is the line the Service would write for
 * an edit. Returns `undefined` for a blank title.
 */
export function taskText(draft: TaskDraft): string | undefined {
  const body = draft.title.trim();
  if (body === "") return undefined;
  const time = /^\d{2}:\d{2}$/.test(draft.time)
    ? { time: draft.time, durationMinutes: draft.durationMinutes ?? undefined, style: "colon" as const, length: 0 }
    : undefined;
  const text = renderTaskText({ time, rule: undefined, date: draft.date, until: undefined, body, tailStart: 0 });
  const repeat = draft.repeat;
  if (!repeat) return text;
  const rule = repeat.rule === null ? undefined : parseRuleTokens(repeat.rule);
  return applyRepeat(text, { ...(rule ? { rule } : {}), date: repeat.date ?? draft.date, until: repeat.until });
}

/** The input a new Schedule block is written from. */
export interface BlockDraft {
  title: string;
  date: IsoDate;
  /** `HH:MM`. */
  start: string;
  /** `HH:MM`; earlier than the start means the block runs overnight. */
  end: string;
}

/** Why a block draft cannot be saved, or `undefined` when it can. */
export function blockProblem(draft: BlockDraft): string | undefined {
  if (draft.title.trim() === "") return "Give the block a title";
  if (!/^\d{2}:\d{2}$/.test(draft.start) || !/^\d{2}:\d{2}$/.test(draft.end)) return "Give the block a start and an end";
  if (draft.start === draft.end) return "A block's end must differ from its start";
  return undefined;
}

/** The `schedule.block.add` payload for a draft, one-off on its date, in `realm` when given. */
export function blockPayload(draft: BlockDraft, realm: string | null, repeat?: RepeatWrite): Record<string, string> {
  return {
    start: draft.start,
    end: draft.end,
    title: draft.title.trim(),
    date: draft.date,
    ...(realm ? { realm } : {}),
    // The picker's rule crosses as the tokens a user would type; the Service parses them.
    ...(repeat?.rule ? { repeat: repeat.rule } : {}),
    ...(repeat?.rule && repeat.until ? { until: repeat.until } : {}),
  };
}

/** The minutes from `start` to `end` for a one-off block, counting an overnight end as the next day; for a default form value. */
export function endAfter(start: string, minutes = 60): string {
  return fromMinutes((toMinutes(start) + minutes) % DAY_MINUTES);
}

/** What a chip says about a repeating Task that has no start date. */
export function needsStartMessage(task: CalendarTask): string {
  return `"${task.text}" repeats but has no start date, so it is not on the calendar. Add an @YYYY-MM-DD to its line.`;
}

/** Whether a scope is the Realm-wide one; a stored or configured value that is neither reads as `realm`. */
export function scopeOf(value: unknown): CalendarScope {
  return value === "all" ? "all" : "realm";
}
