import katex from "katex";
// KaTeX's chemistry extension: registers `\ce{…}` and `\pu{…}` with KaTeX once,
// for every renderer below, so `$\ce{2H2 + O2 -> 2H2O}$` is a reaction.
import "katex/contrib/mhchem";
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

/**
 * KaTeX's HTML for some TeX. Bad TeX comes back as KaTeX's own red error text
 * and never throws. The one place the app calls KaTeX, so the editor, tables
 * and the Flashcards widget all draw math, and chemistry, the same way. The
 * returned string is KaTeX's output only: it escapes the TeX it was given.
 */
export function renderMathHtml(tex: string, display: boolean): string {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "htmlAndMathml" });
}

/** A piece of plain text, or of math in it. */
export type TextPiece = { math: false; text: string } | { math: true; tex: string; display: boolean };

/**
 * Splits plain text, such as a Card's front or back, into prose and math, so a
 * caller can render the prose as text (escaped by whatever draws it) and only
 * the math through KaTeX. Inline code is left as prose, as in a note.
 */
export function splitMath(text: string): TextPiece[] {
  const code = [...text.matchAll(/`[^`\n]*`/g)].map((match) => ({
    from: match.index,
    to: match.index + match[0].length,
  }));
  const pieces: TextPiece[] = [];
  let cursor = 0;
  for (const span of findMath(text, code)) {
    if (span.from > cursor) pieces.push({ math: false, text: text.slice(cursor, span.from) });
    pieces.push({ math: true, tex: span.tex, display: span.display });
    cursor = span.to;
  }
  if (cursor < text.length) pieces.push({ math: false, text: text.slice(cursor) });
  return pieces;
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
    element.innerHTML = renderMathHtml(this.tex, this.display);
    return element;
  }

  // A click on the formula lets CodeMirror place the cursor there, which
  // reveals the source for editing.
  override ignoreEvent(): boolean {
    return false;
  }
}
