import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/**
 * Inline markup the editor's formatting commands must find and respect:
 * code, highlights and a line's leading structure.
 *
 * These live apart from `annotations.ts` so the Card button can use them while
 * the selection toolbar in `annotations.ts` uses the Card button, without the
 * two modules importing each other.
 */

/** A range of the document, or of one string. */
export type TextSpan = { from: number; to: number };

/** One `==highlight==`. `from`/`to` include the markers; the text sits between them. */
export interface Highlight {
  from: number;
  to: number;
  text: string;
}

// No space just inside either pair of `=`, and not part of a longer `===` run,
// so `a == b` and a `====` rule are not highlights.
const HIGHLIGHT = /(?<!=)==(?![\s=])([^\n]*?[^\s=])==(?!=)/g;

/**
 * What starts a line before its text: indentation, quote markers, then a
 * heading, a bullet or a numbered item, with an optional checkbox. Markup
 * wrapped around these would turn `- [ ] task` into `==- [ ] task==`, which is
 * no longer a list item.
 */
export const LINE_PREFIX = /^[ \t]*(?:>[ \t]?)*(?:#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?)?/;

/** Whether any of `ranges` overlaps `from`..`to`. */
export const overlaps = (ranges: readonly TextSpan[], from: number, to: number): boolean =>
  ranges.some((range) => from < range.to && to > range.from);

/** A stretch of code, and whether it is a whole block rather than a span inside a line. */
export interface CodeSpan extends TextSpan {
  block: boolean;
}

/** Fenced code, indented code and inline code: where nothing is markup. */
export function codeRanges(state: EditorState): CodeSpan[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const ranges: CodeSpan[] = [];
  tree.iterate({
    enter: (node) => {
      if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
        ranges.push({ from: node.from, to: node.to, block: node.name !== "InlineCode" });
        return false;
      }
      return undefined;
    },
  });
  return ranges;
}

/** Every highlight in `text`, outside `excluded`. */
export function findHighlights(text: string, excluded: readonly TextSpan[] = []): Highlight[] {
  const found: Highlight[] = [];
  for (const match of text.matchAll(HIGHLIGHT)) {
    const from = match.index;
    const to = from + match[0].length;
    if (!overlaps(excluded, from, to)) found.push({ from, to, text: match[1] ?? "" });
  }
  return found;
}

// Obsidian's `[[target]]`, `[[target|alias]]` and `![[embed]]`, on one line.
const WIKILINK = /!?\[\[[^\]\n]*\]\]/g;

/** Every wikilink or embed in `text`, outside `excluded`, markers included. */
export function findWikilinks(text: string, excluded: readonly TextSpan[] = []): TextSpan[] {
  const found: TextSpan[] = [];
  for (const match of text.matchAll(WIKILINK)) {
    const from = match.index;
    const to = from + match[0].length;
    if (!overlaps(excluded, from, to)) found.push({ from, to });
  }
  return found;
}
