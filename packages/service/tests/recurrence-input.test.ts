import { describe, expect, test } from "bun:test";
import {
  applyRepeat,
  chooseKind,
  choiceOf,
  emptyChoice,
  endingWarning,
  hasEnded,
  isEnded,
  parseRuleTokens,
  parseTaskTokens,
  removeRepeat,
  repeatWrite,
  taskSchedule,
  type RepeatChoice,
} from "@ascend/shared";

const choice = (patch: Partial<RepeatChoice>): RepeatChoice => ({ ...emptyChoice(), ...patch });
const written = (patch: Partial<RepeatChoice>) => {
  const result = repeatWrite(choice(patch));
  if (!result.ok) throw new Error(result.message);
  return result.write;
};

describe("repeatWrite: what each picker rule writes", () => {
  test("daily", () => {
    expect(written({ kind: "daily" })).toEqual({ rule: "@daily", date: null, until: null });
  });
  test("weekday chips, in Monday-first order whatever the click order", () => {
    expect(written({ kind: "weekdays", weekdays: ["wed", "mon"] }).rule).toBe("@mon @wed");
  });
  test("weekly and monthly carry their start date", () => {
    expect(written({ kind: "weekly", date: "2026-03-02" })).toEqual({ rule: "@weekly", date: "2026-03-02", until: null });
    expect(written({ kind: "monthly", date: "2026-03-31" }).rule).toBe("@monthly");
  });
  test("every N days, weeks and months", () => {
    expect(written({ kind: "interval", interval: 3, unit: "weeks", date: "2026-03-02" }).rule).toBe("@every3weeks");
    expect(written({ kind: "interval", interval: 2, unit: "days", date: "2026-03-02" }).rule).toBe("@every2days");
    expect(written({ kind: "interval", interval: 6, unit: "months", date: "2026-03-02" }).rule).toBe("@every6months");
  });
  test("an end date", () => {
    expect(written({ kind: "daily", until: "2026-12-31" }).until).toBe("2026-12-31");
  });
  test("no repeat writes the planned day and clears the rest", () => {
    expect(written({ kind: "none", date: "2026-03-09" })).toEqual({ rule: null, date: "2026-03-09", until: null });
    expect(written({ kind: "none" })).toEqual({ rule: null, date: null, until: null });
  });

  test("plain refusals", () => {
    const message = (patch: Partial<RepeatChoice>) => {
      const result = repeatWrite(choice(patch));
      return result.ok ? "ok" : result.message;
    };
    expect(message({ kind: "weekdays" })).toContain("weekday");
    expect(message({ kind: "weekly" })).toContain("start date");
    expect(message({ kind: "interval", interval: 0, date: "2026-03-02" })).toContain("1 to 999");
    expect(message({ kind: "daily", date: "2026-03-05", until: "2026-03-01" })).toContain("before");
    expect(message({ kind: "daily", until: "2026-02-30" })).toContain("not a real date");
  });
});

describe("choiceOf", () => {
  test("round-trips a Task's schedule into the picker", () => {
    const schedule = taskSchedule("Gym @mon @wed @2026-03-02 @until2026-06-01");
    const back = choiceOf(schedule);
    expect(back).toMatchObject({ kind: "weekdays", weekdays: ["mon", "wed"], date: "2026-03-02", until: "2026-06-01" });
    expect(repeatWrite(back)).toEqual({ ok: true, write: { rule: "@mon @wed", date: "2026-03-02", until: "2026-06-01" } });
  });
  test("a one-off shows its planned day", () => {
    expect(choiceOf(taskSchedule("Do it @2026-03-09"))).toMatchObject({ kind: "none", date: "2026-03-09" });
    expect(choiceOf(undefined).kind).toBe("none");
  });
});

describe("applyRepeat touches only the recurrence tokens", () => {
  test("sets a rule and keeps time, body and the other tokens", () => {
    const rule = parseRuleTokens("@every2weeks") ?? null;
    expect(applyRepeat("09:30+45m Standup @2026-03-02", { rule })).toBe("09:30+45m Standup @every2weeks @2026-03-02");
  });
  test("changes the date alone", () => {
    expect(applyRepeat("Gym @mon @wed @2026-03-02", { date: "2026-03-09" })).toBe("Gym @mon @wed @2026-03-09");
  });
  test("until set, changed and cleared", () => {
    const stopped = applyRepeat("Gym @daily", { until: "2026-03-10" });
    expect(stopped).toBe("Gym @daily @until2026-03-10");
    expect(applyRepeat(stopped, { until: "2026-04-01" })).toBe("Gym @daily @until2026-04-01");
    expect(applyRepeat(stopped, { until: null })).toBe("Gym @daily");
  });
  test("an unknown @word in the body stays", () => {
    expect(applyRepeat("Ask @bob about it @daily", { until: "2026-03-10" })).toBe("Ask @bob about it @daily @until2026-03-10");
  });
});

describe("removeRepeat", () => {
  test("deletes the recurrence and the end, keeps a one-off Task with its text", () => {
    const text = removeRepeat("09:30 Standup @mon @wed @2026-03-02 @until2026-06-01");
    expect(text).toBe("09:30 Standup @2026-03-02");
    expect(parseTaskTokens(text).rule).toBeUndefined();
  });
  test("a Task with no repeat is unchanged in meaning", () => {
    expect(removeRepeat("Just a task")).toBe("Just a task");
  });
});

describe("ended rules", () => {
  const rule = (text: string) => parseTaskTokens(text).rule;
  test("a rule is ended the day after its @until, not on it", () => {
    expect(isEnded(rule("Gym @daily @until2026-03-10"), "2026-03-10")).toBe(false);
    expect(isEnded(rule("Gym @daily @until2026-03-10"), "2026-03-11")).toBe(true);
    expect(isEnded(rule("Gym @daily"), "2030-01-01")).toBe(false);
    expect(isEnded(undefined, "2030-01-01")).toBe(false);
  });
  test("reopening by editing or deleting @until brings it back", () => {
    const ended = "Gym @daily @until2026-03-10";
    expect(hasEnded(taskSchedule(ended), "2026-03-20")).toBe(true);
    expect(hasEnded(taskSchedule(applyRepeat(ended, { until: "2026-04-01" })), "2026-03-20")).toBe(false);
    expect(hasEnded(taskSchedule(applyRepeat(ended, { until: null })), "2026-03-20")).toBe(false);
  });
  test("a past end date warns, today and later do not", () => {
    expect(endingWarning("2026-03-01", "2026-03-04")).toContain("leave the calendar");
    expect(endingWarning("2026-03-04", "2026-03-04")).toBeUndefined();
    expect(endingWarning("2026-03-09", "2026-03-04")).toBeUndefined();
  });
});

describe("chooseKind", () => {
  test("a kind that counts from a start gets today's date", () => {
    expect(chooseKind(emptyChoice(), "weekly", "2026-03-04").date).toBe("2026-03-04");
    expect(chooseKind(emptyChoice("2026-03-09"), "monthly", "2026-03-04").date).toBe("2026-03-09");
    expect(chooseKind(emptyChoice(), "daily", "2026-03-04").date).toBe("");
  });
  test("weekday chips open on the weekday of the date", () => {
    expect(chooseKind(emptyChoice(), "weekdays", "2026-03-04").weekdays).toEqual(["wed"]);
    expect(chooseKind(emptyChoice("2026-03-08"), "weekdays", "2026-03-04").weekdays).toEqual(["sun"]);
  });
  test("going back to no repeat drops the end date", () => {
    expect(chooseKind({ ...emptyChoice(), kind: "daily", until: "2026-05-01" }, "none", "2026-03-04").until).toBe("");
  });
});

describe("parseRuleTokens", () => {
  test("accepts only recurrence tokens", () => {
    expect(parseRuleTokens("@mon @wed")?.weekdays).toEqual(["mon", "wed"]);
    expect(parseRuleTokens("@daily @2026-03-02")).toBeUndefined();
    expect(parseRuleTokens("hello @daily")).toBeUndefined();
    expect(parseRuleTokens("")).toBeUndefined();
  });
});
