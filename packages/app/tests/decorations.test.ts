import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  buildPreview,
  type PreviewHandlers,
  reminderHighlights,
} from "../src/decorations";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

/** A state with the cursor on a 1-based line, parsed as the editor parses it. */
function stateAt(doc: string, line = 1): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  return base.update({ selection: EditorSelection.cursor(base.doc.line(line).from) }).state;
}

describe("blockquote box", () => {
  /** The 1-based numbers of every line carrying the quote-box class. */
  function quoteLines(state: EditorState): number[] {
    const found: number[] = [];
    buildPreview(state, false, handlers).between(0, state.doc.length, (from, _to, value) => {
      if (value.spec.class === "cm-quote-line") found.push(state.doc.lineAt(from).number);
    });
    return found;
  }

  test("marks every line of a blockquote, so consecutive lines form one box", () => {
    const doc = ["Intro", "> first", "> second", "", "After"].join("\n");
    expect(quoteLines(stateAt(doc))).toEqual([2, 3]);
  });

  test("leaves a > inside a fenced code block alone", () => {
    const doc = ["```sh", "> not a quote", "```"].join("\n");
    expect(quoteLines(stateAt(doc))).toEqual([]);
  });
});

describe("Reminder highlights", () => {
  const DAILY = [
    "# 2026-11-28",
    "",
    "## Plan",
    "- [ ] 14:30 call the bank",
    "- [ ] @1600 pick up the parcel",
    "- [ ] 2024 review",
    "- [ ] 1200 words of the draft",
    "- [x] 11:00 already done",
    "- [>] 12:00 deferred",
    "- [ ] lunch at 13:00",
  ].join("\n");

  /** A state as the editor builds it for a note, with the highlight on or off. */
  function dailyAt(line: number, on = true): EditorState {
    const base = EditorState.create({
      doc: DAILY,
      extensions: [markdown({ base: markdownLanguage }), reminderHighlights.of(on)],
    });
    return base.update({ selection: EditorSelection.cursor(base.doc.line(line).from) }).state;
  }

  /** The text under every reminder mark, in document order. */
  function highlighted(state: EditorState, focused: boolean): string[] {
    const found: string[] = [];
    buildPreview(state, focused, handlers).between(0, state.doc.length, (from, to, value) => {
      if (value.spec.class === "cm-reminder") found.push(state.doc.sliceString(from, to));
    });
    return found;
  }

  test("marks HH:MM and @HHMM on open task lines, never a bare number", () => {
    // Cursor on the heading, so every task line is off-cursor.
    expect(highlighted(dailyAt(1), true)).toEqual(["14:30", "@1600"]);
  });

  test("shows the raw text on the cursor line", () => {
    expect(highlighted(dailyAt(4), true)).toEqual(["@1600"]);
  });

  test("an unfocused editor is a rendered document, so every time is marked", () => {
    expect(highlighted(dailyAt(4), false)).toEqual(["14:30", "@1600"]);
  });

  test("marks nothing in a note whose times do not ring", () => {
    expect(highlighted(dailyAt(1, false), true)).toEqual([]);
  });
});

describe("@ grammar tokens", () => {
  function atTokens(doc: string): string[] {
    const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    const state = base.update({ selection: EditorSelection.cursor(0) }).state;
    const found: string[] = [];
    buildPreview(state, true, handlers).between(0, state.doc.length, (from, to, value) => {
      if (value.spec.class === "cm-at-token") found.push(state.doc.sliceString(from, to));
    });
    return found;
  }

  test("marks the trailing recurrence, date and until tokens, in any order", () => {
    const doc = ["# t", "", "- [ ] Gym @until2027-01-31 @wed @mon @2026-12-21 ^aaa111", "- [ ] Call @bob", "- [x] Done @daily"].join("\n");
    expect(atTokens(doc)).toEqual(["@until2027-01-31", "@wed", "@mon", "@2026-12-21"]);
  });
});
