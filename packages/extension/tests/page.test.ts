import { describe, expect, test } from "bun:test";
import { blockedHost, isFramed, isFreshAttempt, isOwnPage, isTopLevelLoad } from "../src/page";

// With `use_dynamic_url` Chrome may serve the pages from a per-session id
// instead of the static one, so a sender is matched by scheme and path.
describe("which extension page sent a message", () => {
  test("matches the page by path under any extension id", () => {
    expect(isOwnPage("chrome-extension://abc/blocked.html?host=x.com", "/blocked.html")).toBe(true);
    expect(isOwnPage("chrome-extension://dynamic-id/blocked.html", "/blocked.html")).toBe(true);
  });

  test("refuses a web page, another path, and a missing url", () => {
    expect(isOwnPage("https://evil.example/blocked.html", "/blocked.html")).toBe(false);
    expect(isOwnPage("chrome-extension://abc/challenge.html", "/blocked.html")).toBe(false);
    expect(isOwnPage(undefined, "/blocked.html")).toBe(false);
    expect(isOwnPage("not a url", "/blocked.html")).toBe(false);
  });
});

// Issue #50: a web page can frame blocked.html or challenge.html, so a load
// only counts, and only answers, when it is a tab's own top-level document.
describe("top-level loads only", () => {
  test("accepts a message from frame 0 of a tab", () => {
    expect(isTopLevelLoad({ tab: { id: 7 }, frameId: 0 })).toBe(true);
  });

  test("refuses a framed load, and a sender with no tab or no frame id", () => {
    expect(isTopLevelLoad({ tab: { id: 7 }, frameId: 3 })).toBe(false);
    expect(isTopLevelLoad({ frameId: 0 })).toBe(false);
    expect(isTopLevelLoad({ tab: { id: 7 } })).toBe(false);
    expect(isTopLevelLoad({})).toBe(false);
  });

  test("a page knows when it is inside a frame", () => {
    const top = {};
    expect(isFramed({ top, self: top })).toBe(false);
    expect(isFramed({ top, self: {} })).toBe(true);
  });
});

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
