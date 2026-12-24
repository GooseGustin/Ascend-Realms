import { describe, expect, test } from "bun:test";
import { parseTaskTokens, type CalendarBlock, type CalendarDay, type CalendarSession, type CalendarTask } from "@ascend/shared";
import {
  ALL_LAYERS,
  addMonths,
  blockPayload,
  blockProblem,
  canDrag,
  dayContent,
  dropRequest,
  itemCount,
  placeEntries,
  rangeOf,
  rangeTitle,
  stepAnchor,
  taskText,
  timeAtFraction,
  viewOf,
  visibleDates,
  weekStart,
  type TimedEntry,
} from "../src/calendar/model";

function task(patch: Partial<CalendarTask> = {}): CalendarTask {
  return {
    kind: "planned",
    text: "Write",
    path: "Coding/Tasks.md",
    line: 3,
    blockId: "abc123",
    realm: "Coding",
    time: null,
    durationMinutes: null,
    done: false,
    needsStart: false,
    until: null,
    ended: false,
    ...patch,
  };
}

function block(patch: Partial<CalendarBlock> = {}): CalendarBlock {
  return {
    date: "2026-03-02",
    start: "09:00",
    end: "10:00",
    overnight: false,
    durationMinutes: 60,
    title: "Deep work",
    realm: "Coding",
    sourceLine: 4,
    warning: false,
    ...patch,
  };
}

function session(patch: Partial<CalendarSession> = {}): CalendarSession {
  return {
    realm: "Coding",
    preset: null,
    start: "14:00",
    end: "14:25",
    focusMinutes: 25,
    reason: "completed",
    path: "Core/Sessions/2026-03-02.md",
    ...patch,
  };
}

const entry = (key: string, start: number, end: number): TimedEntry => ({
  key,
  start,
  end,
  source: { kind: "task", task: task() },
});

describe("dates", () => {
  test("weeks start on Monday", () => {
    // 2026-03-04 is a Wednesday, 2026-03-08 a Sunday.
    expect(weekStart("2026-03-04")).toBe("2026-03-02");
    expect(weekStart("2026-03-08")).toBe("2026-03-02");
    expect(weekStart("2026-03-02")).toBe("2026-03-02");
  });

  test("a week view is seven dates and a day view one", () => {
    expect(visibleDates("week", "2026-03-04")).toEqual([
      "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08",
    ]);
    expect(visibleDates("day", "2026-03-04")).toEqual(["2026-03-04"]);
  });

  test("a month grid is whole Monday-to-Sunday weeks covering the month", () => {
    const dates = visibleDates("month", "2026-03-15");
    // March 2026 starts on a Sunday and ends on a Tuesday: six weeks.
    expect(dates[0]).toBe("2026-02-23");
    expect(dates[dates.length - 1]).toBe("2026-04-05");
    expect(dates.length).toBe(42);
    expect(visibleDates("month", "2027-02-10").length).toBe(28);
  });

  test("no month grid is wider than the Service's 62-day limit", () => {
    for (let month = 0; month < 36; month += 1) {
      const anchor = addMonths("2026-01-01", month);
      expect(visibleDates("month", anchor).length).toBeLessThanOrEqual(42);
    }
  });

  test("the range asked for is exactly what the view draws", () => {
    expect(rangeOf("week", "2026-03-04")).toEqual({ from: "2026-03-02", to: "2026-03-08" });
    expect(rangeOf("day", "2026-03-04")).toEqual({ from: "2026-03-04", to: "2026-03-04" });
    expect(rangeOf("month", "2026-03-15")).toEqual({ from: "2026-02-23", to: "2026-04-05" });
  });

  test("stepping moves a day, a week or a month", () => {
    expect(stepAnchor("day", "2026-03-01", -1)).toBe("2026-02-28");
    expect(stepAnchor("week", "2026-03-04", 1)).toBe("2026-03-11");
    expect(stepAnchor("month", "2026-01-31", 1)).toBe("2026-02-01");
    expect(stepAnchor("month", "2026-01-31", -1)).toBe("2025-12-01");
  });

  test("adding a month clamps the day", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });

  test("titles name the range", () => {
    expect(rangeTitle("month", "2026-03-15")).toBe("March 2026");
    expect(rangeTitle("day", "2026-03-02")).toBe("Monday 2 March 2026");
    expect(rangeTitle("week", "2026-03-04")).toBe("2 to 8 March 2026");
    expect(rangeTitle("week", "2026-03-30")).toBe("30 March to 5 April 2026");
    expect(rangeTitle("week", "2025-12-30")).toBe("29 December 2025 to 4 January 2026");
  });

  test("a view option that is not a view reads as week", () => {
    expect(viewOf("month")).toBe("month");
    expect(viewOf("fortnight")).toBe("week");
    expect(viewOf(undefined)).toBe("week");
  });
});

describe("placing timed entries", () => {
  test("a lone entry takes the whole width", () => {
    expect(placeEntries([entry("a", 60, 120)])).toMatchObject([{ lane: 0, lanes: 1 }]);
  });

  test("entries that touch but do not overlap stay in one lane", () => {
    const placed = placeEntries([entry("a", 60, 120), entry("b", 120, 180)]);
    expect(placed.map((p) => [p.lane, p.lanes])).toEqual([[0, 1], [0, 1]]);
  });

  test("overlapping entries sit side by side", () => {
    const placed = placeEntries([entry("a", 60, 180), entry("b", 90, 150)]);
    expect(placed.map((p) => [p.key, p.lane, p.lanes])).toEqual([["a", 0, 2], ["b", 1, 2]]);
  });

  test("a chain of overlaps shares one group width, and a later entry reuses a free lane", () => {
    const placed = placeEntries([entry("a", 0, 100), entry("b", 50, 150), entry("c", 100, 200)]);
    expect(placed.map((p) => [p.key, p.lane, p.lanes])).toEqual([["a", 0, 2], ["b", 1, 2], ["c", 0, 2]]);
  });

  test("a separate group is not widened by an earlier one", () => {
    const placed = placeEntries([entry("a", 0, 100), entry("b", 50, 150), entry("c", 600, 660)]);
    expect(placed.find((p) => p.key === "c")).toMatchObject({ lane: 0, lanes: 1 });
  });

  test("input order does not matter", () => {
    const one = placeEntries([entry("a", 60, 180), entry("b", 90, 150)]);
    const two = placeEntries([entry("b", 90, 150), entry("a", 60, 180)]);
    expect(two).toEqual(one);
  });
});

describe("a day's content", () => {
  const day: CalendarDay = {
    tasks: [
      task({ text: "All day" }),
      task({ text: "Timed", time: "09:30", durationMinutes: 45, line: 4 }),
      task({ text: "No length", time: "11:00", line: 5 }),
    ],
    sessions: [session()],
    blocks: [block()],
  };

  test("untimed Tasks go in the strip and timed things get a start and an end", () => {
    const content = dayContent(day, ALL_LAYERS);
    expect(content.allDay.map((t) => t.text)).toEqual(["All day"]);
    const byKey = Object.fromEntries(content.timed.map((p) => [p.key, p]));
    expect(byKey["task-1"]).toMatchObject({ start: 570, end: 615 });
    // A timed Task with no length is still drawn as a marker of the default length.
    expect(byKey["task-2"]).toMatchObject({ start: 660, end: 690 });
    expect(byKey["session-0"]).toMatchObject({ start: 840, end: 865 });
    expect(byKey["block-0"]).toMatchObject({ start: 540, end: 600 });
  });

  test("each layer can be switched off", () => {
    expect(dayContent(day, { ...ALL_LAYERS, tasks: false })).toMatchObject({ allDay: [] });
    expect(dayContent(day, { tasks: false, sessions: true, blocks: false }).timed.map((p) => p.key)).toEqual(["session-0"]);
    expect(dayContent(day, { tasks: false, sessions: false, blocks: false })).toEqual({ allDay: [], timed: [] });
    expect(itemCount(day, ALL_LAYERS)).toBe(5);
    expect(itemCount(day, { tasks: false, sessions: true, blocks: false })).toBe(1);
  });

  test("an overnight block, a Task near midnight and an undefined day stay inside the day", () => {
    const late: CalendarDay = {
      tasks: [task({ time: "23:45", durationMinutes: 60 })],
      sessions: [],
      blocks: [block({ start: "22:00", end: "06:00", overnight: true })],
    };
    const { timed } = dayContent(late, ALL_LAYERS);
    expect(timed.every((p) => p.end <= 1440)).toBe(true);
    expect(timed.find((p) => p.key === "block-0")).toMatchObject({ start: 1320, end: 1440 });
    expect(dayContent(undefined, ALL_LAYERS)).toEqual({ allDay: [], timed: [] });
  });

  test("a click a fraction of the way down a column is a half-hour slot", () => {
    expect(timeAtFraction(0)).toBe("00:00");
    expect(timeAtFraction(0.5)).toBe("12:00");
    expect(timeAtFraction(0.4)).toBe("09:30");
    expect(timeAtFraction(1)).toBe("23:30");
  });
});

describe("dragging a Task", () => {
  test("only a one-off planned Task can be dragged", () => {
    expect(canDrag(task())).toBe(true);
    expect(canDrag(task({ kind: "repeat" }))).toBe(false);
    expect(canDrag(task({ kind: "daily", path: "Core/Daily/2026-03-02.md" }))).toBe(false);
  });

  test("a drop asks for the new date only, and nothing for the same day", () => {
    expect(dropRequest(task(), "2026-03-02", "2026-03-05")).toEqual({
      path: "Coding/Tasks.md",
      line: 3,
      blockId: "abc123",
      date: "2026-03-05",
    });
    expect(dropRequest(task({ blockId: null }), "2026-03-02", "2026-03-05")).toEqual({
      path: "Coding/Tasks.md",
      line: 3,
      date: "2026-03-05",
    });
    expect(dropRequest(task(), "2026-03-02", "2026-03-02")).toBeUndefined();
    expect(dropRequest(task({ kind: "repeat" }), "2026-03-02", "2026-03-05")).toBeUndefined();
  });
});

describe("writing a new Task or block", () => {
  test("an all-day Task is its text and planned day", () => {
    expect(taskText({ title: "Pay rent", date: "2026-03-05", time: "", durationMinutes: null })).toBe("Pay rent @2026-03-05");
  });

  test("a timed Task carries its time and length and reads back as the same Task", () => {
    const text = taskText({ title: "Standup", date: "2026-03-05", time: "09:30", durationMinutes: 45 });
    expect(text).toBe("09:30+45m Standup @2026-03-05");
    const tokens = parseTaskTokens(text ?? "");
    expect(tokens).toMatchObject({ body: "Standup", date: "2026-03-05", time: { time: "09:30", durationMinutes: 45 } });
  });

  test("a time with no length writes no length, and a blank title writes nothing", () => {
    expect(taskText({ title: " Call ", date: "2026-03-05", time: "14:00", durationMinutes: null })).toBe("14:00 Call @2026-03-05");
    expect(taskText({ title: "  ", date: "2026-03-05", time: "", durationMinutes: null })).toBeUndefined();
  });

  test("a block draft needs a title and two different times", () => {
    const draft = { title: "Deep work", date: "2026-03-05", start: "09:00", end: "10:30" };
    expect(blockProblem(draft)).toBeUndefined();
    expect(blockProblem({ ...draft, title: " " })).toBeDefined();
    expect(blockProblem({ ...draft, end: "09:00" })).toBeDefined();
    expect(blockProblem({ ...draft, start: "" })).toBeDefined();
    // An end before the start is an overnight block, which is allowed.
    expect(blockProblem({ ...draft, start: "22:00", end: "06:00" })).toBeUndefined();
  });

  test("the block payload is a one-off on its date, in the Realm when there is one", () => {
    const draft = { title: " Deep work ", date: "2026-03-05", start: "09:00", end: "10:30" };
    expect(blockPayload(draft, "Coding")).toEqual({
      start: "09:00", end: "10:30", title: "Deep work", date: "2026-03-05", realm: "Coding",
    });
    expect(blockPayload(draft, null)).not.toHaveProperty("realm");
  });
});
