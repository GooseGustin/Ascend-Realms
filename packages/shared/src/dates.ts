// Pure date helpers using LOCAL time (not UTC).
// All functions take an injectable `now: Date` for testability.

// JavaScript getDay(): 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
const JS_WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export type Weekday = (typeof WEEKDAYS)[number];

/**
 * Returns the local date as YYYY-MM-DD string.
 * Uses local getters (getFullYear, getMonth, getDate) so 00:30 local
 * yields today's date, not yesterday's UTC date.
 */
export function localDateString(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Parses a YYYY-MM-DD string and validates it.
 * Returns a Date at local midnight of that day.
 */
export function parseLocalDate(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`Invalid date format: ${s}`);
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const date = new Date(y, mo, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo || date.getDate() !== d) {
    throw new Error(`Invalid date: ${s}`);
  }
  return date;
}

/**
 * Shifts a YYYY-MM-DD date by `days` (positive or negative).
 * Handles month/year/DST edges by constructing a local Date.
 */
export function shiftDate(s: string, days: number): string {
  const base = parseLocalDate(s);
  const y = base.getFullYear();
  const mo = base.getMonth();
  const d = base.getDate() + days;
  const shifted = new Date(y, mo, d);
  return localDateString(shifted);
}

/**
 * Returns the weekday token ("mon".."sun") for a date string or Date.
 */
export function weekdayOf(input: string | Date): Weekday {
  const d = typeof input === "string" ? parseLocalDate(input) : input;
  // getDay(): 0=Sun, 1=Mon, ..., 6=Sat. Map to our WEEKDAYS (0=Mon, ..., 6=Sun).
  const jsDay = d.getDay();
  const ourIndex = (jsDay + 6) % 7; // Sun(0)->6, Mon(1)->0, Tue(2)->1, ..., Sat(6)->5
  return WEEKDAYS[ourIndex]!;
}

/**
 * Returns the next date (as YYYY-MM-DD) whose weekday is in `days`.
 * If `days` is empty, returns `from` itself (every day).
 * If `from` is already a due day, returns `from`.
 */
export function nextDue(days: Weekday[], from: string): string {
  if (days.length === 0) return from;
  const fromDate = parseLocalDate(from);
  const fromDay = fromDate.getDay(); // JS day: 0=Sun..6=Sat
  // Convert our WEEKDAYS tokens to JS day numbers
  const targetDays = days.map((d) => {
    const ourIndex = WEEKDAYS.indexOf(d);
    return (ourIndex + 1) % 7; // Mon(0)->1, Tue(1)->2, ..., Sun(6)->0
  });
  for (let offset = 0; offset < 7; offset++) {
    const checkDay = (fromDay + offset) % 7;
    if (targetDays.includes(checkDay)) {
      return shiftDate(from, offset);
    }
  }
  // Should never reach here if days are valid
  return from;
}