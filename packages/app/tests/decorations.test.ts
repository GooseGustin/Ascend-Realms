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

describe("frontmatterSummary", () => {
  test("lists properties, then tags, and leaves the id out", () => {
    expect(frontmatterSummary(NOTE)).toEqual([
      ["status", "draft"],
      ["tags", "#a #b"],
    ]);
  });
});
