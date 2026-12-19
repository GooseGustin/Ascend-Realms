import { afterEach, describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { findCards, parseCardLine } from "@ascend/shared";
import {
  cardDraft,
  cardKey,
  cardModes,
  clozeEdit,
  defaultCardMode,
  nextCardNumber,
  openCardPopover,
  questionAnswerDefaults,
  questionAnswerEdit,
} from "../src/cardButton";
import { selectionToolbar } from "../src/annotations";
import { buildPreview, ClozeWidget, type PreviewHandlers } from "../src/decorations";
import { SHORTCUTS } from "../src/shortcuts";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };
const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

function editor(doc: string, anchor: number, head = anchor): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [markdown({ base: markdownLanguage }), history(), selectionToolbar, keymap.of([cardKey])],
    }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  views.push(view);
  return view;
}

/** Selects `word` (its first occurrence) in a fresh editor. */
function selecting(doc: string, word: string): EditorView {
  const at = doc.indexOf(word);
  return editor(doc, at, at + word.length);
}

function apply(view: EditorView, edit: ReturnType<typeof clozeEdit>): void {
  if (!edit.ok) throw new Error(edit.error);
  view.dispatch(edit.spec);
}

describe("Cloze mode", () => {
  test("wraps the selection as c1, a Card the shared grammar reads", () => {
    const view = selecting("The axillary nerve wraps the humerus", "axillary");
    apply(view, clozeEdit(view.state, view.state.selection.main));
    const line = view.state.doc.toString();
    expect(line).toBe("The {{c1::axillary}} nerve wraps the humerus");
    expect(parseCardLine(line).cards.map((card) => card.side)).toEqual(["c1"]);
  });

  test("continues the numbering on a line that already has c1", () => {
    const view = selecting("The {{c1::axillary}} nerve wraps the humerus", "humerus");
    apply(view, clozeEdit(view.state, view.state.selection.main));
    expect(view.state.doc.toString()).toBe("The {{c1::axillary}} nerve wraps the {{c2::humerus}}");
  });

  test("writes an optional hint, and leaves edge spaces outside the braces", () => {
    const doc = "Root value is C5 here";
    const view = editor(doc, doc.indexOf(" C5"), doc.indexOf("C5") + 3);
    apply(view, clozeEdit(view.state, view.state.selection.main, "  root "));
    expect(view.state.doc.toString()).toBe("Root value is {{c1::C5::root}} here");
  });

  test("undo restores the line exactly, in one step", () => {
    const doc = "- [ ] Learn the axillary nerve ^abc123";
    const view = selecting(doc, "axillary");
    apply(view, clozeEdit(view.state, view.state.selection.main));
    expect(view.state.doc.toString()).not.toBe(doc);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  test("refuses code, headings, existing clozes and text that would break the braces", () => {
    const code = selecting("Use `std::vector` here", "vector");
    expect(clozeEdit(code.state, code.state.selection.main).ok).toBe(false);
    const heading = selecting("# Upper limb", "limb");
    expect(clozeEdit(heading.state, heading.state.selection.main).ok).toBe(false);
    const inside = selecting("The {{c1::axillary}} nerve", "axillary");
    expect(clozeEdit(inside.state, inside.state.selection.main).ok).toBe(false);
    const braces = selecting("odd }} text", "}}");
    expect(clozeEdit(braces.state, braces.state.selection.main).ok).toBe(false);
  });
});

describe("review findings", () => {
  const whole = (doc: string, lineText = doc) => editor(doc, 0, lineText.length);

  test("1: a whole-line selection keeps the list, task and quote prefix; a heading stays refused", () => {
    for (const [doc, want] of [
      ["- axillary nerve", "- {{c1::axillary nerve}}"],
      ["- [ ] axillary nerve", "- [ ] {{c1::axillary nerve}}"],
      ["> axillary nerve", "> {{c1::axillary nerve}}"],
    ] as const) {
      const view = whole(doc);
      apply(view, clozeEdit(view.state, view.state.selection.main));
      expect(view.state.doc.toString()).toBe(want);
    }
    const heading = whole("## Upper limb");
    expect(clozeEdit(heading.state, heading.state.selection.main).ok).toBe(false);
  });

  test("2: refuses an answer or hint that would not read back as entered", () => {
    const math = selecting("the set \\mathbb{R} of reals", "\\mathbb{R}");
    expect(clozeEdit(math.state, math.state.selection.main).ok).toBe(false);
    // An answer ending in `:` reads back fine on its own, but with a hint its
    // `:` joins the `::` and moves into the hint.
    const colon = selecting("Note: here", "Note:");
    expect(clozeEdit(colon.state, colon.state.selection.main).ok).toBe(true);
    expect(clozeEdit(colon.state, colon.state.selection.main, "label").ok).toBe(false);
    const hint = selecting("plain word", "word");
    expect(clozeEdit(hint.state, hint.state.selection.main, "odd}").ok).toBe(false);
  });

  test("3: a trailing block id stays outside the cloze", () => {
    const doc = "the axillary nerve ^abc123";
    const view = whole(doc);
    apply(view, clozeEdit(view.state, view.state.selection.main));
    expect(view.state.doc.toString()).toBe("{{c1::the axillary nerve}} ^abc123");
  });

  test("4: refuses a cloze cutting through a highlight, math, a link or a table row", () => {
    const cases: [string, number, number][] = [
      ["a ==key idea== b", 0, 7],
      ["see $x^2$ here", 4, 7],
      ["go [[Some note]] now", 5, 9],
      ["| cell one | two |", 2, 10],
    ];
    for (const [doc, from, to] of cases) {
      const view = editor(doc, from, to);
      expect(clozeEdit(view.state, view.state.selection.main).ok).toBe(false);
    }
    const inside = selecting("a ==key idea== b", "key");
    expect(clozeEdit(inside.state, inside.state.selection.main).ok).toBe(true);
    const wholeLink = selecting("go [[Some note]] now", "[[Some note]]");
    expect(clozeEdit(wholeLink.state, wholeLink.state.selection.main).ok).toBe(true);
    const wholeMath = selecting("see $x^2$ here", "$x^2$");
    expect(clozeEdit(wholeMath.state, wholeMath.state.selection.main).ok).toBe(true);
  });

  test("5: Q/A refuses a table row and a heading, and a numbered item keeps its number", () => {
    const table = selecting("| a | b |\n| - | - |\n| x | y |", "x");
    expect(questionAnswerEdit(table.state, table.state.selection.main, "Q", "A", false).ok).toBe(false);
    const heading = selecting("# Upper limb\nbody", "limb");
    expect(questionAnswerEdit(heading.state, heading.state.selection.main, "Q", "A", false).ok).toBe(false);
    const setext = selecting("Title text\n---\nbody", "Title");
    expect(questionAnswerEdit(setext.state, setext.state.selection.main, "Q", "A", false).ok).toBe(false);
    const ordered = selecting("1. Paris is the capital\n2. next", "Paris");
    apply(ordered, questionAnswerEdit(ordered.state, ordered.state.selection.main, "Capital?", "Paris", false));
    expect(ordered.state.doc.toString()).toBe(
      "1. Paris[^c1] is the capital\n2. next\n\n---\n\n[^c1]: Capital? :: Paris",
    );
  });

  test("6: a question may open with Markdown structure, since it follows `[^cN]: `", () => {
    const view = selecting("text", "text");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "# what", "text", false));
    expect(view.state.doc.line(5).text).toBe("[^c1]: # what :: text");
    expect(parseCardLine(view.state.doc.line(5).text).cards[0]?.front).toBe("# what");
  });

  test("7: one undo after immediate typing keeps the Card edit apart", () => {
    const view = selecting("The axillary nerve", "axillary");
    apply(view, clozeEdit(view.state, view.state.selection.main));
    const carded = view.state.doc.toString();
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: "x" }, userEvent: "input.type" });
    undo(view);
    expect(view.state.doc.toString()).toBe(carded);
  });
});

describe("Q/A mode", () => {
  /** The whole document as saved, with the editor's line breaks. */
  const text = (view: EditorView) => view.state.doc.toString();

  test("the selection fills the answer; a selection ending in ? fills the question", () => {
    expect(questionAnswerDefaults("Paris")).toEqual({ question: "", answer: "Paris", focus: "question" });
    expect(questionAnswerDefaults("What is the capital\nof France?")).toEqual({
      question: "What is the capital of France?",
      answer: "",
      focus: "answer",
    });
  });

  test("Q/A is the default whenever it is offered, with Cloze second", () => {
    const view = editor("one\ntwo", 0, 7);
    expect(cardModes(view.state, { from: 0, to: 3 })).toEqual(["qa", "cloze"]);
    expect(cardModes(view.state, view.state.selection.main)).toEqual(["qa"]);
    expect(defaultCardMode(["qa", "cloze"])).toBe("qa");
    expect(defaultCardMode(["cloze"])).toBe("cloze");
  });

  test("a marker after the selection, and a rule plus the definition at the end", () => {
    const doc = "France's capital is Paris. It is big.\nnext";
    const view = selecting(doc, "Paris");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "Capital of France?", "Paris", false));
    expect(text(view)).toBe(
      "France's capital is Paris[^c1]. It is big.\nnext\n\n---\n\n[^c1]: Capital of France? :: Paris",
    );
    // The cursor sits just after the marker.
    expect(view.state.selection.main.head).toBe(doc.indexOf("Paris") + "Paris[^c1]".length);
  });

  test("a whole-line selection puts the marker at the end of the line, before a block id", () => {
    const view = editor("- the heart pumps blood ^abc123\nlater", 0, "- the heart pumps blood ^abc123".length);
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "What pumps blood?", "the heart", true));
    expect(text(view)).toBe(
      "- the heart pumps blood[^c1] ^abc123\nlater\n\n---\n\n[^c1]: What pumps blood? ::: the heart",
    );
  });

  test("appends to an existing footnotes area without a second rule, numbering past c-ids only", () => {
    const doc = "alpha beta\ngamma[^1]\n\n---\n\n[^1]: a plain note\n[^c4]: old :: card\n  continued";
    const view = selecting(doc, "alpha");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "Q?", "alpha", false));
    expect(text(view)).toBe(
      "alpha[^c5] beta\ngamma[^1]\n\n---\n\n[^1]: a plain note\n[^c4]: old :: card\n  continued\n[^c5]: Q? :: alpha",
    );
    expect(nextCardNumber("x[^1] [^c2] [^c9]")).toBe(10);
    expect(nextCardNumber("[^1]: numeric only")).toBe(1);
  });

  test("an existing numeric footnotes area with no rule is joined, not given a rule", () => {
    const doc = "word[^1]\n\n[^1]: note\n";
    const view = selecting(doc, "word");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "Q?", "word", false));
    expect(text(view)).toBe("word[^c1][^1]\n\n[^1]: note\n[^c1]: Q? :: word\n");
  });

  test("keeps a missing final newline missing, and a present one present", () => {
    const bare = selecting("one two", "two");
    apply(bare, questionAnswerEdit(bare.state, bare.state.selection.main, "Q?", "two", false));
    expect(text(bare)).toBe("one two[^c1]\n\n---\n\n[^c1]: Q? :: two");
    const newline = selecting("one two\n", "two");
    apply(newline, questionAnswerEdit(newline.state, newline.state.selection.main, "Q?", "two", false));
    expect(text(newline)).toBe("one two[^c1]\n\n---\n\n[^c1]: Q? :: two\n");
    const blanks = selecting("one two\n\n\n", "one");
    apply(blanks, questionAnswerEdit(blanks.state, blanks.state.selection.main, "Q?", "one", false));
    expect(text(blanks)).toBe("one[^c1] two\n\n---\n\n[^c1]: Q? :: one\n\n\n");
  });

  test("keeps CRLF line endings and the byte-order mark", () => {
    const doc = "\uFEFF# Title\r\nthe heart pumps\r\n";
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.single(doc.indexOf("heart"), doc.indexOf("heart") + 5),
        extensions: [markdown({ base: markdownLanguage }), EditorState.lineSeparator.of("\r\n")],
      }),
      parent: document.body,
    });
    views.push(view);
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "What pumps?", "heart", false));
    const saved = view.state.doc.sliceString(0, undefined, view.state.lineBreak);
    expect(saved).toBe(
      "\uFEFF# Title\r\nthe heart[^c1] pumps\r\n\r\n---\r\n\r\n[^c1]: What pumps? :: heart\r\n",
    );
  });

  test("is one transaction and one undo step", () => {
    const doc = "line one\nline two";
    const view = selecting(doc, "one");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "Which?", "one", false));
    expect(view.state.doc.toString()).not.toBe(doc);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  test("the result is a Card the shared grammar reads, with the marker as its passage", () => {
    const view = selecting("# Heart\nthe heart pumps", "heart pumps");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "What does it do?", "pumps", true));
    const lines = text(view).split("\n");
    const found = findCards(lines);
    expect(found.map((card) => [card.side, card.refLine, card.headings])).toEqual([
      ["fwd", 2, ["Heart"]],
      ["rev", 2, ["Heart"]],
    ]);
  });

  test("the marker is refused inside code, math, a link, a table, a heading or a footnote", () => {
    const attempt = (doc: string, word: string) => {
      const view = selecting(doc, word);
      return questionAnswerEdit(view.state, view.state.selection.main, "Q?", "A", false).ok;
    };
    // Selecting part of a code span or math puts the marker inside it.
    expect(attempt("use `std::vector` here", "std")).toBe(false);
    expect(attempt("```\ncode line\n```", "code")).toBe(false);
    expect(attempt("see $x^2 + y$ here", "x^2")).toBe(false);
    expect(attempt("see [the docs](https://example.com) now", "[the docs](https://example.com)")).toBe(true);
    expect(attempt("see [the docs](https://example.com) now", "the")).toBe(false);
    expect(attempt("go [[Some note]] now", "Some")).toBe(false);
    expect(attempt("| a | b |\n| - | - |\n| x | y |", "x")).toBe(false);
    expect(attempt("## Heading text", "Heading")).toBe(false);
    expect(attempt("body\n\n[^1]: a note", "note")).toBe(false);
    expect(attempt("a {{c1::cloze}} here", "clo")).toBe(false);
    // Beside the span, not inside it, is fine.
    expect(attempt("see $x^2$ here", "$x^2$")).toBe(true);
    expect(attempt("use `code` here", "use")).toBe(true);
  });

  test("a multi-line selection offers Q/A only, and its answer is one line", () => {
    const doc = "first part\nsecond part\nafter";
    const view = editor(doc, 0, "first part\nsecond part".length);
    const range = view.state.selection.main;
    expect(cardModes(view.state, range)).toEqual(["qa"]);
    expect(clozeEdit(view.state, range).ok).toBe(false);
    apply(view, questionAnswerEdit(view.state, range, "Which parts?", "first part\nsecond part", false));
    expect(text(view)).toBe(
      "first part\nsecond part[^c1]\nafter\n\n---\n\n[^c1]: Which parts? :: first part second part",
    );
  });

  test("refuses an empty side and a side holding Card syntax of its own", () => {
    const view = selecting("some text", "text");
    const range = view.state.selection.main;
    expect(questionAnswerEdit(view.state, range, "", "text", false).ok).toBe(false);
    expect(questionAnswerEdit(view.state, range, "a :: b", "text", false).ok).toBe(false);
    expect(questionAnswerEdit(view.state, range, "{{c1::x}}", "text", false).ok).toBe(false);
  });
});

describe("the Card popover and shortcut", () => {
  test("Mod+Alt+C opens the popover on the selection, and hides the selection bar", () => {
    const view = selecting("The axillary nerve", "axillary");
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }),
    );
    expect(view.state.field(cardDraft)).toEqual({ from: 4, to: 12, modes: ["qa", "cloze"] });
    expect(document.querySelector(".cm-card-popover")).not.toBeNull();
    expect(document.querySelector(".cm-selection-tools")).toBeNull();
    expect(SHORTCUTS.some((row) => row.keys === "Mod+Alt+C")).toBe(true);
  });

  test("does nothing with no selection, so the key falls through", () => {
    const view = editor("nothing selected", 3);
    expect(openCardPopover(view)).toBe(false);
    expect(view.state.field(cardDraft)).toBeNull();
  });

  test("Enter in Cloze mode creates the Card; Esc cancels without writing", () => {
    const view = selecting("The axillary nerve", "axillary");
    openCardPopover(view);
    const popover = document.querySelector<HTMLElement>(".cm-card-popover");
    const hint = popover?.querySelector<HTMLInputElement>('input[name="hint"]');
    const cloze = popover?.querySelector<HTMLButtonElement>('button[data-mode="cloze"]');
    if (!popover || !hint || !cloze) throw new Error("no popover");
    // Q/A is the default, so Cloze is chosen on purpose.
    cloze.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    hint.value = "nerve";
    hint.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe("The {{c1::axillary::nerve}} nerve");
    expect(view.state.field(cardDraft)).toBeNull();

    const other = selecting("Paris is the capital", "Paris");
    openCardPopover(other);
    const second = document.querySelectorAll<HTMLElement>(".cm-card-popover");
    const open = second[second.length - 1];
    let escaped = false;
    const listener = () => (escaped = true);
    window.addEventListener("keydown", listener);
    open?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    window.removeEventListener("keydown", listener);
    expect(escaped).toBe(false);
    expect(other.state.field(cardDraft)).toBeNull();
    expect(other.state.doc.toString()).toBe("Paris is the capital");
  });

  test("the popover opens in Q/A mode, prefills the answer, and Enter writes marker and definition", () => {
    const view = selecting("France's capital is Paris", "Paris");
    openCardPopover(view);
    const popover = document.querySelector<HTMLElement>(".cm-card-popover");
    expect(popover?.querySelector('button[data-mode="qa"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(popover?.querySelector('button[data-mode="cloze"]')?.getAttribute("aria-pressed")).toBe("false");
    const qa = popover?.querySelector<HTMLButtonElement>('button[data-mode="qa"]');
    const question = popover?.querySelector<HTMLInputElement>('input[name="question"]');
    const answer = popover?.querySelector<HTMLInputElement>('input[name="answer"]');
    const reversed = popover?.querySelector<HTMLInputElement>('input[name="reversed"]');
    if (!qa || !question || !answer || !reversed) throw new Error("no Q/A fields");
    qa.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(answer.value).toBe("Paris");
    question.value = "Capital of France?";
    reversed.checked = true;
    question.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe(
      "France's capital is Paris[^c1]\n\n---\n\n[^c1]: Capital of France? ::: Paris",
    );
  });

  test("a multi-line selection's popover has no Cloze button", () => {
    const view = editor("one\ntwo", 0, 7);
    openCardPopover(view);
    const popover = document.querySelector<HTMLElement>(".cm-card-popover");
    expect(popover?.querySelector('button[data-mode="cloze"]')).toBeNull();
    expect(popover?.querySelector('button[data-mode="qa"]')).not.toBeNull();
  });
});

describe("cloze pills in live preview", () => {
  const pills = (state: EditorState, focused: boolean) => {
    const found: number[] = [];
    buildPreview(state, focused, handlers).between(0, state.doc.length, (from, _to, decoration) => {
      if (decoration.spec.widget instanceof ClozeWidget) found.push(from);
    });
    return found;
  };

  test("a cloze is a pill only off the cursor line, and never in code or a heading", () => {
    const doc = "The {{c1::axillary}} nerve\nsecond {{c1::line}}\n`{{c1::code}}`\n# {{c1::heading}}";
    const off = EditorState.create({
      doc,
      selection: EditorSelection.single(doc.indexOf("second")),
      extensions: [markdown({ base: markdownLanguage })],
    });
    ensureSyntaxTree(off, off.doc.length, 5000);
    expect(pills(off, true)).toEqual([4]);
    expect(pills(off, false)).toEqual([4, doc.indexOf("{{c1::line")]);  });
});
