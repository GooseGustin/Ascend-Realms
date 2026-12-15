import katex from "katex";
import { WidgetType } from "@codemirror/view";

/**
 * Math in a note: `$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` as display
 * math, on one line or across several, plus the escaped `\\(…\\)` and
 * `\\[…\\]` that copied notes carry. The file keeps the TeX source, as
 * Obsidian and every Markdown renderer with math support expect; the editor
 * draws it with KaTeX while the cursor is elsewhere.
 *
 * The Markdown grammar has no math node, so math is found by scanning the
 * text. Code is excluded by the caller, so a `$` in a shell snippet is not
 * mistaken for TeX.
 */
export interface MathSpan {
  from: number;
  to: number;
  tex: string;
  display: boolean;
}

// Display math first, so `$$` is never read as two inline `$`.
//
// `\\[…\\]` and `\\(…\\)` are the same math with its Markdown escaped once
// more, which is what notes copied out of a chat tool or a Markdown exporter
// hold: the backslash before each bracket is doubled, and every `_` or `*`
// inside carries a backslash. A doubled opener pairs only with a doubled
// closer (the `\2` backreference), and its TeX is unescaped before KaTeX
// sees it; see `unescapeMarkdown`.
const DISPLAY = /\$\$([\s\S]+?)\$\$|(\\?)\\\[([\s\S]+?)\2\\\]/g;
// Inline `$…$` follows Pandoc's rule, which keeps prices out: no space just
// inside either dollar, and no digit right after the closing one. A `\$` is
// a literal dollar.
const INLINE = /(?<![\\$])\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<!\s)\$(?![\d$])|(\\?)\\\(([\s\S]+?)\2\\\)/g;

/**
 * Undoes one level of Markdown escaping, by CommonMark's rule: a backslash
 * before ASCII punctuation stands for that character. So `\_` is `_` and
 * `\\{` is TeX's `\{`, while `\log` (a letter follows) stays TeX.
 */
export function unescapeMarkdown(text: string): string {
  return text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

/** The TeX a match holds, unescaped when its delimiters were escaped. */
function texOf(match: RegExpMatchArray): string {
  if (match[1] !== undefined) return match[1].trim();
  const tex = (match[3] ?? "").trim();
  return match[2] ? unescapeMarkdown(tex) : tex;
}

/**
 * Every math span in `text`, in order and never overlapping. `excluded` are
 * ranges (code) where nothing counts as math.
 */
export function findMath(text: string, excluded: readonly { from: number; to: number }[] = []): MathSpan[] {
  const spans: MathSpan[] = [];
  const blocked = (from: number, to: number) =>
    excluded.some((range) => from < range.to && to > range.from) ||
    spans.some((span) => from < span.to && to > span.from);

  for (const match of text.matchAll(DISPLAY)) {
    const from = match.index;
    const to = from + match[0].length;
    const tex = texOf(match);
    if (tex && !blocked(from, to)) spans.push({ from, to, tex, display: true });
  }
  for (const match of text.matchAll(INLINE)) {
    const from = match.index;
    const to = from + match[0].length;
    const tex = texOf(match);
    if (tex && !blocked(from, to)) spans.push({ from, to, tex, display: false });
  }
  return spans.sort((a, b) => a.from - b.from);
}

/** Rendered math. TeX that does not parse shows KaTeX's own red error text, never throws. */
export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super();
  }

  override eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.display === this.display;
  }

  toDOM(): HTMLElement {
    const element = document.createElement(this.display ? "div" : "span");
    element.className = this.display ? "cm-math cm-math-display" : "cm-math";
    element.innerHTML = katex.renderToString(this.tex, {
      displayMode: this.display,
      throwOnError: false,
      output: "htmlAndMathml",
    });
    return element;
  }

  // A click on the formula lets CodeMirror place the cursor there, which
  // reveals the source for editing.
  override ignoreEvent(): boolean {
    return false;
  }
}
