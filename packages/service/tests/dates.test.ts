import { test, expect } from "bun:test";
import {
  localDateString,
  parseLocalDate,
  shiftDate,
  weekdayOf,
  nextDue,
  WEEKDAYS,
  type Weekday,
} from "@ascend/shared";

test("localDateString uses local time, not UTC", () => {
  // 00:30 local on 2026-11-04 (Lagos, UTC+1) = 2026-11-03T23:30:00Z
  // toISOString().slice(0,10) would give "2026-11-03" (WRONG)
  // localDateString should give "2026-11-04" (CORRECT)
  const lagosMidnight = new Date(2026, 10, 4, 0, 30); // Nov 4, 00:30 local
  expect(localDateString(lagosMidnight)).toBe("2026-11-04");
});

test("localDateString at various times", () => {
  expect(localDateString(new Date(2026, 10, 4, 0, 0))).toBe("2026-11-04");
  expect(localDateString(new Date(2026, 10, 4, 12, 0))).toBe("2026-11-04");
  expect(localDateString(new Date(2026, 10, 4, 23, 59))).toBe("2026-11-04");
});

test("parseLocalDate validates YYYY-MM-DD", () => {
  expect(parseLocalDate("2026-11-04")).toEqual(new Date(2026, 10, 4));
  expect(() => parseLocalDate("2026-1-4")).toThrow();
  expect(() => parseLocalDate("2026/11/04")).toThrow();
  expect(() => parseLocalDate("04-11-2026")).toThrow();
  expect(() => parseLocalDate("not-a-date")).toThrow();
});

test("parseLocalDate rejects invalid dates", () => {
  expect(() => parseLocalDate("2026-02-30")).toThrow(); // Feb 30 doesn't exist
  expect(() => parseLocalDate("2026-13-01")).toThrow(); // month 13
  expect(() => parseLocalDate("2026-00-01")).toThrow(); // month 0
});

test("shiftDate handles month boundaries", () => {
  expect(shiftDate("2026-11-04", 1)).toBe("2026-11-05");
  expect(shiftDate("2026-11-30", 1)).toBe("2026-12-01");
  expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftDate("2026-01-01", -1)).toBe("2025-12-31");
  expect(shiftDate("2026-03-01", -1)).toBe("2026-02-28"); // non-leap
  expect(shiftDate("2024-03-01", -1)).toBe("2024-02-29"); // leap year
});

test("shiftDate handles year boundaries", () => {
  expect(shiftDate("2026-12-31", 5)).toBe("2027-01-05");
  expect(shiftDate("2027-01-01", -5)).toBe("2026-12-27");
});

test("weekdayOf returns correct token", () => {
  // 2026-01-01 is Thursday (known reference)
  expect(weekdayOf("2026-01-01")).toBe("thu");
  expect(weekdayOf(new Date(2026, 0, 1))).toBe("thu");
  expect(weekdayOf("2026-01-05")).toBe("mon"); // Monday
  expect(weekdayOf("2026-01-10")).toBe("sat"); // Saturday
  expect(weekdayOf("2026-01-11")).toBe("sun"); // Sunday
});

test("nextDue with empty days returns from date (every day)", () => {
  expect(nextDue([], "2026-01-01")).toBe("2026-01-01");
  expect(nextDue([], "2026-01-05")).toBe("2026-01-05");
});

test("nextDue finds next due day", () => {
  // 2026-01-01 is Thursday
  expect(nextDue(["thu"], "2026-01-01")).toBe("2026-01-01"); // today is Thu
  expect(nextDue(["fri"], "2026-01-01")).toBe("2026-01-02"); // next Fri
  expect(nextDue(["mon"], "2026-01-01")).toBe("2026-01-05"); // next Mon
  expect(nextDue(["wed"], "2026-01-01")).toBe("2026-01-07"); // next Wed
  expect(nextDue(["sun"], "2026-01-01")).toBe("2026-01-04"); // next Sun
});

test("nextDue wraps to next week", () => {
  // 2026-01-04 is Sunday
  expect(nextDue(["mon"], "2026-01-04")).toBe("2026-01-05");
  expect(nextDue(["tue"], "2026-01-04")).toBe("2026-01-06");
});

test("WEEKDAYS order is correct", () => {
  expect(WEEKDAYS).toEqual(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
});