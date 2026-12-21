import { describe, expect, test } from "bun:test";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { buildPreview, type PreviewHandlers } from "../src/decorations";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };
const DOC = "# Title\n\nSome **bold** text and a [link](https://example.com).\n";

function stateFor(cursor: number, readOnly: boolean): EditorState {
  const base = EditorState.create({
    doc: DOC,
    extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(readOnly)],
  });
  ensureSyntaxTree(base, base.doc.length, 5000);
  return base.update({ selection: EditorSelection.cursor(cursor) }).state;
}

function hiddenCount(state: EditorState): number {
  let count = 0;
  // Replaced or hidden source (markers, link destinations) shows up as a
  // non-point decoration with `class` or a widget; counting every decoration is
  // enough to tell source from rendered for the same document and cursor.
  buildPreview(state, true, handlers).between(0, state.doc.length, () => {
    count += 1;
  });
  return count;
}

describe("a locked note stays rendered under the cursor", () => {
  const onBoldLine = DOC.indexOf("bold");

  test("an editable note shows source on the cursor's line, so it has fewer decorations", () => {
    const editable = hiddenCount(stateFor(onBoldLine, false));
    const elsewhere = hiddenCount(stateFor(DOC.length, false));
    expect(editable).toBeLessThan(elsewhere);
  });

  test("a locked note draws the same wherever the cursor is", () => {
    const here = hiddenCount(stateFor(onBoldLine, true));
    const away = hiddenCount(stateFor(DOC.length, true));
    expect(here).toBe(away);
  });

  test("locked, the cursor's line is as rendered as an editable note's other lines", () => {
    expect(hiddenCount(stateFor(onBoldLine, true))).toBe(hiddenCount(stateFor(DOC.length, false)));
  });
});
