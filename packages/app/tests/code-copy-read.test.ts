import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { buildPreview, codeBlockText, CopyCodeWidget, type PreviewHandlers } from "../src/decorations";
import { highlightedSegments, segmentsFromHere } from "../src/speech/editorReading";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

function stateOf(doc: string, from = 0, to = from): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  return base.update({ selection: EditorSelection.range(from, to) }).state;
}

function copyButtons(state: EditorState): CopyCodeWidget[] {
  const found: CopyCodeWidget[] = [];
  buildPreview(state, false, handlers).between(0, state.doc.length, (_from, _to, value) => {
    const widget = value.spec.widget as unknown;
    if (widget instanceof CopyCodeWidget) found.push(widget);
  });
  return found;
}

describe("the Copy button on a code block", () => {
  test("a fenced block gets one button that carries its code without the fences", () => {
    const state = stateOf("intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\noutro");
    const buttons = copyButtons(state);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.toDOM().textContent).toBe("Copy");
    expect(codeBlockText(state, true, 3, 7)).toBe("const a = 1;\n\nconst b = 2;");
  });

  test("a block left open at the end of the note copies to the last line", () => {
    const state = stateOf("```\nfirst\nsecond");
    expect(codeBlockText(state, true, 1, 3)).toBe("first\nsecond");
  });

  test("an indented block loses its indent", () => {
    const state = stateOf("text\n\n    one\n    two\n");
    expect(codeBlockText(state, false, 3, 4)).toBe("one\ntwo");
  });

  test("two blocks give two buttons, and no code gives none", () => {
    expect(copyButtons(stateOf("```\na\n```\n\n```\nb\n```"))).toHaveLength(2);
    expect(copyButtons(stateOf("just prose"))).toHaveLength(0);
  });
});

describe("Read on selected code", () => {
  const doc = "Prose line.\n\n```\nrun this first\nthen that\n```\n";
  const view = (from: number, to: number) => ({ state: stateOf(doc, from, to) }) as unknown as EditorView;

  test("a selection inside a fenced block is read as written, at its own offsets", () => {
    const from = doc.indexOf("run this");
    const to = doc.indexOf("\n```\n", from);
    const segments = highlightedSegments(view(from, to));
    expect(segments.map((segment) => segment.text).join(" ")).toBe("run this first then that");
    expect(segments[0]?.from).toBe(from);
  });

  test("Read from here inside code reads the code when nothing follows it", () => {
    const from = doc.indexOf("run this");
    expect(segmentsFromHere(view(from, from)).length).toBeGreaterThan(0);
  });

  test("a selection of prose is read as before", () => {
    const segments = highlightedSegments(view(0, 11));
    expect(segments.map((segment) => segment.text)).toEqual(["Prose line."]);
  });
});
