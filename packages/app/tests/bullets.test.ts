import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { BulletWidget, buildPreview, type PreviewHandlers } from "../src/decorations";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

function stateAt(doc: string, cursor: number): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(base, base.doc.length, 5000);
  return base.update({ selection: EditorSelection.cursor(cursor) }).state;
}

/** Each bullet drawn, as `[position, depth]`. */
function bullets(state: EditorState): [number, number][] {
  const found: [number, number][] = [];
  buildPreview(state, true, handlers).between(0, state.doc.length, (from, _to, value) => {
    const widget = value.spec.widget as unknown;
    if (widget instanceof BulletWidget) found.push([from, widget.depth]);
  });
  return found;
}

describe("bullet lists", () => {
  test("each `-`, `*` and `+` marker becomes a bullet, deeper levels another shape", () => {
    const doc = "top\n- one\n    - two\n* three\n\n+ four";
    expect(bullets(stateAt(doc, 0))).toEqual([
      [4, 0],
      [14, 1],
      [20, 0],
      [29, 0],
    ]);
  });

  test("the `-` comes back only when the cursor touches it", () => {
    const doc = "- one\n- two";
    expect(bullets(stateAt(doc, 4)).map(([at]) => at)).toEqual([0, 6]);
    expect(bullets(stateAt(doc, 1)).map(([at]) => at)).toEqual([6]);
  });

  test("tasks, numbered lists, rules and code are left alone", () => {
    const doc = "- [ ] task\n1. first\n\n---\n\n```\n- code\n```";
    expect(bullets(stateAt(doc, doc.length))).toEqual([]);
  });
});
