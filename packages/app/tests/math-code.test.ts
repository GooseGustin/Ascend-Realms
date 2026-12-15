import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { buildPreview, type PreviewHandlers } from "../src/decorations";
import { findMath, MathWidget } from "../src/math";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

function stateAt(doc: string, line = 1): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  return base.update({ selection: EditorSelection.cursor(base.doc.line(line).from) }).state;
}

/** Every decoration as `[from, to, class or widget kind]`. */
function drawn(state: EditorState, focused = true): [number, number, string][] {
  const found: [number, number, string][] = [];
  buildPreview(state, focused, handlers).between(0, state.doc.length, (from, to, value) => {
    const widget = value.spec.widget as unknown;
    const label = widget instanceof MathWidget ? `math:${widget.tex}:${widget.display}` : String(value.spec.class ?? "");
    found.push([from, to, label]);
  });
  return found;
}

describe("findMath", () => {
  test("finds inline and display math in every delimiter", () => {
    const text = "a $x^2$ b \\(y\\) c $$z$$ d \\[w\\]";
    expect(findMath(text).map((span) => [span.tex, span.display])).toEqual([
      ["x^2", false],
      ["y", false],
      ["z", true],
      ["w", true],
    ]);
  });

  test("escaped delimiters from copied notes are math, their TeX unescaped", () => {
    const text = String.raw`\\[ SNR\_{dB}=10\log\_{10}(SNR) \\] and \\(A_c\\) and \\(H(X\|Y)\\)`;
    expect(findMath(text).map((span) => [span.tex, span.display])).toEqual([
      [String.raw`SNR_{dB}=10\log_{10}(SNR)`, true],
      ["A_c", false],
      ["H(X|Y)", false],
    ]);
    // The whole escaped delimiter is covered, so no stray backslash is left drawn.
    expect(findMath(String.raw`\\(x\\)`)[0]).toMatchObject({ from: 0, to: 7 });
    // Plain delimiters keep their TeX exactly, escapes and all.
    expect(findMath(String.raw`\[ \{a\_b\} \]`)[0]?.tex).toBe(String.raw`\{a\_b\}`);
  });

  test("display math may span lines", () => {
    expect(findMath("\\[\na + b\n\\]")).toEqual([{ from: 0, to: 11, tex: "a + b", display: true }]);
  });

  test("prices and escaped dollars are not math", () => {
    expect(findMath("It costs $5 and $10 today")).toEqual([]);
    expect(findMath("a \\$5 and \\$6")).toEqual([]);
  });

  test("nothing inside an excluded (code) range counts", () => {
    const text = "`echo $HOME$` and $x$";
    expect(findMath(text, [{ from: 0, to: 13 }]).map((span) => span.tex)).toEqual(["x"]);
  });
});

describe("live preview of math and code", () => {
  test("renders math off the cursor and shows the source on it", () => {
    const doc = ["first line", "Area is $\\pi r^2$ here"].join("\n");
    expect(drawn(stateAt(doc, 1)).some(([, , label]) => label === "math:\\pi r^2:false")).toBe(true);
    expect(drawn(stateAt(doc, 2)).some(([, , label]) => label.startsWith("math:"))).toBe(false);
  });

  test("a dollar inside inline code or a fenced block is left alone", () => {
    const doc = ["top", "Run `echo $a$` now", "```sh", "echo $b$", "```"].join("\n");
    expect(drawn(stateAt(doc, 1)).some(([, , label]) => label.startsWith("math:"))).toBe(false);
  });

  test("marks a fenced block's lines and inline code", () => {
    const doc = ["top", "```ts", "const a = 1;", "```", "and `x` here"].join("\n");
    const labels = drawn(stateAt(doc, 1)).map(([, , label]) => label);
    expect(labels.filter((label) => label.startsWith("cm-codeblock"))).toEqual([
      "cm-codeblock cm-codeblock-first",
      "cm-codeblock",
      "cm-codeblock cm-codeblock-last",
    ]);
    expect(labels).toContain("cm-code-info");
    expect(labels).toContain("cm-inline-code");
  });

  test("widens a nested list item's indentation, not a top-level one", () => {
    const doc = ["- top", "  - nested", "\t- tabbed", "  plain text"].join("\n");
    const indents = drawn(stateAt(doc, 1)).filter(([, , label]) => label === "cm-list-indent");
    expect(indents.map(([from, to]) => [from, to])).toEqual([
      [6, 8],
      [17, 18],
    ]);
  });
});
