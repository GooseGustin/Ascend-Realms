import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  StateEffect,
  StateField,
  type EditorState,
  type Line,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, showTooltip, type KeyBinding, type Tooltip } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import {
  BLOCK_ID_PATTERN,
  findClozeSpans,
  nextClozeNumber,
  parseCardLine,
  REVERSIBLE_SEPARATOR,
  SEPARATOR,
} from "@ascend/shared";
import { codeRanges, findHighlights, findWikilinks, LINE_PREFIX, overlaps, type TextSpan } from "./markup";
import { findMath } from "./math";

/**
 * The Card button: select text, press Card (or Mod+Alt+C), and the selection
 * becomes a Card (ADR-0034, issue #79).
 *
 * A small popover opens below the selection with two modes, Q/A first. Q/A is
 * the default whenever it is offered. Cloze wraps the selection in
 * `{{cN::…}}` in its own line, numbered one past the highest cloze already
 * there, and is offered only for a selection within one line. Q/A puts a
 * `[^cN]` marker just after the selection and appends the Card to the note's
 * footnotes area as `[^cN]: question :: answer` (`:::` when it should be asked
 * both ways), under a `---` rule the first time (ADR-0034, amendment: Q/A
 * Cards live in the footnotes area).
 *
 * Every line this writes is checked with the shared grammar's `parseCardLine`
 * before it is written, so the button can never make a line the indexer would
 * not count as the Card the user asked for. Nothing here parses Card syntax
 * itself. No block id is written: the first Review adds it (ADR-0034).
 *
 * The edit is one ordinary editor transaction, so Ctrl+Z takes it back in one
 * step and the note saves as it would after any typing. The edit inserts text
 * only at the marker and just after the last non-blank line, so a note's line
 * endings, byte-order mark and final-newline state are never touched.
 */

/** The two kinds of Card the popover makes. */
export type CardMode = "cloze" | "qa";

/** A selection being made into a Card, while the popover is open. */
export interface CardDraft {
  from: number;
  to: number;
  /** Cloze is offered only for a selection within one line, since a Card is one line. */
  modes: readonly CardMode[];
}

/** What making a Card would do: the transaction to dispatch, or why it cannot. */
export type CardEdit = { ok: true; spec: TransactionSpec } | { ok: false; error: string };

/** The selection, as a range of the document. */
export interface TextRange {
  from: number;
  to: number;
}

/** A footnote definition's opening `[^id]:`. */
const FOOTNOTE_DEFINITION = /^\[\^[^\]\s]+\]:/;
/** A line indented under a footnote definition, which continues it. */
const CONTINUATION = /^(?: {2,}|\t)\S/;
/** A `[^cN]` Card marker or definition label, anywhere in a note. */
const CARD_MARKER = /\[\^c(\d+)\]/g;
/** Any `[^id]` footnote marker. */
const ANY_MARKER = /\[\^[^\]\s]+\]/g;

/** The syntax-tree nodes at `pos` and above it, innermost first. */
function nodeNamesAt(state: EditorState, pos: number): string[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const names: string[] = [];
  for (let node: SyntaxNode | null = tree.resolveInner(pos, 1); node; node = node.parent) names.push(node.name);
  return names;
}

/**
 * Whether a line is a table row. The parser knows a table once it has its
 * delimiter row; a line opening with `|` is treated as one too, since a row
 * being typed has no delimiter yet and a Card would swallow the whole row.
 */
function isTableRow(state: EditorState, line: Line): boolean {
  return /^[ \t]*(?:>[ \t]?)*\|/.test(line.text) || nodeNamesAt(state, line.from).includes("Table");
}

/**
 * Whether `from`..`to` cuts through `span` rather than missing it or taking all
 * of it. `inside` widens the allowed case to a selection wholly within the
 * span's inner text, `inside` characters in from each end.
 */
function cuts(span: TextSpan, from: number, to: number, inside?: number): boolean {
  if (to <= span.from || from >= span.to) return false;
  if (from <= span.from && to >= span.to) return false;
  if (inside !== undefined && from >= span.from + inside && to <= span.to - inside) return false;
  return true;
}

/**
 * The last line a selection covers. A selection that ends at the very start
 * of a line, as a triple-click selection does, has not reached into it.
 */
function lastLineOf(state: EditorState, range: TextRange) {
  const end = state.doc.lineAt(range.to);
  return range.to > range.from && range.to === end.from && end.number > 1
    ? state.doc.line(end.number - 1)
    : end;
}

/** One line of text from a selection: Cards are single lines, so line breaks become spaces. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The modes a selection can be made into: Q/A always, then Cloze when the
 * selection is within one line. Q/A comes first because it is the default.
 */
export function cardModes(state: EditorState, range: TextRange): CardMode[] {
  const first = state.doc.lineAt(range.from).number;
  return first === lastLineOf(state, range).number ? ["qa", "cloze"] : ["qa"];
}

/** The mode the popover opens in: Q/A whenever it is offered, else the first mode. */
export function defaultCardMode(modes: readonly CardMode[]): CardMode {
  return modes.includes("qa") ? "qa" : (modes[0] ?? "qa");
}

/** The number a new Card marker takes: one past the highest `[^cN]` anywhere in the note. */
export function nextCardNumber(text: string): number {
  let highest = 0;
  for (const match of text.matchAll(CARD_MARKER)) highest = Math.max(highest, Number(match[1]));
  return highest + 1;
}

/**
 * Where the next footnote definition goes: the end of the last non-blank line,
 * and whether that line closes a footnotes area (a definition, or lines
 * indented under one) so the new definition joins it instead of opening one.
 */
function footnotesTail(state: EditorState): { at: number; inArea: boolean } | undefined {
  let number = state.doc.lines;
  while (number >= 1 && state.doc.line(number).text.trim() === "") number -= 1;
  if (number < 1) return undefined;
  const last = state.doc.line(number);
  let top = number;
  while (top > 1 && CONTINUATION.test(state.doc.line(top).text)) top -= 1;
  return { at: last.to, inArea: FOOTNOTE_DEFINITION.test(state.doc.line(top).text) };
}

/** Whether `pos` falls strictly inside a syntax node with one of these names. */
function insideNode(state: EditorState, pos: number, names: readonly string[]): boolean {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  let found = false;
  tree.iterate({
    from: pos,
    to: pos,
    enter: (node) => {
      if (names.includes(node.name) && node.from < pos && pos < node.to) found = true;
    },
  });
  return found;
}

/**
 * How Q/A starts out from the selection. The selection is the answer, and the
 * question is left for the user, unless it already reads as a question by
 * ending in `?`: then it is the question and the answer is left to write.
 */
export function questionAnswerDefaults(selected: string): {
  question: string;
  answer: string;
  focus: "question" | "answer";
} {
  const text = oneLine(selected);
  return text.endsWith("?")
    ? { question: text, answer: "", focus: "answer" }
    : { question: "", answer: text, focus: "question" };
}

/**
 * How a Card edit marks its transaction. Its own user event keeps it apart
 * from the `input.type` the editor joins into one undo step, and isolating its
 * history means typing straight after it starts a new step: one Ctrl+Z takes
 * back the typing, the next the Card, never both at once.
 */
const cardEvent = { userEvent: "input.card", annotations: isolateHistory.of("full") } as const;

/**
 * Wraps the selection in the next free cloze on its line, `{{cN::selection}}`,
 * or `{{cN::selection::hint}}` with a hint. Spaces at the selection's edges stay
 * outside the braces, as they do for a highlight.
 */
export function clozeEdit(state: EditorState, range: TextRange, hint = ""): CardEdit {
  const line = state.doc.lineAt(range.from);
  if (lastLineOf(state, range).number !== line.number) {
    return { ok: false, error: "A cloze stays on one line. Use Q/A for a longer selection." };
  }
  if (isTableRow(state, line)) {
    return { ok: false, error: "A table row cannot hold a cloze: the Card would be the whole row." };
  }
  // A whole-line selection takes in the line's list, task, quote or heading
  // marker, and a trailing block id. Neither is text to hide: wrapping the
  // marker would unmake the list item (and hide a heading's `#` from the
  // heading check), and wrapping the id would break the Card's identity.
  const textFrom = line.from + (LINE_PREFIX.exec(line.text)?.[0].length ?? 0);
  const blockId = BLOCK_ID_PATTERN.exec(line.text);
  const textTo = blockId ? line.from + blockId.index : line.to;
  const selectedFrom = Math.max(range.from, textFrom);
  const selectedTo = Math.min(range.to, textTo);
  const selected = selectedTo > selectedFrom ? state.sliceDoc(selectedFrom, selectedTo) : "";
  const answer = selected.trim();
  if (!answer) return { ok: false, error: "Select the words to hide." };
  const from = selectedFrom + (selected.length - selected.trimStart().length);
  const end = from + answer.length;

  const code = codeRanges(state);
  if (overlaps(code, from, end)) return { ok: false, error: "Code is never a Card." };
  if (answer.includes("}}") || answer.includes(SEPARATOR)) {
    return { ok: false, error: "A cloze cannot hide text holding `}}` or `::`." };
  }
  const cleanHint = hint.trim();
  if (cleanHint.includes("}}")) return { ok: false, error: "A hint cannot hold `}}`." };
  const markupError = cutMarkup(state, line, from, end, code);
  if (markupError) return { ok: false, error: markupError };
  const start = from - line.from;
  const stop = end - line.from;
  if (findClozeSpans(line.text).some((span) => start < span.to && stop > span.from)) {
    return { ok: false, error: "That text is already part of a cloze." };
  }

  const number = nextClozeNumber(line.text);
  const cloze = `{{c${number}::${answer}${cleanHint ? `${SEPARATOR}${cleanHint}` : ""}}}`;
  const written = line.text.slice(0, start) + cloze + line.text.slice(stop);
  // The grammar must read back exactly what was entered. A `}` or `:` at the
  // edge of the answer or hint runs into the cloze's own `}}` or `::`, so
  // `\mathbb{R}` would come back as `\mathbb{R` with a stray brace after it.
  const readBack = findClozeSpans(written).find((span) => span.from === start);
  if (
    !readBack ||
    readBack.number !== number ||
    readBack.to !== start + cloze.length ||
    readBack.answer !== answer ||
    (readBack.hint ?? "") !== cleanHint
  ) {
    return {
      ok: false,
      error:
        "A `}` or `:` at the edge of the answer or hint would run into the cloze's own braces. Select a little more or less, or change the hint.",
    };
  }
  if (!parseCardLine(written).cards.some((card) => card.side === `c${number}`)) {
    return { ok: false, error: "This line cannot hold a Card. A heading never does." };
  }
  return {
    ok: true,
    spec: {
      changes: { from, to: end, insert: cloze },
      selection: EditorSelection.cursor(from + cloze.length),
      ...cardEvent,
    },
  };
}

/**
 * Why a cloze over `from`..`end` would break the inline markup around it, or
 * undefined when it would not. A cloze may sit inside a highlight's text or
 * take a whole highlight, math span or link, but never cut one in two: half a
 * `==highlight==` stops being one, and braces inside TeX or a link target
 * break the math or the link.
 */
function cutMarkup(
  state: EditorState,
  line: Line,
  from: number,
  end: number,
  code: readonly TextSpan[],
): string | undefined {
  const inDoc = (span: TextSpan) => ({ from: line.from + span.from, to: line.from + span.to });
  const lineCode = code.map((span) => ({ from: span.from - line.from, to: span.to - line.from }));
  if (findHighlights(line.text, lineCode).some((span) => cuts(inDoc(span), from, end, 2))) {
    return "The selection cuts through a highlight. Select inside its text, or all of it.";
  }
  if (findMath(state.doc.toString(), code).some((span) => cuts(span, from, end))) {
    return "A cloze cannot go inside math. Select the whole of it, or none.";
  }
  if (findWikilinks(line.text, lineCode).some((span) => cuts(inDoc(span), from, end))) {
    return "A cloze cannot go inside a link. Select the whole of it, or none.";
  }
  return undefined;
}

/**
 * Makes a Q/A Card as a footnote definition. A `[^cN]` marker goes right after
 * the selection (at the end of the line's text when the selection reaches it,
 * before any block id), and `[^cN]: question :: answer`, or `:::` when
 * `reversed`, is appended to the footnotes area at the end of the note. With no
 * such area, a `---` rule opens one, a blank line either side. Both changes
 * are one transaction.
 *
 * The marker is refused where it would break markup: in code, math, a link, a
 * table, a heading, a cloze, another footnote marker, or a footnote definition.
 */
export function questionAnswerEdit(
  state: EditorState,
  range: TextRange,
  question: string,
  answer: string,
  reversed: boolean,
): CardEdit {
  const front = oneLine(question);
  const back = oneLine(answer);
  if (!front || !back) return { ok: false, error: "Write both a question and an answer." };

  const line = lastLineOf(state, range);
  const code = codeRanges(state);
  if (code.some((span) => span.block && span.from <= line.from && line.from < span.to)) {
    return { ok: false, error: "Code is never a Card." };
  }
  if (isTableRow(state, line)) {
    return { ok: false, error: "A Card cannot go inside a table. Select text outside it." };
  }
  const names = nodeNamesAt(state, line.from);
  if (
    /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line.text) ||
    names.some((name) => name.startsWith("ATXHeading") || name.startsWith("SetextHeading"))
  ) {
    return {
      ok: false,
      error: "A Card marker cannot go in a heading: it would show in the outline. Select text under it.",
    };
  }
  if (FOOTNOTE_DEFINITION.test(line.text)) {
    return { ok: false, error: "Select text in the note itself, not in a footnote." };
  }

  // The marker goes after the selection, but never into the line's trailing
  // block id, which must stay the last thing on the line.
  const blockId = BLOCK_ID_PATTERN.exec(line.text);
  const textFrom = line.from + (LINE_PREFIX.exec(line.text)?.[0].length ?? 0);
  let textTo = blockId ? line.from + blockId.index : line.to;
  while (textTo > textFrom && /\s/.test(state.sliceDoc(textTo - 1, textTo))) textTo -= 1;
  let selectedTo = Math.min(range.to, line.to);
  while (selectedTo > range.from && /\s/.test(state.sliceDoc(selectedTo - 1, selectedTo))) selectedTo -= 1;
  const at = Math.max(textFrom, selectedTo >= textTo ? textTo : selectedTo);

  const here = at - line.from;
  const refuse = (error: string): CardEdit => ({ ok: false, error });
  if (code.some((span) => span.from < at && at < span.to)) return refuse("Code is never a Card.");
  if (findMath(state.doc.toString(), code).some((span) => span.from < at && at < span.to)) {
    return refuse("A Card marker cannot go inside math. Select the whole of it, or text beside it.");
  }
  if (
    findWikilinks(line.text).some((span) => span.from < here && here < span.to) ||
    insideNode(state, at, ["Link", "Image", "URL", "Autolink"])
  ) {
    return refuse("A Card marker cannot go inside a link. Select the whole of it, or text beside it.");
  }
  if (
    findClozeSpans(line.text).some((span) => span.from < here && here < span.to) ||
    [...line.text.matchAll(ANY_MARKER)].some((m) => m.index < here && here < m.index + m[0].length)
  ) {
    return refuse("The selection ends inside a cloze or a footnote marker. Select a little more or less.");
  }

  const tail = footnotesTail(state);
  if (!tail) return refuse("The note is empty.");
  const id = `c${nextCardNumber(state.doc.toString())}`;
  const separator = reversed ? REVERSIBLE_SEPARATOR : SEPARATOR;
  const definition = `[^${id}]: ${front} ${separator} ${back}`;
  const parsed = parseCardLine(definition);
  const intended =
    parsed.footnoteId === id &&
    parsed.cards.length === (reversed ? 2 : 1) &&
    parsed.cards[0]?.side === "fwd" &&
    parsed.cards[0].front === front &&
    parsed.cards[0].back === back;
  if (!intended) {
    return refuse("The question or answer holds Card syntax of its own: a spaced `::` or a cloze.");
  }

  const marker = `[^${id}]`;
  // Inserted text is split on the editor's own line separator, so a CRLF note needs CRLF here.
  const nl = state.lineBreak;
  // Both inserts are at positions of the original document, listed in order, so
  // when the marker ends the last line the definition still follows it.
  return {
    ok: true,
    spec: {
      changes: [
        { from: at, insert: marker },
        { from: tail.at, insert: tail.inArea ? `${nl}${definition}` : `${nl}${nl}---${nl}${nl}${definition}` },
      ],
      selection: EditorSelection.cursor(at + marker.length),
      ...cardEvent,
    },
  };
}

const openDraft = StateEffect.define<CardDraft>();
const closeDraft = StateEffect.define<null>();

/**
 * The selection being made into a Card, or null. Any edit or selection change
 * from elsewhere drops it, so the popover never acts on a range that has
 * moved under it.
 */
export const cardDraft = StateField.define<CardDraft | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(openDraft)) return effect.value;
      if (effect.is(closeDraft)) return null;
    }
    if (value && (transaction.docChanged || transaction.selection !== undefined)) return null;
    return value;
  },
  provide: (field) => showTooltip.from(field, (draft) => (draft ? popoverTooltip(draft) : null)),
});

/**
 * Opens the Card popover on the selection. False with nothing selected, so the
 * key falls through.
 */
export function openCardPopover(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  // A Card is stamped into the note, so a locked note opens no popover for one.
  if (state.readOnly || range.empty || state.selection.ranges.length > 1) return false;
  view.dispatch({
    effects: openDraft.of({ from: range.from, to: range.to, modes: cardModes(state, range) }),
  });
  return true;
}

/**
 * The Card shortcut, Mod+Alt+C, beside Mod+Alt+F for a footnote. Mod+Shift+C
 * would have been the obvious pair for Mod+Shift+H, but Chrome and Edge take it
 * for the element picker before the page sees it.
 */
export const cardKey: KeyBinding = { key: "Mod-Alt-c", run: openCardPopover };

/** Closes the popover and gives the editor its focus back. */
function cancel(view: EditorView): void {
  view.dispatch({ effects: closeDraft.of(null) });
  view.focus();
}

function field(labelText: string, input: HTMLInputElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "cm-card-field";
  const caption = document.createElement("span");
  caption.textContent = labelText;
  label.append(caption, input);
  return label;
}

function textInput(name: string, value = ""): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.name = name;
  input.value = value;
  input.spellcheck = true;
  return input;
}

function popoverTooltip(draft: CardDraft): Tooltip {
  return {
    // Below the selection's end, so the popover covers neither the selected
    // text nor the line it ends on.
    pos: draft.to,
    above: false,
    arrow: false,
    create: (view) => {
      const selected = view.state.sliceDoc(draft.from, draft.to);
      const defaults = questionAnswerDefaults(selected);
      let mode: CardMode = defaultCardMode(draft.modes);

      const dom = document.createElement("div");
      dom.className = "cm-card-popover";
      dom.setAttribute("role", "dialog");
      dom.setAttribute("aria-label", "Make a Card");

      const modeBar = document.createElement("div");
      modeBar.className = "cm-card-modes";
      modeBar.setAttribute("role", "group");
      modeBar.setAttribute("aria-label", "Card type");
      const modeButtons = new Map<CardMode, HTMLButtonElement>();
      for (const [value, label] of [["qa", "Q/A"], ["cloze", "Cloze"]] as const) {
        if (!draft.modes.includes(value)) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.dataset.mode = value;
        // On mousedown, so focus stays in the field being typed into.
        button.addEventListener("mousedown", (event) => {
          event.preventDefault();
          setMode(value);
        });
        modeButtons.set(value, button);
        modeBar.append(button);
      }

      const hint = textInput("hint");
      hint.placeholder = "Optional";
      const clozeSection = document.createElement("div");
      clozeSection.className = "cm-card-section";
      clozeSection.append(field("Hint", hint));

      const question = textInput("question", defaults.question);
      const answer = textInput("answer", defaults.answer);
      const reversed = document.createElement("input");
      reversed.type = "checkbox";
      reversed.name = "reversed";
      const reversedLabel = document.createElement("label");
      reversedLabel.className = "cm-card-check";
      reversedLabel.append(reversed, " Reversed too");
      const qaSection = document.createElement("div");
      qaSection.className = "cm-card-section";
      qaSection.append(field("Question", question), field("Answer", answer), reversedLabel);

      const error = document.createElement("p");
      error.className = "cm-card-error";
      error.setAttribute("role", "alert");

      const actions = document.createElement("div");
      actions.className = "cm-card-actions";
      const create = document.createElement("button");
      create.type = "button";
      create.className = "cm-card-create";
      create.textContent = "Create";
      create.title = "Create the Card (Enter)";
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.textContent = "Cancel";
      dismiss.title = "Cancel (Esc)";
      actions.append(dismiss, create);

      dom.append(modeBar, clozeSection, qaSection, error, actions);

      function focusField(): void {
        const target = mode === "cloze" ? hint : defaults.focus === "answer" ? answer : question;
        target.focus();
      }

      function setMode(next: CardMode): void {
        mode = next;
        for (const [value, button] of modeButtons) button.setAttribute("aria-pressed", String(value === mode));
        clozeSection.hidden = mode !== "cloze";
        qaSection.hidden = mode !== "qa";
        error.textContent = "";
        focusField();
      }

      function submit(): void {
        // The note may have been locked while the popover was open.
        if (view.state.readOnly) {
          error.textContent = "This note is locked.";
          return;
        }
        const range = { from: draft.from, to: draft.to };
        const edit =
          mode === "cloze"
            ? clozeEdit(view.state, range, hint.value)
            : questionAnswerEdit(view.state, range, question.value, answer.value, reversed.checked);
        if (!edit.ok) {
          error.textContent = edit.error;
          return;
        }
        view.dispatch(edit.spec, { effects: closeDraft.of(null) });
        view.focus();
      }

      create.addEventListener("mousedown", (event) => {
        event.preventDefault();
        submit();
      });
      dismiss.addEventListener("mousedown", (event) => {
        event.preventDefault();
        cancel(view);
      });
      dom.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          submit();
        } else if (event.key === "Escape") {
          // Kept from the workspace's own Escape, which would close the Right Panel too.
          event.preventDefault();
          event.stopPropagation();
          cancel(view);
        }
      });

      setMode(mode);
      // `setMode` focused a field before the popover was in the page; focus it again once it is.
      return { dom, mount: focusField };
    },
  };
}
