import { describe, expect, test } from "bun:test";
import { blockedHost, isFreshAttempt } from "../src/page";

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
});
