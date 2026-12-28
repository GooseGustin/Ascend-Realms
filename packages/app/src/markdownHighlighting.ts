import { HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

/**
 * How Markdown tokens look in the editor: headings, emphasis, links and the
 * code tokens of fenced blocks. Exported for the editor and for the test that
 * keeps body text in the body font.
 *
 * It lives apart from `NoteEditor.tsx` because Vite's Fast Refresh only keeps
 * state when a module exports components alone; a non-component export there
 * forces a full reload on every edit in dev.
 */
export const markdownHighlighting = HighlightStyle.define([
  {
    tag: tags.heading1,
    fontSize: "1.6em",
    fontWeight: "700",
    color: "var(--accent)",
    lineHeight: "1.5",
  },
  { tag: tags.heading2, fontSize: "1.3em", fontWeight: "700", lineHeight: "1.5" },
  { tag: tags.heading3, fontSize: "1.15em", fontWeight: "600" },
  {
    tag: [tags.heading4, tags.heading5, tags.heading6],
    fontWeight: "600",
    color: "var(--text-dim)",
  },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", opacity: "0.6" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--text-dim)" },
  // Only code is monospace. `tags.content` is every plain paragraph in the
  // Markdown grammar; giving it the code font set all body text in Consolas.
  { tag: tags.monospace, fontFamily: "var(--mono)" },
  { tag: tags.quote, color: "var(--text-dim)", fontStyle: "italic" },
  { tag: tags.list, color: "var(--text)" },
  { tag: tags.processingInstruction, color: "var(--text-dim)", opacity: "0.55" },
  { tag: tags.comment, color: "var(--text-dim)", opacity: "0.7" },
  // Code tokens, from whichever language parser a fenced block nests. The
  // colours are CSS variables so a light Realm can swap in darker ones
  // (styles.css); keywords take the Realm's accent so code still belongs to
  // the room.
  { tag: [tags.keyword, tags.controlKeyword, tags.modifier, tags.operatorKeyword], color: "var(--realm-accent-text)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--code-number)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--code-function)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--code-type)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--code-property)" },
  { tag: [tags.definition(tags.variableName)], color: "var(--code-definition)" },
  { tag: [tags.tagName], color: "var(--code-tag)" },
  { tag: [tags.operator, tags.punctuation], color: "color-mix(in oklab, var(--text) 70%, transparent)" },
  { tag: [tags.meta, tags.annotation], color: "var(--code-meta)" },
]);
