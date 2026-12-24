import { describe, expect, test } from "bun:test";
import { resolveTaskInput } from "@ascend/shared";

// 2026-03-04 is a Wednesday.
const TODAY = "2026-03-04";
const text = (input: string): string => {
  const result = resolveTaskInput(input, TODAY);
  if (!result.ok) throw new Error(result.message);
  return result.text;
};
const refused = (input: string): string => {
  const result = resolveTaskInput(input, TODAY);
  if (result.ok) throw new Error(`expected a refusal, got: ${result.text}`);
  return result.message;
};

describe("resolveTaskInput: one day", () => {
  test("tomorrow and today become ISO dates", () => {
    expect(text("Buy milk tomorrow")).toBe("Buy milk @2026-03-05");
    expect(text("Buy milk today")).toBe("Buy milk @2026-03-04");
    expect(text("Buy milk day after tomorrow")).toBe("Buy milk @2026-03-06");
  });

  test("weekday names: bare is on or after today, next is strictly after", () => {
    expect(text("Call mom friday")).toBe("Call mom @2026-03-06");
    expect(text("Call mom wednesday")).toBe("Call mom @2026-03-04");
    expect(text("Call mom next wednesday")).toBe("Call mom @2026-03-11");
    expect(text("Call mom on mon")).toBe("Call mom @2026-03-09");
  });

  test("in N units and next week", () => {
    expect(text("Report in 3 days")).toBe("Report @2026-03-07");
    expect(text("Report in 2 weeks")).toBe("Report @2026-03-18");
    expect(text("Report in 1 month")).toBe("Report @2026-04-04");
    expect(text("Report next week")).toBe("Report @2026-03-11");
  });

  test("month and day, with or without a year, roll to next year when past", () => {
    expect(text("Dentist mar 20")).toBe("Dentist @2026-03-20");
    expect(text("Dentist 20th march")).toBe("Dentist @2026-03-20");
    expect(text("Dentist jan 5")).toBe("Dentist @2027-01-05");
    expect(text("Dentist jan 5 2030")).toBe("Dentist @2030-01-05");
    expect(text("Dentist 2026-04-01")).toBe("Dentist @2026-04-01");
  });
});

describe("resolveTaskInput: repeats", () => {
  test("every other tuesday counts from the next Tuesday", () => {
    expect(text("Water plants every other tuesday")).toBe("Water plants @every2weeks @2026-03-10");
  });

  test("every 3 weeks from jan 5", () => {
    expect(text("Review every 3 weeks from jan 5")).toBe("Review @every3weeks @2027-01-05");
  });

  test("daily, weekly and monthly", () => {
    expect(text("Stretch daily")).toBe("Stretch @daily");
    expect(text("Stretch every day")).toBe("Stretch @daily");
    expect(text("Invoice monthly")).toBe("Invoice @monthly @2026-03-04");
    expect(text("Plan every week")).toBe("Plan @weekly @2026-03-04");
  });

  test("weekday lists, weekdays and weekends", () => {
    expect(text("Gym every monday and thursday")).toBe("Gym @mon @thu");
    expect(text("Gym every mon, wed, fri")).toBe("Gym @mon @wed @fri");
    expect(text("Standup every weekday")).toBe("Standup @mon @tue @wed @thu @fri");
    expect(text("Chores every weekend")).toBe("Chores @sat @sun");
  });

  test("intervals and every other unit", () => {
    expect(text("Floss every 2 days")).toBe("Floss @every2days @2026-03-04");
    expect(text("Floss every other day")).toBe("Floss @every2days @2026-03-04");
    expect(text("Pay every 3 months")).toBe("Pay @every3months @2026-03-04");
  });

  test("an end date, with and without a start", () => {
    expect(text("Course every monday until 2026-06-01")).toBe("Course @mon @until2026-06-01");
    expect(text("Course every 2 weeks from mar 9 until jun 1")).toBe("Course @every2weeks @2026-03-09 @until2026-06-01");
  });

  test("an end before the start is refused", () => {
    expect(refused("Course every 2 weeks from mar 9 until 2026-03-01")).toContain("before");
  });
});

describe("resolveTaskInput: words that are not a phrase", () => {
  test("plain titles are returned as typed, even with date-like words inside", () => {
    expect(text("Write daily report")).toBe("Write daily report");
    expect(text("Check every item")).toBe("Check every item");
    expect(text("Learn from mistakes")).toBe("Learn from mistakes");
    expect(text("Wait until ready")).toBe("Wait until ready");
  });

  test("a result says whether it resolved anything", () => {
    const plain = resolveTaskInput("Buy milk", TODAY);
    expect(plain.ok && plain.resolved).toBe(false);
    const dated = resolveTaskInput("Buy milk tomorrow", TODAY);
    expect(dated.ok && dated.resolved).toBe(true);
  });

  test("a relative word never reaches the text", () => {
    for (const input of ["Do it tomorrow", "Do it next friday", "Do it every other tuesday", "Do it in 3 days"]) {
      expect(text(input)).not.toMatch(/tomorrow|next|friday|other|tuesday|in 3/i);
    }
  });

  test("existing @ tokens and the leading time are kept", () => {
    expect(text("09:30+45m Standup tomorrow")).toBe("09:30+45m Standup @2026-03-05");
    expect(text("Pay rent @monthly @2026-03-01")).toBe("Pay rent @monthly @2026-03-01");
    expect(text("Pay rent tomorrow @daily")).toBe("Pay rent @daily @2026-03-05");
  });

  test("a phrase that sets what an @ token already set is refused", () => {
    expect(refused("Pay rent every day @weekly")).toContain("one or the other");
  });
});

describe("resolveTaskInput: refusals", () => {
  test("a repeat that cannot be read", () => {
    expect(refused("Floss every 0 days")).toContain("could not read");
    expect(refused("Floss every 3 fortnights")).toContain("could not read");
    expect(refused("Course every monday until feb 30")).toContain("could not read");
  });

  test("an impossible ISO date", () => {
    expect(refused("Do it 2026-02-30")).toContain("could not read");
  });

  test("a date with no Task", () => {
    expect(refused("tomorrow")).toContain("Say what the Task is");
    expect(refused("every other tuesday")).toContain("Say what the Task is");
  });

  test("an empty input is empty, not an error", () => {
    expect(text("   ")).toBe("");
  });
});
