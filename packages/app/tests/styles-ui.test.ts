/**
 * Stylesheet rules that happy-dom cannot lay out, so they are asserted on the
 * CSS text: the Task Pool composer's container query, the document lock, and
 * the one shared rule that themes every native <select>.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

/** The text of the first rule whose selector line starts with `selector`. */
function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

describe("task pool composer", () => {
  test("widgets are named inline-size containers", () => {
    expect(rule(".widget")).toMatch(/container:\s*widget\s*\/\s*inline-size/);
  });

  test("the composer wraps below 30rem of widget width", () => {
    const at = css.indexOf("@container widget (max-width: 30rem)");
    expect(at).toBeGreaterThan(0);
    const block = css.slice(at, css.indexOf("\n}", at));
    expect(block).toContain(".task-form");
    expect(block).toContain("flex: 1 1 100%");
  });

  test("the header can wrap and the title may shrink", () => {
    expect(rule(".pool-head")).toContain("flex-wrap: wrap");
  });
});

describe("document lock", () => {
  test("html and body never scroll and do not chain scroll", () => {
    const at = css.indexOf("html, body");
    const block = css.slice(at, css.indexOf("}", at));
    expect(block).toContain("overflow: hidden");
    expect(block).toContain("overscroll-behavior: none");
  });

  test("the shell is sized to the dynamic viewport", () => {
    expect(css).toContain("100dvh");
  });

  test("the document background is the Realm background token", () => {
    const at = css.indexOf("html {");
    expect(css.slice(at, css.indexOf("}", at))).toContain("var(--chrome)");
  });

  test("inner scrollers contain their overscroll", () => {
    expect(css).toMatch(/overscroll-behavior:\s*contain/);
  });
});

describe("native select theming", () => {
  test("one shared rule sets color-scheme and derives option colours", () => {
    const at = css.indexOf("select option");
    expect(at).toBeGreaterThan(0);
    expect(css).toMatch(/select\s*\{[^}]*color-scheme:\s*dark/);
    expect(css).toMatch(/data-tone="light"\][^{]*select[^{]*\{[^}]*color-scheme:\s*light/);
    const block = css.slice(at, css.indexOf("}", at));
    expect(block).toContain("color-mix");
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
    expect(css).toContain("option:checked");
  });
});
