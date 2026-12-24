import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  nextOccurrence,
  occurrencesInRange,
  occursOn,
  parseReminderTime,
  parseTaskTokens,
  parseTimeSpan,
  renderTaskText,
  taskSchedule,
  withoutPlannedDate,
  type RecurrenceRule,
} from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { queryTasks, rebuildIndex } from "../src/indexer.js";

function rule(text: string): RecurrenceRule {
  const found = parseTaskTokens(text).rule;
  if (!found) throw new Error(`no rule in: ${text}`);
  return found;
}

describe("parseTimeSpan", () => {
  test("reads a start and a length in every written form", () => {
    expect(parseTimeSpan("@0930+45m")).toMatchObject({ time: "09:30", durationMinutes: 45 });
    expect(parseTimeSpan("@0930+1h")).toMatchObject({ time: "09:30", durationMinutes: 60 });
    expect(parseTimeSpan("@0930+1h30m")).toMatchObject({ time: "09:30", durationMinutes: 90 });
    expect(parseTimeSpan("09:30+45m Stand-up")).toMatchObject({ time: "09:30", durationMinutes: 45 });
    expect(parseTimeSpan("@0930")).toMatchObject({ time: "09:30", durationMinutes: undefined });
  });

  test("a malformed length makes the whole token text", () => {
    for (const bad of ["@0930+", "@0930+0m", "@0930+25h", "@0930+1h60m", "@0930+45", "09:30+m"]) {
      expect(parseTimeSpan(bad)).toBeUndefined();
    }
  });

  test("a bare four-digit number stays text", () => {
    expect(parseTimeSpan("0930 Stand-up")).toBeUndefined();
    expect(parseTimeSpan("2024")).toBeUndefined();
  });

  test("the Reminder still fires at the start and strips the whole token", () => {
    expect(parseReminderTime("@0930+45m Stand-up")).toEqual({ time: "09:30", length: 9 });
  });
});

describe("parseTaskTokens", () => {
  test("every token parses, in any order, at the end", () => {
    const a = parseTaskTokens("Gym @mon @wed @2026-12-21 @until2027-01-31");
    const b = parseTaskTokens("Gym @until2027-01-31 @2026-12-21 @wed @mon");
    for (const t of [a, b]) {
      expect(t.body).toBe("Gym");
      expect(t.rule).toMatchObject({ kind: "weekdays", weekdays: ["mon", "wed"], anchor: "2026-12-21", until: "2027-01-31" });
    }
    expect(parseTaskTokens("x @DAILY").rule?.kind).toBe("daily");
    expect(parseTaskTokens("x @Weekly").rule?.kind).toBe("weekly");
    expect(parseTaskTokens("x @monthly").rule?.kind).toBe("monthly");
    expect(parseTaskTokens("x @every3months").rule).toMatchObject({ kind: "interval", interval: 3, unit: "months" });
    expect(parseTaskTokens("x @every2weeks").rule).toMatchObject({ interval: 2, unit: "weeks" });
    expect(parseTaskTokens("x @every10days").rule).toMatchObject({ interval: 10, unit: "days" });
  });

  test("unknown @words stay text and end the run", () => {
    expect(parseTaskTokens("Call @bob").rule).toBeUndefined();
    expect(parseTaskTokens("Call @bob").body).toBe("Call @bob");
    const t = parseTaskTokens("Call @mon @bob @daily");
    expect(t.rule?.kind).toBe("daily");
    expect(t.body).toBe("Call @mon @bob");
  });

  test("a date alone is a planned day, not a repeat", () => {
    const t = parseTaskTokens("Pay rent @2026-12-21");
    expect(t.rule).toBeUndefined();
    expect(t.date).toBe("2026-12-21");
    expect(taskSchedule("Pay rent @2026-12-21").plannedDate).toBe("2026-12-21");
  });

  test("an impossible date, a duplicate and a clash are text", () => {
    expect(parseTaskTokens("x @2026-02-30").date).toBeUndefined();
    expect(parseTaskTokens("x @daily @weekly").rule?.kind).toBe("weekly");
    expect(parseTaskTokens("x @daily @weekly").body).toBe("x @daily");
    expect(parseTaskTokens("x @every0days").rule).toBeUndefined();
  });

  test("a time and tokens together", () => {
    const t = parseTaskTokens("@0930+45m Stand-up @weekly @2026-12-21");
    expect(t.time).toMatchObject({ time: "09:30", durationMinutes: 45 });
    expect(t.body).toBe("Stand-up");
    expect(t.rule?.kind).toBe("weekly");
  });

  test("renders in canonical order and drops the planned date for a Daily copy", () => {
    const text = "@0930+45m Stand-up @2026-12-21 @until2027-01-31 @wed @mon";
    expect(renderTaskText(parseTaskTokens(text))).toBe("@0930+45m Stand-up @mon @wed @2026-12-21 @until2027-01-31");
    expect(withoutPlannedDate(text)).toBe("@0930+45m Stand-up @mon @wed @until2027-01-31");
    expect(withoutPlannedDate("Plain task @bob")).toBe("Plain task @bob");
    expect(withoutPlannedDate("Pay rent @2026-12-21")).toBe("Pay rent");
  });
});

describe("occurrence maths", () => {
  test("weekdays", () => {
    // 2026-12-21 is a Monday.
    const r = rule("x @mon @wed");
    expect(occurrencesInRange(r, "2026-12-21", "2026-12-27")).toEqual(["2026-12-21", "2026-12-23"]);
  });

  test("daily, with an anchor as its first day", () => {
    expect(occursOn(rule("x @daily"), "2030-01-01")).toBe(true);
    const r = rule("x @daily @2026-12-21");
    expect(occursOn(r, "2026-12-20")).toBe(false);
    expect(occursOn(r, "2026-12-21")).toBe(true);
  });

  test("weekly uses the anchor's weekday", () => {
    const r = rule("x @weekly @2026-12-23");
    expect(occurrencesInRange(r, "2026-12-21", "2027-01-06")).toEqual(["2026-12-23", "2026-12-30", "2027-01-06"]);
  });

  test("monthly on the 31st falls on the last day of a shorter month", () => {
    const r = rule("x @monthly @2026-01-31");
    expect(occurrencesInRange(r, "2026-01-01", "2026-05-31")).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
    expect(occursOn(rule("x @monthly @2024-01-31"), "2024-02-29")).toBe(true);
  });

  test("@every2weeks counts across a year boundary", () => {
    const r = rule("x @every2weeks @2026-12-21");
    expect(occurrencesInRange(r, "2026-12-01", "2027-02-01")).toEqual(["2026-12-21", "2027-01-04", "2027-01-18", "2027-02-01"]);
  });

  test("@every3days and @every2months count from the anchor", () => {
    expect(occurrencesInRange(rule("x @every3days @2026-12-30"), "2026-12-29", "2027-01-08")).toEqual([
      "2026-12-30",
      "2027-01-02",
      "2027-01-05",
      "2027-01-08",
    ]);
    expect(occurrencesInRange(rule("x @every2months @2026-11-15"), "2026-11-01", "2027-06-30")).toEqual([
      "2026-11-15",
      "2027-01-15",
      "2027-03-15",
      "2027-05-15",
    ]);
  });

  test("@until is inclusive", () => {
    const r = rule("x @daily @2026-12-21 @until2026-12-23");
    expect(occurrencesInRange(r, "2026-12-20", "2026-12-25")).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
  });

  test("a rule that needs an anchor and has none occurs nowhere", () => {
    const r = rule("x @weekly");
    expect(taskSchedule("x @weekly").needsStart).toBe(true);
    expect(occursOn(r, "2026-12-21")).toBe(false);
    expect(occurrencesInRange(r, "2026-12-01", "2026-12-31")).toEqual([]);
    expect(nextOccurrence(r, "2026-12-01")).toBeUndefined();
  });

  test("the first Daily commit date stands in for a missing anchor", () => {
    const s = taskSchedule("x @weekly", "2026-12-23");
    expect(s.needsStart).toBe(false);
    expect(s.rule && occursOn(s.rule, "2026-12-30")).toBe(true);
  });

  test("nextOccurrence finds the next day, and none after @until", () => {
    expect(nextOccurrence(rule("x @mon @wed"), "2026-12-24")).toBe("2026-12-28");
    expect(nextOccurrence(rule("x @daily @until2026-12-20"), "2026-12-24")).toBeUndefined();
  });

  test("a range crossing the year with from after to is empty", () => {
    expect(occurrencesInRange(rule("x @daily"), "2026-12-31", "2026-12-30")).toEqual([]);
    expect(occurrencesInRange(rule("x @daily"), "2026-12-30", "2027-01-01")).toHaveLength(3);
  });
});

describe("the index", () => {
  test("holds the rule, the planned day and the time", async () => {
    const vault = await mkdtemp(path.join(tmpdir(), "ascend-at-"));
    try {
      await mkdir(path.join(vault, "Coding"), { recursive: true });
      await mkdir(path.join(vault, "Core"), { recursive: true });
      await writeFile(path.join(vault, "Core", ".realm.md"), "---\nrealm: Core\nkind: core\n---\n");
      await writeFile(path.join(vault, "Coding", ".realm.md"), "---\nrealm: Coding\nkind: realm\n---\n");
      await writeFile(
        path.join(vault, "Coding", "Tasks.md"),
        [
          "- [ ] @0930+1h30m Review @mon @wed @until2027-01-31 @2026-12-21",
          "- [ ] File taxes @2026-12-24",
          "- [ ] Plain",
          "- [ ] Call @bob",
          "",
        ].join("\n"),
      );
      const database = new Database(":memory:");
      await migrateDatabase(database, path.join(import.meta.dirname, "..", "src", "db", "schema"));
      await rebuildIndex(database, vault);
      const [review, taxes, plain, call] = queryTasks(database, "Coding");
      expect(review?.schedule?.time).toEqual({ time: "09:30", durationMinutes: 90 });
      expect(review?.schedule?.rule).toMatchObject({
        kind: "weekdays",
        weekdays: ["mon", "wed"],
        anchor: "2026-12-21",
        until: "2027-01-31",
      });
      expect(review?.schedule?.plannedDate).toBeUndefined();
      expect(taxes?.schedule).toMatchObject({ plannedDate: "2026-12-24", rule: undefined });
      expect(plain?.schedule).toBeUndefined();
      expect(call?.schedule).toBeUndefined();
      database.close();
    } finally {
      await rm(vault, { recursive: true, force: true });
    }
  });
});
