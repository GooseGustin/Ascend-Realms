import { syntaxTree, ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, showTooltip, WidgetType, type Tooltip } from "@codemirror/view";
import { cardDraft, openCardPopover } from "./cardButton";

/**
 * Highlights and footnotes: the two ways of marking up a note while studying.
 *
 * Both are plain Markdown that Obsidian reads too. A highlight is `==text==`.
 * A footnote is a `[^1]` marker in the text and a `[^1]: note` definition
 * line, kept together at the end of the note. Nothing is stored anywhere but
 * the note, so the Highlights panel reads them back from the editor, the way
 * the outline reads headings.
 *
 * The Markdown grammar parses neither, so both are found by scanning the
 * text. Code is excluded by the caller, so `a == b` in a snippet stays code.
 */

type Range = { from: number; to: number };

/** One `==highlight==`. `from`/`to` include the markers; the text sits between them. */
export interface Highlight {
  from: number;
  to: number;
  text: string;
}

/** A `[^id]` marker in the text. */
export interface FootnoteRef {
  from: number;
  to: number;
  id: string;
}

/** A `[^id]: text` definition, with any indented lines that continue it. */
export interface FootnoteDef {
  from: number;
  to: number;
  /** Where the `[^id]:` marker and the space after it end. */
  markerTo: number;
  id: string;
  text: string;
}

/** One footnote as the panel lists it: numbered by first reference, then unreferenced definitions. */
export interface Footnote {
  id: string;
  number: number;
  text: string;
  /** The first marker in the text, if any. */
  refFrom: number | null;
  /** The definition line, if any. */
  defFrom: number | null;
}

// No space just inside either pair of `=`, and not part of a longer `===` run,
// so `a == b` and a `====` rule are not highlights.
const HIGHLIGHT = /(?<!=)==(?![\s=])([^\n]*?[^\s=])==(?!=)/g;
const DEFINITION = /^\[\^([^\]\s]+)\]:[ \t]?(.*)$/gm;
const REFERENCE = /\[\^([^\]\s]+)\]/g;

const overlaps = (ranges: readonly Range[], from: number, to: number) =>
  ranges.some((range) => from < range.to && to > range.from);

/** Fenced code, indented code and inline code: where nothing is markup. */
export function codeRanges(state: EditorState): Range[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const ranges: Range[] = [];
  tree.iterate({
    enter: (node) => {
      if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
        ranges.push({ from: node.from, to: node.to });
        return false;
      }
      return undefined;
    },
  });
  return ranges;
}

/** Every highlight in `text`, outside `excluded`. */
export function findHighlights(text: string, excluded: readonly Range[] = []): Highlight[] {
  const found: Highlight[] = [];
  for (const match of text.matchAll(HIGHLIGHT)) {
    const from = match.index;
    const to = from + match[0].length;
    if (!overlaps(excluded, from, to)) found.push({ from, to, text: match[1] ?? "" });
  }
  return found;
}

/** Every footnote definition and marker in `text`, outside `excluded`. */
export function findFootnoteParts(
  text: string,
  excluded: readonly Range[] = [],
): { refs: FootnoteRef[]; defs: FootnoteDef[] } {
  const defs: FootnoteDef[] = [];
  for (const match of text.matchAll(DEFINITION)) {
    const from = match.index;
    if (overlaps(excluded, from, from + match[0].length)) continue;
    let to = from + match[0].length;
    const body = [match[2] ?? ""];
    // A definition continues on lines indented under it, as in Pandoc and Obsidian.
    for (const line of text.slice(to + 1).split("\n")) {
      if (!/^(?: {2,}|\t)\S/.test(line)) break;
      body.push(line.trim());
      to += line.length + 1;
    }
    const markerTo = from + match[0].length - (match[2] ?? "").length;
    defs.push({ from, to, markerTo, id: match[1] ?? "", text: body.join(" ").trim() });
  }
  const refs: FootnoteRef[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const from = match.index;
    const to = from + match[0].length;
    if (overlaps(excluded, from, to) || defs.some((def) => def.from === from)) continue;
    refs.push({ from, to, id: match[1] ?? "" });
  }
  return { refs, defs };
}

/**
 * The footnotes as a reader numbers them: by first reference, the way they
 * render, then any definition nothing refers to yet.
 */
export function listFootnotes(parts: { refs: FootnoteRef[]; defs: FootnoteDef[] }): Footnote[] {
  const order: string[] = [];
  for (const ref of parts.refs) if (!order.includes(ref.id)) order.push(ref.id);
  for (const def of parts.defs) if (!order.includes(def.id)) order.push(def.id);
  return order.map((id, index) => {
    const def = parts.defs.find((item) => item.id === id);
    return {
      id,
      number: index + 1,
      text: def?.text ?? "",
      refFrom: parts.refs.find((ref) => ref.id === id)?.from ?? null,
      defFrom: def?.from ?? null,
    };
  });
}

/** A footnote marker drawn as its superscript number; hovering shows the note. */
export class FootnoteRefWidget extends WidgetType {
  constructor(
    readonly number: number,
    readonly text: string,
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof FootnoteRefWidget && other.number === this.number && other.text === this.text;
  }

  override toDOM(): HTMLElement {
    const mark = document.createElement("sup");
    mark.className = "cm-footnote-ref";
    mark.textContent = String(this.number);
    mark.title = this.text || "This footnote has no text yet";
    return mark;
  }

  // A click places the cursor on the marker, which reveals `[^id]` to edit.
  override ignoreEvent(): boolean {
    return false;
  }
}

/** A definition's `[^id]:` drawn as its number, so the list at the end reads 1, 2, 3. */
export class FootnoteLabelWidget extends WidgetType {
  constructor(readonly number: number) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof FootnoteLabelWidget && other.number === this.number;
  }

  override toDOM(): HTMLElement {
    const label = document.createElement("span");
    label.className = "cm-footnote-label";
    label.textContent = `${this.number}.`;
    return label;
  }
}

// What starts a line before its text: indentation, quote markers, then a
// heading, a bullet or a numbered item, with an optional checkbox. A highlight
// wrapped around these would turn `- [ ] task` into `==- [ ] task==`, which is
// no longer a list item.
const LINE_PREFIX = /^[ \t]*(?:>[ \t]?)*(?:#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?)?/;

/**
 * Highlights the selection, or removes the highlight the selection or cursor
 * is in. Whitespace at the selection's edges stays outside the markers, since
 * `== text==` would not read as a highlight. False with nothing to act on, so
 * the key falls through.
 *
 * A highlight cannot cross a line break, in Obsidian or here, so a selection
 * over several lines is highlighted line by line, each after its list or
 * heading marker. When every line in it is already highlighted, the
 * highlights come off instead.
 */
export function toggleHighlight(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const code = codeRanges(state);
  const highlights = findHighlights(state.doc.toString(), code);
  const existing = highlights.find((item) => range.from >= item.from && range.to <= item.to);
  if (existing) {
    view.dispatch({
      changes: [
        { from: existing.from, to: existing.from + 2 },
        { from: existing.to - 2, to: existing.to },
      ],
      selection: EditorSelection.range(existing.from, existing.to - 4),
      userEvent: "input.format",
    });
    return true;
  }
  if (range.empty) return false;

  // The selected text of each line, past its prefix and without edge spaces.
  const segments: Range[] = [];
  const first = state.doc.lineAt(range.from).number;
  const last = state.doc.lineAt(range.to).number;
  for (let number = first; number <= last; number++) {
    const line = state.doc.line(number);
    const prefix = LINE_PREFIX.exec(line.text)?.[0].length ?? 0;
    const start = Math.max(range.from, line.from + prefix);
    const end = Math.min(range.to, line.to);
    if (end <= start) continue;
    const selected = state.sliceDoc(start, end);
    const from = start + (selected.length - selected.trimStart().length);
    const to = end - (selected.length - selected.trimEnd().length);
    if (to > from && !overlaps(code, from, to)) segments.push({ from, to });
  }
  if (segments.length === 0) return false;

  const covering = (segment: Range) =>
    highlights.find((item) => segment.from >= item.from && segment.to <= item.to);
  const covered = segments.map(covering);
  let changes: { from: number; to?: number; insert?: string }[];
  if (covered.every((item) => item !== undefined)) {
    const unique = [...new Set(covered)];
    changes = unique.flatMap((item) => [
      { from: item.from, to: item.from + 2 },
      { from: item.to - 2, to: item.to },
    ]);
  } else {
    // A line that only partly overlaps a highlight is left alone: nesting
    // `==` inside `==` would break both.
    changes = segments
      .filter((segment) => !highlights.some((item) => segment.from < item.to && segment.to > item.from))
      .flatMap((segment) => [
        { from: segment.from, insert: "==" },
        { from: segment.to, insert: "==" },
      ]);
  }
  if (changes.length === 0) return false;
  const set = state.changes(changes);
  view.dispatch({
    changes: set,
    selection: EditorSelection.range(set.mapPos(range.from, 1), set.mapPos(range.to, -1)),
    userEvent: "input.format",
  });
  return true;
}

/**
 * Adds a footnote after the selection or at the cursor: the next free number
 * as `[^n]` there, and `[^n]: ` at the end of the note, where the cursor goes
 * so the note can be typed at once.
 */
export function insertFootnote(view: EditorView): boolean {
  const { state } = view;
  const text = state.doc.toString();
  const { refs, defs } = findFootnoteParts(text, codeRanges(state));
  const used = [...refs, ...defs].map((part) => Number(part.id)).filter(Number.isFinite);
  const id = String(Math.max(0, ...used) + 1);
  const at = state.selection.main.to;
  const lastLine = state.doc.line(state.doc.lines).text;
  // Footnotes gather in one block at the end: a new one joins the block, or
  // starts it a blank line below the text.
  const lead = lastLine.trim() === "" ? "" : /^\[\^[^\]\s]+\]:/.test(lastLine) ? "\n" : "\n\n";
  const definition = `${lead}[^${id}]: `;
  const end = state.doc.length + `[^${id}]`.length + definition.length;
  view.dispatch({
    changes: [
      { from: at, insert: `[^${id}]` },
      { from: state.doc.length, insert: definition },
    ],
    selection: { anchor: end },
    effects: EditorView.scrollIntoView(end, { y: "center" }),
    userEvent: "input",
  });
  view.focus();
  return true;
}

/** The small bar above a selection: highlight it, footnote it, or make it a Card. */
function selectionTools(state: EditorState): readonly Tooltip[] {
  const range = state.selection.main;
  // While the Card popover is open, the bar would float over the same text.
  if (range.empty || state.selection.ranges.length > 1 || state.field(cardDraft)) return [];
  return [
    {
      pos: range.from,
      above: true,
      arrow: false,
      create: (view) => {
        const dom = document.createElement("div");
        dom.className = "cm-selection-tools";
        const button = (label: string, title: string, run: (view: EditorView) => boolean) => {
          const element = document.createElement("button");
          element.type = "button";
          element.textContent = label;
          element.title = title;
          // On mousedown, so the editor keeps its selection while acting on it.
          element.addEventListener("mousedown", (event) => {
            event.preventDefault();
            run(view);
          });
          dom.append(element);
        };
        button("Highlight", "Highlight (Ctrl+Shift+H)", toggleHighlight);
        button("Footnote", "Add a footnote (Ctrl+Alt+F)", insertFootnote);
        button("Card", "Make a Card from the selection (Ctrl+Alt+C)", openCardPopover);
        return { dom };
      },
    },
  ];
}

/**
 * The floating highlight, footnote and Card buttons over a selection, with
 * the Card popover the last one opens.
 */
export const selectionToolbar: Extension = [
  cardDraft,
  showTooltip.computeN(["selection", cardDraft], selectionTools),
];
