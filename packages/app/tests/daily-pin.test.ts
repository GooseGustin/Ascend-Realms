import { describe, expect, test } from "bun:test";
import { rollDailyPin } from "../src/notes/dailyPin";

const TODAY = "Core/Daily/2026-12-14.md";

describe("rollDailyPin", () => {
  test("moves an older Daily Note's pin to today's, in the same place, and reports it", () => {
    expect(rollDailyPin(["Core/Goals.md", "Core/Daily/2026-11-27.md", "Coding/Plan.md"], TODAY)).toEqual({
      pins: ["Core/Goals.md", TODAY, "Coding/Plan.md"],
      unpinned: ["Core/Daily/2026-11-27.md"],
    });
  });

  test("drops a second old Daily pin instead of pinning today twice", () => {
    expect(
      rollDailyPin(["Core/Daily/2026-12-12.md", TODAY, "Core/Daily/2026-12-11.md"], TODAY),
    ).toEqual({
      pins: [TODAY],
      unpinned: ["Core/Daily/2026-12-12.md", "Core/Daily/2026-12-11.md"],
    });
  });

  test("leaves the pins alone when no older Daily Note is pinned", () => {
    // Today's note unpinned on purpose stays unpinned.
    expect(rollDailyPin(["Core/Goals.md"], TODAY)).toEqual({ pins: ["Core/Goals.md"], unpinned: [] });
    expect(rollDailyPin([TODAY], TODAY)).toEqual({ pins: [TODAY], unpinned: [] });
  });

  test("does not treat an undated note in Daily/ as a Daily Note", () => {
    expect(rollDailyPin(["Core/Daily/Template.md"], TODAY).unpinned).toEqual([]);
  });
});
