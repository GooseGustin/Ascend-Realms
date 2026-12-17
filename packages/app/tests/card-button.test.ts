import { afterEach, describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { parseCardLine } from "@ascend/shared";
import {
  cardDraft,
  cardKey,
  cardModes,
  clozeEdit,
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

  test("5: Q/A refuses a table row and a setext underline, and indents under an ordered item", () => {
    const table = selecting("| a | b |\n| - | - |\n| x | y |", "x");
    expect(questionAnswerEdit(table.state, table.state.selection.main, "Q", "A", false).ok).toBe(false);
    const setext = selecting("Title text\n---\nbody", "Title");
    expect(questionAnswerEdit(setext.state, setext.state.selection.main, "Q", "A", false).ok).toBe(false);
    const ordered = selecting("1. Paris is the capital", "Paris");
    apply(ordered, questionAnswerEdit(ordered.state, ordered.state.selection.main, "Capital?", "Paris", false));
    expect(ordered.state.doc.line(2).text).toBe("   Capital? :: Paris");
  });

  test("6: a question opening with Markdown structure says so", () => {
    const view = selecting("text", "text");
    const edit = questionAnswerEdit(view.state, view.state.selection.main, "# what", "text", false);
    expect(edit.ok).toBe(false);
    if (!edit.ok) expect(edit.error).toContain("start");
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
  test("the selection fills the answer; a selection ending in ? fills the question", () => {
    expect(questionAnswerDefaults("Paris")).toEqual({ question: "", answer: "Paris", focus: "question" });
    expect(questionAnswerDefaults("What is the capital\nof France?")).toEqual({
      question: "What is the capital of France?",
      answer: "",
      focus: "answer",
    });
  });

  test("writes a new line below the selection's line, beside it in a list", () => {
    const doc = "- France's capital is Paris\n- next";
    const view = selecting(doc, "Paris");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "Capital of France?", "Paris", false));
    expect(view.state.doc.toString()).toBe(
      "- France's capital is Paris\n- Capital of France? :: Paris\n- next",
    );
    expect(view.state.selection.main.head).toBe(doc.indexOf("\n- next") + "\n- Capital of France? :: Paris".length);
  });

  test("never copies a checkbox, so the Card is not also a Task", () => {
    const view = selecting("- [ ] read about hund", "hund");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "hund", "dog", true));
    expect(view.state.doc.line(2).text).toBe("- hund ::: dog");
    expect(parseCardLine("- hund ::: dog").cards.map((card) => card.side)).toEqual(["fwd", "rev"]);
  });

  test("a multi-line selection offers Q/A only, and its answer is one line", () => {
    const doc = "first part\nsecond part\nafter";
    const view = editor(doc, 0, "first part\nsecond part".length);
    const range = view.state.selection.main;
    expect(cardModes(view.state, range)).toEqual(["qa"]);
    expect(clozeEdit(view.state, range).ok).toBe(false);
    apply(view, questionAnswerEdit(view.state, range, "Which parts?", "first part\nsecond part", false));
    expect(view.state.doc.toString()).toBe("first part\nsecond part\nWhich parts? :: first part second part\nafter");
    expect(cardModes(view.state, { from: 0, to: 5 })).toEqual(["cloze", "qa"]);
  });

  test("undo removes the new line exactly", () => {
    const doc = "line one\nline two";
    const view = selecting(doc, "one");
    apply(view, questionAnswerEdit(view.state, view.state.selection.main, "Which?", "one", false));
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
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
    expect(view.state.field(cardDraft)).toEqual({ from: 4, to: 12, modes: ["cloze", "qa"] });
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
    if (!popover || !hint) throw new Error("no popover");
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

  test("Q/A mode prefills the answer and Enter writes the line below", () => {
    const view = selecting("France's capital is Paris", "Paris");
    openCardPopover(view);
    const popover = document.querySelector<HTMLElement>(".cm-card-popover");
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
    expect(view.state.doc.toString()).toBe("France's capital is Paris\nCapital of France? ::: Paris");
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
