import type { Database } from "bun:sqlite";
import {
  dailyNotePath,
  localDateString,
  parseLocalDate,
  type Reminder,
  type ReminderFired,
  stripReminderTime,
} from "@ascend/shared";

/**
 * Reminders (CONTEXT.md "Reminder", issue #20).
 *
 * The note is truth and the index makes it queryable: the indexer records the
 * leading time of every Task line in `tasks.reminder_time`, and this module
 * only ever reads that column. Nothing here parses Markdown.
 *
 * The Service owns the clock. Browsers throttle timers in background tabs, so
 * the app only displays what the Service fires; the schedule is a single timer
 * held here, set for the next due Reminder and recomputed from the index after
 * every rescan and every write. Recomputing from scratch, rather than keeping
 * a list of armed timers in step with edits, is what makes cancellation free:
 * a Task completed or deleted is simply not in the next answer, so its time
 * never comes up.
 *
 * Each Reminder fires once. The scheduler persists one watermark — the last
 * moment it looked — and fires every open Reminder whose time falls after the
 * watermark and at or before now. A time that passed while the Service was down
 * therefore fires on the next start, late and marked missed; a time already
 * past when the line was written fell before the watermark and stays quiet,
 * because nobody was promised it. Only today's Daily Note is ever read, so a
 * miss from yesterday never fires today.
 */

/** The `meta` key holding the watermark, in epoch milliseconds. */
const WATERMARK_KEY = "reminders_watermark";

/**
 * How late a Reminder may fire and still count as on time. The timer fires at
 * the due moment, so anything later than this was caught by a start-up or a
 * poll after the Service was down or the machine was asleep.
 */
export const MISSED_AFTER_MS = 60_000;

/**
 * The longest a single timer is set for. `setTimeout` overflows past 2^31-1 ms,
 * and a shorter cap also bounds how far a wall-clock jump (a sleep, a manual
 * clock change) can leave the schedule behind before it looks again.
 */
const MAX_TIMER_MS = 60 * 60 * 1000;

/** Epoch milliseconds for `HH:MM` on a local `YYYY-MM-DD`. */
export function dueAt(date: string, time: string): number {
  const day = parseLocalDate(date);
  const [hours, minutes] = time.split(":").map(Number);
  day.setHours(hours ?? 0, minutes ?? 0, 0, 0);
  return day.getTime();
}

interface ReminderRow {
  note_path: string;
  line_no: number;
  text: string;
  reminder_time: string;
  block_id: string | null;
}

/**
 * Today's Reminders: every open, timed Task line in today's Daily Note, past
 * and future, in line order. "Today" is the local date at `now`.
 */
export function listReminders(database: Database, now: number): Reminder[] {
  const date = localDateString(new Date(now));
  const rows = database
    .query(
      `SELECT note_path, line_no, text, reminder_time, block_id FROM tasks
        WHERE note_path = ? AND state = 'open' AND reminder_time IS NOT NULL
        ORDER BY line_no`,
    )
    .all(dailyNotePath(date)) as ReminderRow[];
  return rows.map((row) => ({
    path: row.note_path,
    line: row.line_no,
    time: row.reminder_time,
    text: stripReminderTime(row.text),
    blockId: row.block_id ?? undefined,
    date,
    dueAt: dueAt(date, row.reminder_time),
  }));
}

function readWatermark(database: Database): number | undefined {
  const row = database.query("SELECT value FROM meta WHERE key = ?").get(WATERMARK_KEY) as {
    value?: string;
  } | null;
  const value = Number(row?.value);
  return row?.value !== undefined && Number.isFinite(value) ? value : undefined;
}

function writeWatermark(database: Database, value: number): void {
  database.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", [WATERMARK_KEY, String(value)]);
}

/** The clock and timer the scheduler runs on; injected so tests can drive time. */
export interface ReminderClock {
  now: () => number;
  setTimer: (callback: () => void, delayMs: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/** Everything the scheduler needs, passed in explicitly by `server.ts`. */
export interface ReminderContext {
  database: Database;
  clock: ReminderClock;
  /** Hands a fired Reminder to the event log, which pushes it to every socket. */
  publish: (reminder: ReminderFired) => void;
  /**
   * Run before a timer fires, to catch edits made outside Ascend since the last
   * poll. There are no filesystem change notifications, and a Task ticked in
   * Obsidian a few seconds ago must not ring.
   */
  refresh?: (() => Promise<unknown>) | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

/** A running schedule: its context and the one timer it holds. */
export interface ReminderSchedule {
  context: ReminderContext;
  timer: unknown;
  /** When the held timer is due, for status and tests. */
  nextAt: number | undefined;
  stopped: boolean;
}

/** What one recompute did. */
export interface RecomputeResult {
  fired: ReminderFired[];
  /** The next Reminder still to come today, if any. */
  next: Reminder | undefined;
}

/** Creates a schedule. Nothing is armed until the first `recomputeReminders`. */
export function createReminderSchedule(context: ReminderContext): ReminderSchedule {
  return { context, timer: undefined, nextAt: undefined, stopped: false };
}

function disarm(schedule: ReminderSchedule): void {
  if (schedule.timer !== undefined) schedule.context.clock.clearTimer(schedule.timer);
  schedule.timer = undefined;
  schedule.nextAt = undefined;
}

/**
 * Fires every Reminder now due and arms the timer for the next one.
 *
 * Call it at start-up and after anything that may have changed the index: the
 * rescan poll, a focus rescan, a note saved, a Task completed or removed. It is
 * cheap — one indexed query — and idempotent, because the watermark moves to
 * now each time, so calling it twice fires nothing twice.
 */
export function recomputeReminders(schedule: ReminderSchedule): RecomputeResult {
  const { database, clock, publish } = schedule.context;
  disarm(schedule);
  if (schedule.stopped) return { fired: [], next: undefined };

  const now = clock.now();
  const reminders = listReminders(database, now);
  // The first run on a vault has no watermark. Starting it at now means
  // installing Ascend does not fire the whole morning's Reminders at once.
  const watermark = readWatermark(database) ?? now;

  const fired: ReminderFired[] = [];
  for (const reminder of reminders) {
    if (reminder.dueAt <= watermark || reminder.dueAt > now) continue;
    const event: ReminderFired = {
      ...reminder,
      firedAt: now,
      missed: now - reminder.dueAt > MISSED_AFTER_MS,
    };
    fired.push(event);
    publish(event);
  }
  writeWatermark(database, Math.max(now, watermark));

  const next = reminders.find((reminder) => reminder.dueAt > now);
  if (next) {
    schedule.nextAt = next.dueAt;
    const delay = Math.min(Math.max(next.dueAt - now, 0), MAX_TIMER_MS);
    schedule.timer = clock.setTimer(() => void fire(schedule), delay);
  }
  return { fired, next };
}

/** The timer's callback: rescan for outside edits, then recompute. */
async function fire(schedule: ReminderSchedule): Promise<void> {
  schedule.timer = undefined;
  try {
    await schedule.context.refresh?.();
  } catch (error) {
    // A failed scan must not swallow the Reminder: the index as it stands is
    // still the best answer there is, so the recompute goes ahead.
    schedule.context.onError?.(error);
  }
  try {
    recomputeReminders(schedule);
  } catch (error) {
    schedule.context.onError?.(error);
  }
}

/** Disarms the schedule for good, on Service shutdown. */
export function stopReminders(schedule: ReminderSchedule): void {
  schedule.stopped = true;
  disarm(schedule);
}
