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
 * A small popover opens below the selection with two modes. Cloze wraps the
 * selection in `{{cN::…}}` in its own line, numbered one past the highest
 * cloze already there. Q/A writes a new `question :: answer` line below the
 * selection's line, `:::` when it should be asked both ways.
 *
 * Every line this writes is checked with the shared grammar's `parseCardLine`
 * before it is written, so the button can never make a line the indexer would
 * not count as the Card the user asked for. Nothing here parses Card syntax
 * itself. No block id is written: the first Review adds it (ADR-0034).
 *
 * The edit is one ordinary editor transaction, so Ctrl+Z takes it back in one
 * step and the note saves as it would after any typing.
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

/**
 * What a new Q/A line repeats from the selection's line so it sits beside it:
 * indentation and quote markers (group 1), then a bullet (group 2) or a number
 * (group 3). A bullet is copied; a number becomes spaces to the item's content
 * column, so the line continues the numbered item instead of needing a
 * renumber. Never a checkbox, which would make the Card a Task too.
 */
const SIBLING_PREFIX = /^([ \t]*(?:>[ \t]?)*)(?:([-*+][ \t]+)(?=\S)|(\d{1,9}[.)][ \t]+)(?=\S))?/;

/**
 * A question that opens with Markdown structure: a heading, a quote, or a list
 * marker. Written at the start of a line, Markdown would read it as that
 * structure and the Card grammar would strip or refuse it.
 */
const STRUCTURE_START = /^(?:#{1,6}(?:[ \t]|$)|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

/** A checkbox, which after a copied bullet would make the new line a Task. */
const CHECKBOX_START = /^\[.\](?:[ \t]|$)/;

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

/** The modes a selection can be made into: Q/A only when it spans lines. */
export function cardModes(state: EditorState, range: TextRange): CardMode[] {
  const first = state.doc.lineAt(range.from).number;
  return first === lastLineOf(state, range).number ? ["cloze", "qa"] : ["qa"];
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
 * Writes `question :: answer`, or `question ::: answer` when `reversed`, as a
 * new line below the selection's last line, beside it in any list or quote.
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
  if (codeRanges(state).some((span) => span.block && span.from <= line.from && line.from < span.to)) {
    return { ok: false, error: "Code is never a Card." };
  }
  if (isTableRow(state, line)) {
    return { ok: false, error: "A Card cannot go inside a table. Select text outside it." };
  }

  const sibling = SIBLING_PREFIX.exec(line.text);
  const bullet = sibling?.[2];
  const number = sibling?.[3];
  const prefix = (sibling?.[1] ?? "") + (bullet ?? (number ? " ".repeat(number.length) : ""));
  if (STRUCTURE_START.test(front) || (bullet && CHECKBOX_START.test(front))) {
    return {
      ok: false,
      error:
        "The question cannot start with `#`, `>`, a list marker or a checkbox: Markdown would read it as a heading, quote, list or Task.",
    };
  }
  const separator = reversed ? REVERSIBLE_SEPARATOR : SEPARATOR;
  const written = `${prefix}${front} ${separator} ${back}`;
  const cards = parseCardLine(written).cards;
  const intended =
    cards.length === (reversed ? 2 : 1) &&
    cards[0]?.side === "fwd" &&
    cards[0].front === front &&
    cards[0].back === back;
  if (!intended) {
    return {
      ok: false,
      error: "The question or answer holds Card syntax of its own: a spaced `::` or a cloze.",
    };
  }
  const insert = `\n${written}`;
  const changes = { from: line.to, insert };
  // A line placed above a `---` or `===` underline joins the setext heading it
  // makes, and a heading is never a Card. The result is parsed to be sure,
  // since whether the underline counts depends on the list or quote around it.
  const after = state.update({ changes }).state;
  if (nodeNamesAt(after, line.to + 1 + prefix.length).some((name) => name.startsWith("SetextHeading"))) {
    return {
      ok: false,
      error:
        "The next line underlines this one as a heading, so a Card here would join the heading. Add a blank line after this line first.",
    };
  }
  return {
    ok: true,
    spec: {
      changes,
      selection: EditorSelection.cursor(line.to + insert.length),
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
  if (range.empty || state.selection.ranges.length > 1) return false;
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
    // Below the selection's end, where a Q/A line will appear, so the popover
    // covers neither the selected text nor the line above it.
    pos: draft.to,
    above: false,
    arrow: false,
    create: (view) => {
      const selected = view.state.sliceDoc(draft.from, draft.to);
      const defaults = questionAnswerDefaults(selected);
      let mode: CardMode = draft.modes[0] ?? "qa";

      const dom = document.createElement("div");
      dom.className = "cm-card-popover";
      dom.setAttribute("role", "dialog");
      dom.setAttribute("aria-label", "Make a Card");

      const modeBar = document.createElement("div");
      modeBar.className = "cm-card-modes";
      modeBar.setAttribute("role", "group");
      modeBar.setAttribute("aria-label", "Card type");
      const modeButtons = new Map<CardMode, HTMLButtonElement>();
      for (const [value, label] of [["cloze", "Cloze"], ["qa", "Q/A"]] as const) {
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
