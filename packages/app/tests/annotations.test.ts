import { afterEach, describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  findFootnoteParts,
  findHighlights,
  FootnoteRefWidget,
  insertFootnote,
  listFootnotes,
  toggleHighlight,
} from "../src/annotations";
import { buildPreview, type PreviewHandlers } from "../src/decorations";
import { readAnnotations } from "../src/outline";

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
      extensions: [markdown({ base: markdownLanguage })],
    }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  views.push(view);
  return view;
}

describe("finding highlights and footnotes", () => {
  test("finds ==highlights==, not comparisons, rules or code", () => {
    const text = "a ==key idea== b, x == y, ===, `==code==`";
    expect(findHighlights(text, [{ from: 31, to: 41 }]).map((item) => item.text)).toEqual(["key idea"]);
  });

  test("numbers footnotes by first reference, with their definitions", () => {
    const text = "One[^b] two[^a] again[^b].\n\n[^a]: First note\n[^b]: Second note\n    continued\n[^c]: Unused";
    const notes = listFootnotes(findFootnoteParts(text));
    expect(notes.map((note) => [note.id, note.number, note.text])).toEqual([
      ["b", 1, "Second note continued"],
      ["a", 2, "First note"],
      ["c", 3, "Unused"],
    ]);
    expect(notes[2]?.refFrom).toBeNull();
  });
});

describe("toggleHighlight", () => {
  test("wraps the selection, leaving edge spaces outside", () => {
    const view = editor("read this part now", 4, 15);
    expect(toggleHighlight(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("read ==this part== now");
  });

  test("removes the highlight the cursor is in", () => {
    const view = editor("read ==this part== now", 10);
    toggleHighlight(view);
    expect(view.state.doc.toString()).toBe("read this part now");
  });

  test("highlights a multi-line selection line by line, after each marker", () => {
    const doc = "# Title\n- [ ] first task\n\n1. second item\nplain end";
    const view = editor(doc, 0, doc.length);
    expect(toggleHighlight(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(
      "# ==Title==\n- [ ] ==first task==\n\n1. ==second item==\n==plain end==",
    );
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(view.state.doc.length - 2);

    toggleHighlight(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  test("a multi-line selection highlights only the selected part of its end lines", () => {
    const view = editor("alpha beta\ngamma delta", 6, 16);
    toggleHighlight(view);
    expect(view.state.doc.toString()).toBe("alpha ==beta==\n==gamma== delta");
  });

  test("does nothing with no selection and no highlight", () => {
    expect(toggleHighlight(editor("plain", 2))).toBe(false);
  });
});

describe("insertFootnote", () => {
  test("adds the next number at the cursor and its definition at the end", () => {
    const view = editor("Shannon's limit.", 15);
    insertFootnote(view);
    expect(view.state.doc.toString()).toBe("Shannon's limit[^1].\n\n[^1]: ");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);

    view.dispatch({ changes: { from: view.state.doc.length, insert: "From the 1948 paper." } });
    view.dispatch({ selection: { anchor: 0 } });
    insertFootnote(view);
    expect(view.state.doc.toString()).toBe("[^2]Shannon's limit[^1].\n\n[^1]: From the 1948 paper.\n[^2]: ");
  });
});

describe("the preview and the panel", () => {
  test("a marker off the cursor becomes its number, with the note on hover", () => {
    const doc = "Text[^1] here.\n\n[^1]: The note";
    const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    const state = base.update({ selection: { anchor: doc.length } }).state;
    const widgets: FootnoteRefWidget[] = [];
    buildPreview(state, true, handlers).between(0, doc.length, (_from, _to, value) => {
      const widget = value.spec.widget as unknown;
      if (widget instanceof FootnoteRefWidget) widgets.push(widget);
    });
    expect(widgets.map((widget) => [widget.number, widget.text])).toEqual([[1, "The note"]]);
  });

  test("the panel reads highlights and footnotes, outside code", () => {
    const state = EditorState.create({
      doc: "==one==\n\n```\n==not this==\n```\n\nRef[^x]\n\n[^x]: note",
      extensions: [markdown({ base: markdownLanguage })],
    });
    const annotations = readAnnotations(state);
    expect(annotations.highlights.map((item) => [item.text, item.line])).toEqual([["one", 1]]);
    expect(annotations.footnotes.map((item) => [item.number, item.text])).toEqual([[1, "note"]]);
  });
});
