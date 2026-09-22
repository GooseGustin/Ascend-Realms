import { useEffect, useRef } from "react";
import { EditorState, StateEffect, type Extension } from "@codemirror/state";
import { EditorView, keymap, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { tags } from "@lezer/highlight";

/**
 * The note editor.
 *
 * This is the base layer only: Markdown parsing, syntax highlighting, history
 * and search. The *decoration* layer from `ported/components/notes/NoteEditor.tsx`
 * — live preview, clickable checkboxes, image widgets — is deliberately not
 * here yet, because how far interactivity reaches into the note is still an
 * open decision (see docs/stage1-completion-plan.md §6). `decorations` is the
 * seam it plugs into; the props match the ported component's exactly so that
 * adopting it later changes no call site.
 *
 * Code blocks render as plain monospace for now. Per-language highlighting
 * means pulling in @codemirror/lang-* for each language, which the ported file
 * does and which is worth doing when someone misses it.
 */

/** Marks a doc change the app made, so it can be told apart from a user edit. */
const programmaticEdit = StateEffect.define<null>();

const markdownHighlighting = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.6em", fontWeight: "700", color: "var(--accent)", lineHeight: "1.5" },
  { tag: tags.heading2, fontSize: "1.3em", fontWeight: "700", lineHeight: "1.5" },
  { tag: tags.heading3, fontSize: "1.15em", fontWeight: "600" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "600", color: "var(--text-dim)" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", opacity: "0.6" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--text-dim)" },
  { tag: [tags.monospace, tags.content], fontFamily: "var(--mono)" },
  { tag: tags.quote, color: "var(--text-dim)", fontStyle: "italic" },
  { tag: tags.list, color: "var(--text)" },
  { tag: tags.processingInstruction, color: "var(--text-dim)", opacity: "0.55" },
  { tag: tags.comment, color: "var(--text-dim)", opacity: "0.7" },
]);

const editorTheme = EditorView.theme({
  "&": { height: "100%", background: "transparent", color: "var(--text)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--sans)",
    fontSize: "14px",
    lineHeight: "1.7",
    padding: "18px 22px",
    overflowY: "auto",
  },
  ".cm-content": { padding: "0", caretColor: "var(--text)" },
  ".cm-line": { padding: "1px 0" },
  ".cm-cursor": { borderLeftColor: "var(--text)" },
  ".cm-activeLine": { background: "color-mix(in srgb, var(--surface-2) 55%, transparent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    background: "color-mix(in srgb, var(--accent) 22%, transparent)",
  },
  ".cm-panels": { background: "var(--surface-2)", color: "var(--text)", border: "1px solid var(--line)" },
  ".cm-searchMatch": { background: "color-mix(in srgb, var(--accent) 28%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": { background: "color-mix(in srgb, var(--accent) 45%, transparent)" },
  ".cm-textfield": { background: "var(--bg)", border: "1px solid var(--line)", color: "var(--text)" },
  ".cm-button": { background: "var(--surface-2)", border: "1px solid var(--line)", color: "var(--text)" },
});

function baseExtensions(onChange: (value: string) => void, readOnly: boolean, decorations: Extension[]): Extension[] {
  return [
    history(),
    drawSelection(),
    highlightActiveLine(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, extensions: [GFM] }),
    syntaxHighlighting(markdownHighlighting),
    editorTheme,
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    search({ top: true }),
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !update.transactions.some((tr) => tr.effects.some((e) => e.is(programmaticEdit)))) {
        onChange(update.state.doc.toString());
      }
    }),
    ...decorations,
  ];
}

interface Props {
  content: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  scrollTarget?: number;
  /** The seam for the live-preview decorations, once that decision is made. */
  decorations?: Extension[];
}

export function NoteEditor({ content, onChange, readOnly, scrollTarget, decorations }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!containerRef.current) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: content,
        extensions: baseExtensions((value) => onChangeRef.current(value), readOnly ?? false, decorations ?? []),
      }),
      parent: containerRef.current,
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The document is seeded once; later changes arrive through the effect below,
    // so that typing does not tear the editor down and rebuild it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === content) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: content },
      effects: programmaticEdit.of(null),
    });
  }, [content]);

  useEffect(() => {
    if (scrollTarget === undefined) return;
    const view = viewRef.current;
    if (!view) return;
    const position = Math.min(scrollTarget, view.state.doc.length);
    view.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "start", yMargin: 24 }),
    });
  }, [scrollTarget]);

  return <div className="note-editor" ref={containerRef} />;
}
