import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { FootnoteRefWidget, footnoteHover, insertFootnote } from "../src/annotations";
import { buildPreview, RuleWidget, type PreviewHandlers } from "../src/decorations";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

const DOC = "The heart pumps blood.[^c1]\n\n---\n\n[^c1]: What pumps blood? :: The heart ^abc123";

function stateFor(doc: string, cursor: number): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(base, base.doc.length, 5000);
  return base.update({ selection: EditorSelection.cursor(cursor) }).state;
}

describe("Card footnotes in the editor", () => {
  test("a [^cN] marker renders like a footnote ref, and hovering shows the question and answer", () => {
    const widgets: FootnoteRefWidget[] = [];
    buildPreview(stateFor(DOC, DOC.length), true, handlers).between(0, DOC.length, (_from, _to, value) => {
      const widget = value.spec.widget as unknown;
      if (widget instanceof FootnoteRefWidget) widgets.push(widget);
    });
    expect(widgets.map((widget) => [widget.number, widget.text])).toEqual([
      [1, "Q: What pumps blood?\nA: The heart"],
    ]);
  });

  test("hover text for a plain footnote is its text, without a stray block id", () => {
    expect(footnoteHover("1", "a note")).toBe("a note");
    expect(footnoteHover("2", "a note ^abc123")).toBe("a note");
  });

  test("the definition line is dimmed like any footnote definition", () => {
    const classes: string[] = [];
    const state = stateFor(DOC, 0);
    buildPreview(state, true, handlers).between(0, DOC.length, (from, _to, value) => {
      if (value.spec.class === "cm-footnote-def") classes.push(state.doc.lineAt(from).text);
    });
    expect(classes).toEqual(["[^c1]: What pumps blood? :: The heart ^abc123"]);
  });

  test("the `---` opening the footnotes area is drawn as a rule off the cursor, and raw on it", () => {
    const rules = (cursor: number): number => {
      let count = 0;
      buildPreview(stateFor(DOC, cursor), true, handlers).between(0, DOC.length, (_from, _to, value) => {
        if ((value.spec.widget as unknown) instanceof RuleWidget) count += 1;
      });
      return count;
    };
    expect(rules(0)).toBe(1);
    expect(rules(DOC.indexOf("---") + 1)).toBe(0);
    expect(new RuleWidget().toDOM().className).toBe("cm-hr");
  });

  test("a setext underline is not a rule", () => {
    const doc = "Title\n---\nbody";
    let count = 0;
    buildPreview(stateFor(doc, doc.length), true, handlers).between(0, doc.length, (_f, _t, value) => {
      if ((value.spec.widget as unknown) instanceof RuleWidget) count += 1;
    });
    expect(count).toBe(0);
  });

  test("the Footnote button never reuses a Card id, and numbers past numeric ids only", () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: "word[^c1]\n\n[^c1]: q :: a",
        selection: EditorSelection.single(0, 4),
        extensions: [markdown({ base: markdownLanguage })],
      }),
      parent: document.body,
    });
    insertFootnote(view);
    expect(view.state.doc.toString()).toBe("word[^1][^c1]\n\n[^c1]: q :: a\n[^1]: ");
    view.destroy();
  });
});

describe("the footnote marker colour", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const tokens = [...css.matchAll(/--footnote-mark:\s*([^;]+);/g)].map((match) => match[1] ?? "");

  test("is derived with color-mix from the Realm's accent text, for dark and light Realms, with no literal colour", () => {
    // One declaration for the default (dark) palette, one for a light Realm.
    expect(tokens).toHaveLength(2);
    for (const token of tokens) {
      expect(token).toContain("color-mix(");
      expect(token).toContain("var(--realm-accent-text)");
      expect(token).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    }
    expect(tokens[0]).toContain("white");
    expect(tokens[1]).toContain("black");
  });

  test("the marker and the label use it, with weight", () => {
    for (const selector of [".cm-footnote-ref", ".cm-footnote-label"]) {
      const rule = new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      expect(rule).toContain("color: var(--footnote-mark)");
      expect(rule).toMatch(/font-weight:\s*[89]00/);
      expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    }
  });
});
