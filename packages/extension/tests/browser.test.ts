import { describe, expect, test } from "bun:test";
import { detectBrowser } from "../src/browser";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const EDGE_UA = `${CHROME_UA} Edg/131.0.0.0`;

describe("detectBrowser", () => {
  test("reads Edge and Chrome from client hints", () => {
    expect(
      detectBrowser({
        userAgent: EDGE_UA,
        userAgentData: { brands: [{ brand: "Chromium" }, { brand: "Microsoft Edge" }, { brand: "Not?A_Brand" }] },
      }),
    ).toBe("Edge");
    expect(
      detectBrowser({
        userAgent: CHROME_UA,
        userAgentData: { brands: [{ brand: "Chromium" }, { brand: "Google Chrome" }] },
      }),
    ).toBe("Chrome");
  });

  test("falls back to the user agent, checking Edge before Chrome", () => {
    expect(detectBrowser({ userAgent: EDGE_UA })).toBe("Edge");
    expect(detectBrowser({ userAgent: CHROME_UA })).toBe("Chrome");
  });
});
