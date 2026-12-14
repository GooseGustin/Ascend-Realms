import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { DecorationSet } from "@codemirror/view";
import {
  buildPreview,
  collapsedFrontmatter,
  frontmatterRange,
  frontmatterSummary,
  type PreviewHandlers,
  reminderHighlights,
} from "../src/decorations";

const NOTE = ["---", "id: 0b6f", "status: draft", "tags: [a, b]", "---", "", "# Title", "Body"].join(
  "\n",
);

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

/** A state with the cursor on a 1-based line, parsed as the editor parses it. */
function stateAt(doc: string, line = 1): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  return base.update({ selection: EditorSelection.cursor(base.doc.line(line).from) }).state;
}

/** Every block-replacing widget in a decoration set, by position. */
function blockWidgets(set: DecorationSet): Array<{ from: number; to: number }> {
  const found: Array<{ from: number; to: number }> = [];
  set.between(0, Number.MAX_SAFE_INTEGER, (from, to, value) => {
    if (value.spec.block && value.spec.widget) found.push({ from, to });
  });
  return found;
}

describe("frontmatterRange", () => {
  test("recognises a block that starts on line 1", () => {
    const state = stateAt(NOTE);
    expect(frontmatterRange(state)).toEqual({ from: 0, to: state.doc.line(5).to });
  });

  test("does not treat a --- further down the note as frontmatter", () => {
    const doc = ["# Title", "", "---", "status: draft", "---", "Body"].join("\n");
    expect(frontmatterRange(stateAt(doc))).toBeNull();
  });

  test("does not treat an unclosed leading --- as frontmatter", () => {
    expect(frontmatterRange(stateAt("---\nstatus: draft\nno closing line"))).toBeNull();
  });
});

describe("collapsedFrontmatter", () => {
  test("collapses the block, and the blank line after it, while the editor is unfocused", () => {
    const state = stateAt(NOTE, 2);
    expect(collapsedFrontmatter(state, false)).toEqual({ from: 0, to: state.doc.line(6).to });
  });

  test("stays collapsed while the focused cursor is below the block", () => {
    expect(collapsedFrontmatter(stateAt(NOTE, 8), true)).not.toBeNull();
  });

  test("releases when the focused cursor enters the block", () => {
    expect(collapsedFrontmatter(stateAt(NOTE, 3), true)).toBeNull();
  });
});

describe("buildPreview", () => {
  test("draws one block strip over the frontmatter off-cursor", () => {
    const state = stateAt(NOTE, 8);
    expect(blockWidgets(buildPreview(state, true, handlers))).toEqual([
      { from: 0, to: state.doc.line(6).to },
    ]);
  });

  test("draws no strip once the cursor is inside, so the raw YAML returns", () => {
    expect(blockWidgets(buildPreview(stateAt(NOTE, 2), true, handlers))).toEqual([]);
  });

  test("draws no strip for a note whose only --- is a later rule", () => {
    const doc = ["Intro", "", "---", "key: value", "---"].join("\n");
    expect(blockWidgets(buildPreview(stateAt(doc, 1), false, handlers))).toEqual([]);
  });
});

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

describe("frontmatterSummary", () => {
  test("lists properties, then tags, and leaves the id out", () => {
    expect(frontmatterSummary(NOTE)).toEqual([
      ["status", "draft"],
      ["tags", "#a #b"],
    ]);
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
