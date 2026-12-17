import { describe, expect, test } from "bun:test";
import { blockedHost, blockedWords, isFreshAttempt } from "../src/page";

// The two decisions the blocked and challenge pages share: which site to
// name, and whether this load is a new attempt worth counting.

describe("the blocked page", () => {
  test("counts a fresh navigation, not a reload or a step through history", () => {
    expect(isFreshAttempt("navigate")).toBe(true);
    expect(isFreshAttempt(undefined)).toBe(true);
    expect(isFreshAttempt("reload")).toBe(false);
    expect(isFreshAttempt("back_forward")).toBe(false);
  });

  test("names the host from its query, or nothing when there is none", () => {
    expect(blockedHost("?host=facebook.com")).toBe("facebook.com");
    expect(blockedHost("?host=")).toBeUndefined();
    expect(blockedHost("")).toBeUndefined();
  });

  test("says a Hard Block stays closed until the Dungeon ends", () => {
    const words = blockedWords("?host=facebook.com");
    expect(words.title).toBe("Blocked during your Dungeon");
    expect(words.what).toBe("is a Hard Block");
    expect(words.why).toContain("until your Dungeon ends");
  });

  test("says an always-blocked site stays closed at all times, whatever the allowlist", () => {
    const words = blockedWords("?host=reddit.com&list=always");
    expect(words.title).toBe("Always blocked");
    expect(words.what).toBe("is on your Always-Blocked List");
    expect(words.why).toContain("at all times");
    expect(words.why).not.toContain("ending the Dungeon early");
  });
});

describe("the blocked page, for a category (issue #17)", () => {
  test("names the category rather than a host, which a packed rule cannot know", () => {
    const search = "?list=always&category=adult";
    expect(blockedHost(search)).toBeUndefined();
    const words = blockedWords(search);
    expect(words.title).toBe("Always blocked");
    expect(words.what).toBe("is in the adult category of your Always-Blocked List");
    expect(words.why).toContain("at all times");
  });
});
