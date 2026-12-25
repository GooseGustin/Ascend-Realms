import {
  type EditorState,
  type Extension,
  Facet,
  type Range,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { findMath, MathWidget } from "./math";
import {
  findFootnoteParts,
  findHighlights,
  FootnoteLabelWidget,
  FootnoteRefWidget,
  footnoteHover,
  listFootnotes,
} from "./annotations";
import { findImages, ImageWidget, imageResolver } from "./media";
import { findLinks, isImageDestination } from "./linkImages";
import { openableHref } from "./linkOpen";
import { TableWidget } from "./tables";
import type { SyntaxNode } from "@lezer/common";
import { findClozeSpans, parseCardLine, parseReminderTime, parseTaskTokens } from "@ascend/shared";

/**
 * Live-preview decorations, Obsidian's model rather than Notion's.
 *
 * The file on disk stays plain Markdown — that is the whole point — so instead
 * of a separate display mode, ranges are *replaced* with rendered widgets while
 * the cursor is elsewhere, and revert to raw syntax when the cursor lands on
 * the line. One surface, no mode to be in the wrong one of.
 *
 * Anything that would write a *second* file belongs in a widget, not in here.
 * Ticking a checkbox edits only the note being edited; propagating to the other
 * copy of a committed task is the Service's job, which knows both from the
 * shared block id.
 */

const TASK_LINE = /^(\s*)([-*+]|\d+[.)])\s+\[([ xX>])\]\s/;
const LIST_INDENT = /^([ \t]+)(?:[-*+]|\d+[.)])\s/;
const BLOCK_ID = /\s+\^[A-Za-z0-9]{6}(?=\s|$)/g;
const CARRIED = /\s+%%carried:(\d+)%%(?=\s|$)/g;
const TAG = /(^|\s)(#[A-Za-z][\w/-]*)/g;
const WIKILINK = /(!?)\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g;

type TaskState = "open" | "done" | "deferred";

/** The hover text of an `@` token: what the grammar reads it as. */
function atTokenTitle(word: string): string {
  const lower = word.toLowerCase();
  if (lower.startsWith("@until")) return `Repeats until ${lower.slice(6)}, inclusive`;
  if (/^@\d{4}-/.test(lower)) return `Planned for ${lower.slice(1)}`;
  return `Repeats: ${lower.slice(1)}`;
}

/**
 * Whether this note's leading task times are Reminders, so worth highlighting.
 *
 * Only today's Daily Note schedules Reminders (CONTEXT.md), and the editor
 * cannot tell which note it holds, so the caller says. A `14:30` highlighted in
 * a note that will never ring would be a promise nobody keeps. It is a facet,
 * not an argument to `livePreview`, so the editor can switch it through a
 * compartment — at midnight, or on opening another note — without being torn
 * down and losing its history.
 */
export const reminderHighlights = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

function stateOf(box: string): TaskState {
  if (box.toLowerCase() === "x") return "done";
  if (box === ">") return "deferred";
  return "open";
}

/**
 * True when any cursor or selection touches this range's line — and only while
 * the editor has focus. Without the focus test the cursor sits at position 0 on
 * load, so a note opened and not yet clicked would show its first line raw.
 * An unfocused editor is a rendered document.
 */
function nearCursor(state: EditorState, from: number, to: number, focused: boolean): boolean {
  if (!focused) return false;
  const fromLine = state.doc.lineAt(from);
  const toLine = state.doc.lineAt(to);
  return state.selection.ranges.some(
    (range) => range.from <= toLine.to && range.to >= fromLine.from,
  );
}

/**
 * What a widget needs to act. Both take the view the widget was drawn into,
 * which `toDOM` is handed, so the decorations themselves can be computed from
 * the state alone — and tested without an `EditorView`.
 */
export interface PreviewHandlers {
  toggle: (view: EditorView, line: number) => void;
  follow: (link: LinkTarget) => void;
}

class TaskBoxWidget extends WidgetType {
  constructor(
    readonly taskState: TaskState,
    readonly line: number,
    readonly toggle: PreviewHandlers["toggle"],
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof TaskBoxWidget &&
      other.taskState === this.taskState &&
      other.line === this.line
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("span");
    box.className = `cm-task-box cm-task-${this.taskState}`;
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.taskState === "done"));
    box.tabIndex = 0;
    box.title = this.taskState === "deferred" ? "Deferred — click to complete" : "Click to toggle";
    if (this.taskState === "done") box.textContent = "✓";
    if (this.taskState === "deferred") box.textContent = "›";

    // The toggle is bound to the widget rather than to a view-level click
    // handler on purpose. CodeMirror moves the selection on mousedown, which
    // puts the cursor on this line, which removes this very widget — so by the
    // time a click handler ran, its target would already be detached. That is
    // why checkboxes in the predecessor look rendered but never respond.
    const fire = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggle(view, this.line);
    };
    box.addEventListener("mousedown", fire);
    box.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") fire(event);
    });
    return box;
  }

  /** Keep CodeMirror's own mouse handling away from the box. */
  override ignoreEvent(): boolean {
    return true;
  }
}

/** The bullet each nesting level draws, cycling past the third. */
const BULLETS = ["•", "◦", "▪"];

/**
 * A `-`, `*` or `+` list marker drawn as a real bullet. Only the drawing
 * changes: the file keeps its `-`, so Obsidian and git see plain Markdown.
 */
export class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof BulletWidget && other.depth === this.depth;
  }

  override toDOM(): HTMLElement {
    const bullet = document.createElement("span");
    bullet.className = "cm-bullet";
    bullet.textContent = BULLETS[this.depth % BULLETS.length] ?? "•";
    bullet.setAttribute("aria-hidden", "true");
    return bullet;
  }
}

class CarriedWidget extends WidgetType {
  constructor(readonly count: number) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof CarriedWidget && other.count === this.count;
  }

  override toDOM(): HTMLElement {
    const badge = document.createElement("span");
    badge.className = "cm-carried";
    badge.textContent = `×${this.count}`;
    badge.title = `Carried ${this.count} times`;
    return badge;
  }
}

/**
 * A `{{cN::answer}}` cloze drawn as a pill showing its answer; hovering names
 * the cloze and its hint. Clicking it puts the cursor on the line, which
 * reveals the syntax to edit.
 */
export class ClozeWidget extends WidgetType {
  constructor(
    readonly number: number,
    readonly answer: string,
    readonly hint: string | undefined,
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof ClozeWidget &&
      other.number === this.number &&
      other.answer === this.answer &&
      other.hint === this.hint
    );
  }

  override toDOM(): HTMLElement {
    const pill = document.createElement("span");
    pill.className = "cm-cloze";
    pill.textContent = this.answer;
    pill.title = this.hint ? `Cloze c${this.number}, hint: ${this.hint}` : `Cloze c${this.number}`;
    return pill;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** Where a `[[note#^id]]` points, as the app needs it to navigate. */
export interface LinkTarget {
  /** The note as written, without `.md`. Resolution is the Service's job. */
  target: string;
  /** The block id, when the link addressed one. */
  blockId: string | undefined;
}

/**
 * A wikilink, rendered as its alias or its target and clickable.
 *
 * The link text is replaced rather than marked so the brackets disappear the
 * way every other Markdown mark here does — and reappear the moment the cursor
 * enters the line, which is what makes this an editor rather than a viewer.
 */
class LinkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly link: LinkTarget,
    readonly follow: (link: LinkTarget) => void,
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof LinkWidget &&
      other.label === this.label &&
      other.link.target === this.link.target &&
      other.link.blockId === this.link.blockId
    );
  }

  override toDOM(): HTMLElement {
    const anchor = document.createElement("a");
    anchor.className = this.link.blockId ? "cm-wikilink cm-wikilink-block" : "cm-wikilink";
    anchor.textContent = this.label;
    anchor.title = this.link.blockId
      ? `${this.link.target} — block ^${this.link.blockId}`
      : this.link.target;
    anchor.onmousedown = (event) => {
      event.preventDefault();
      this.follow(this.link);
    };
    return anchor;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * The small arrow that stands where a rendered link's address was. Clicking
 * it asks to open the link; the gesture itself is `linkOpening`'s, which reads
 * the address from `data-link-open`. It does not ignore events, or CodeMirror
 * would never offer the click to that handler.
 */
export class LinkOpenWidget extends WidgetType {
  constructor(readonly href: string) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof LinkOpenWidget && other.href === this.href;
  }

  override toDOM(): HTMLElement {
    const arrow = document.createElement("span");
    arrow.className = "cm-link-arrow";
    arrow.textContent = "↗";
    arrow.dataset.linkOpen = this.href;
    arrow.setAttribute("role", "button");
    arrow.setAttribute("aria-label", "Open link");
    arrow.title = `Open ${this.href}`;
    return arrow;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** A horizontal rule, drawn in place of its `---` while the cursor is elsewhere. */
/**
 * The code a block holds, without its fences. A fenced block's first line is
 * the opening fence, and its last is the closing fence unless the block was
 * left open at the end of the note. An indented block has its indent removed.
 */
export function codeBlockText(state: EditorState, fenced: boolean, first: number, last: number): string {
  const lines: string[] = [];
  const closed = fenced && last > first && /^\s*(`{3,}|~{3,})\s*$/.test(state.doc.line(last).text);
  const start = fenced ? first + 1 : first;
  const end = closed ? last - 1 : last;
  for (let number = start; number <= end; number += 1) {
    const text = state.doc.line(number).text;
    lines.push(fenced ? text : text.replace(/^( {1,4}|\t)/, ""));
  }
  return lines.join("\n");
}

/**
 * A small Copy button on the first line of a code block. It carries the code
 * as a string, so a click never has to read the editor, and it copies even
 * when the block is locked read-only.
 */
export class CopyCodeWidget extends WidgetType {
  constructor(private readonly code: string) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof CopyCodeWidget && other.code === this.code;
  }

  override toDOM(): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-code-copy";
    button.textContent = "Copy";
    button.title = "Copy the code";
    button.contentEditable = "false";
    // On mousedown, so the click never moves the editor's cursor or selection.
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void navigator.clipboard.writeText(this.code).then(
        () => {
          button.textContent = "Copied";
          window.setTimeout(() => (button.textContent = "Copy"), 1500);
        },
        () => {
          button.textContent = "Not copied";
          window.setTimeout(() => (button.textContent = "Copy"), 1500);
        },
      );
    });
    return button;
  }

  // The button handles its own events; the editor must not place a cursor on them.
  override ignoreEvent(): boolean {
    return true;
  }
}

export class RuleWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof RuleWidget;
  }

  override toDOM(): HTMLElement {
    const rule = document.createElement("span");
    rule.className = "cm-hr";
    return rule;
  }

  // A click lets CodeMirror place the cursor on the rule, which reveals `---`.
  override ignoreEvent(): boolean {
    return false;
  }
}

function markNodeSyntax(
  node: SyntaxNode,
  state: EditorState,
  decorations: Range<Decoration>[],
  focused: boolean,
): void {
  // Marks are the punctuation Markdown uses to mean something: #, **, _, ~~.
  // Hidden while the cursor is elsewhere; shown the moment you go to edit.
  const hides = ["HeaderMark", "EmphasisMark", "StrikethroughMark", "CodeMark", "QuoteMark"];
  if (!hides.includes(node.name)) return;
  if (nearCursor(state, node.from, node.to, focused)) return;

  const trailing = state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
  const to = node.name === "HeaderMark" || node.name === "QuoteMark" ? node.to + trailing : node.to;
  if (to > node.from) decorations.push(Decoration.replace({}).range(node.from, to));
}

function lineDecorations(
  state: EditorState,
  decorations: Range<Decoration>[],
  handlers: PreviewHandlers,
  focused: boolean,
): void {
  const reminders = state.facet(reminderHighlights);
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    const text = line.text;
    const onCursor = nearCursor(state, line.from, line.to, focused);

    // A nested list item's indentation is drawn wider than its few spaces,
    // so levels read at a glance. Only the drawing changes: the file keeps
    // the spaces or tabs it has, and the width is the same on and off the
    // cursor, so nothing shifts as you type.
    const nested = text.match(LIST_INDENT);
    if (nested?.[1]) {
      decorations.push(
        Decoration.mark({ class: "cm-list-indent" }).range(line.from, line.from + nested[1].length),
      );
    }

    const task = text.match(TASK_LINE);
    if (task) {
      const taskState = stateOf(task[3] ?? " ");
      if (taskState === "done") {
        decorations.push(Decoration.line({ class: "cm-task-line-done" }).range(line.from));
      }
      if (!onCursor) {
        const indent = (task[1] ?? "").length;
        decorations.push(
          Decoration.replace({
            widget: new TaskBoxWidget(taskState, number, handlers.toggle),
          }).range(line.from + indent, line.from + (task[0] ?? "").length),
        );
        // A Reminder is the time at the start of an *unchecked* line: a done
        // or deferred one will never ring, so it is not marked as if it would.
        // The grammar is the shared one the Service's scheduler reads, so the
        // highlight and the notification cannot disagree.
        if (reminders && taskState === "open") {
          const head = (task[0] ?? "").length;
          const body = text.slice(head);
          const start = head + (body.length - body.trimStart().length);
          const reminder = parseReminderTime(text.slice(start));
          if (reminder) {
            decorations.push(
              Decoration.mark({
                class: "cm-reminder",
                attributes: { title: `Reminder at ${reminder.time}` },
              }).range(line.from + start, line.from + start + reminder.length),
            );
          }
        }
      }
    }

    if (onCursor) continue;

    if (task && stateOf(task[3] ?? " ") === "open") {
      // The `@` tokens at the end of an open Task, from the shared parser the
      // index uses, so the highlight is exactly what the Service reads.
      const head = (task[0] ?? "").length;
      let end = text.length;
      for (;;) {
        const tail = /\s+(?:\^[A-Za-z0-9]{6}|%%carried:\d+%%)$/.exec(text.slice(0, end));
        if (!tail) break;
        end -= tail[0].length;
      }
      const tokens = parseTaskTokens(text.slice(head, end));
      if (tokens.tailStart < end - head) {
        for (const word of text.slice(head + tokens.tailStart, end).matchAll(/\S+/g)) {
          const at = head + tokens.tailStart + (word.index ?? 0);
          decorations.push(
            Decoration.mark({ class: "cm-at-token", attributes: { title: atTokenTitle(word[0]) } }).range(
              line.from + at,
              line.from + at + word[0].length,
            ),
          );
        }
      }
    }

    for (const match of text.matchAll(BLOCK_ID)) {
      if (match.index === undefined) continue;
      decorations.push(
        Decoration.replace({}).range(
          line.from + match.index,
          line.from + match.index + match[0].length,
        ),
      );
    }
    for (const match of text.matchAll(CARRIED)) {
      if (match.index === undefined) continue;
      decorations.push(
        Decoration.replace({ widget: new CarriedWidget(Number(match[1])) }).range(
          line.from + match.index,
          line.from + match.index + match[0].length,
        ),
      );
    }
    for (const match of text.matchAll(TAG)) {
      if (match.index === undefined || !match[2]) continue;
      const start = line.from + match.index + (match[1] ?? "").length;
      decorations.push(Decoration.mark({ class: "cm-tag" }).range(start, start + match[2].length));
    }
    for (const match of text.matchAll(WIKILINK)) {
      const target = match[2]?.trim();
      if (match.index === undefined || !target) continue;
      // `![[...]]` is an embed. Ascend does not transclude — ADR-0008 already
      // chose copy-and-sync for the one case that needed it — so an embed is
      // left as plain text rather than rendered as a link it is not.
      if (match[1] === "!") continue;
      const fragment = match[3]?.trim() ?? "";
      const alias = match[4]?.trim();
      const blockId = fragment.startsWith("^") ? fragment.slice(1) : undefined;
      const label = alias || (fragment && !blockId ? `${target} › ${fragment}` : target);
      decorations.push(
        Decoration.replace({
          widget: new LinkWidget(label, { target, blockId }, handlers.follow),
        }).range(line.from + match.index, line.from + match.index + match[0].length),
      );
    }
  }
}

/**
 * Every live-preview decoration for one state of the editor.
 *
 * A pure function of the state and whether the editor has focus, so it runs
 * inside a `StateField` (see `livePreview`).
 */
export function buildPreview(
  state: EditorState,
  focused: boolean,
  handlers: PreviewHandlers,
): DecorationSet {
  // A locked note is a rendered document even under the cursor: the line never
  // drops back to Markdown source, because nothing there can be edited anyway.
  // Every cursor-reveal test below reads `focused`, so one line covers them all.
  focused = focused && !state.readOnly;
  const decorations: Range<Decoration>[] = [];
  // Code, where nothing is math and the text is shown as written.
  const code: { from: number; to: number }[] = [];
  const tables: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      // A fenced or indented code block is one shaded panel, a line class on
      // each of its lines; the fence's language name is a small label. The
      // code inside is coloured by its own language's parser, which
      // `codeLanguages` in the editor setup nests into the Markdown tree.
      if (node.name === "FencedCode" || node.name === "CodeBlock") {
        code.push({ from: node.from, to: node.to });
        const first = state.doc.lineAt(node.from).number;
        const last = state.doc.lineAt(node.to).number;
        for (let number = first; number <= last; number += 1) {
          const edge = number === first ? " cm-codeblock-first" : number === last ? " cm-codeblock-last" : "";
          decorations.push(
            Decoration.line({ class: `cm-codeblock${edge}` }).range(state.doc.line(number).from),
          );
        }
        decorations.push(
          Decoration.widget({
            widget: new CopyCodeWidget(codeBlockText(state, node.name === "FencedCode", first, last)),
            side: 1,
          }).range(state.doc.line(first).to),
        );
      }
      if (node.name === "CodeInfo" && node.to > node.from) {
        decorations.push(Decoration.mark({ class: "cm-code-info" }).range(node.from, node.to));
      }
      if (node.name === "Table") tables.push({ from: node.from, to: node.to });
      // A `---` rule is drawn as a rule until the cursor comes to edit it.
      // The parser, not a regex, decides what is one, so a setext heading's
      // underline and a `---` in code are left alone.
      if (node.name === "HorizontalRule" && !nearCursor(state, node.from, node.to, focused)) {
        decorations.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
      }
      if (node.name === "InlineCode") {
        code.push({ from: node.from, to: node.to });
        decorations.push(Decoration.mark({ class: "cm-inline-code" }).range(node.from, node.to));
      }
      // A blockquote is drawn as one washed box, a line class on each of its
      // lines. It stays boxed while you edit it, so the box does not jump in
      // and out under the cursor. The parser, not a `>` regex, decides what
      // is a quote, so a `>` inside a fenced code block is left alone.
      if (node.name === "Blockquote") {
        const first = state.doc.lineAt(node.from).number;
        const last = state.doc.lineAt(node.to).number;
        for (let number = first; number <= last; number += 1) {
          decorations.push(
            Decoration.line({ class: "cm-quote-line" }).range(state.doc.line(number).from),
          );
        }
      }
      // A bullet list's marker becomes a bullet. The parser decides what is
      // a list, so a `-` in a code block or a `---` rule is left alone. A
      // task's marker is the checkbox's business, drawn in `lineDecorations`.
      // The bullet stays while the line is edited and gives way to the `-`
      // only when the cursor touches the marker itself, as in Obsidian.
      if (node.name === "ListMark" && node.node.parent?.parent?.name === "BulletList") {
        const line = state.doc.lineAt(node.from);
        const touched =
          focused &&
          state.selection.ranges.some((range) => range.from <= node.to + 1 && range.to >= node.from);
        if (!TASK_LINE.test(line.text) && !touched) {
          let depth = 0;
          for (let parent = node.node.parent.parent.parent; parent; parent = parent.parent) {
            if (parent.name === "BulletList" || parent.name === "OrderedList") depth += 1;
          }
          decorations.push(
            Decoration.replace({ widget: new BulletWidget(depth) }).range(node.from, node.to),
          );
        }
      }
      markNodeSyntax(node.node, state, decorations, focused);
    },
  });
  lineDecorations(state, decorations, handlers, focused);

  // Tables, math and images off the cursor become their rendering. Anything
  // else drawn inside one would fight the widget for the same text (the
  // parser reads `a*b*c` in TeX as emphasis), so it is dropped.
  const text = state.doc.toString();
  const resolve = state.facet(imageResolver);
  const replaced: { from: number; to: number; decoration: Range<Decoration> }[] = [];
  for (const table of tables) {
    const from = state.doc.lineAt(table.from).from;
    const to = state.doc.lineAt(table.to).to;
    if (nearCursor(state, from, to, focused)) continue;
    replaced.push({
      from,
      to,
      decoration: Decoration.replace({
        widget: new TableWidget(text.slice(from, to), resolve),
        block: true,
      }).range(from, to),
    });
  }
  const covered = () => [...code, ...replaced];
  for (const span of findMath(text, covered())) {
    if (nearCursor(state, span.from, span.to, focused)) continue;
    replaced.push({
      from: span.from,
      to: span.to,
      decoration: Decoration.replace({ widget: new MathWidget(span.tex, span.display) }).range(
        span.from,
        span.to,
      ),
    });
  }
  // A highlight keeps its colour while edited; only its `==` markers hide
  // off the cursor, like the other Markdown marks.
  for (const highlight of findHighlights(text, covered())) {
    decorations.push(
      Decoration.mark({ class: "cm-highlight" }).range(highlight.from + 2, highlight.to - 2),
    );
    if (nearCursor(state, highlight.from, highlight.to, focused)) continue;
    decorations.push(Decoration.replace({}).range(highlight.from, highlight.from + 2));
    decorations.push(Decoration.replace({}).range(highlight.to - 2, highlight.to));
  }
  // A Markdown link off the cursor shows only its text, underlined, with a
  // small arrow where the address was. The text is marked rather than
  // replaced, so emphasis inside a label keeps its look. Ctrl/Cmd+click on the
  // text or a click on the arrow asks to open it (`linkOpen.ts`); a plain click
  // moves the cursor in, which turns the line back into source. A destination
  // that may not open is drawn inert, with no arrow.
  for (const link of findLinks(text, covered())) {
    if (link.image || link.attachment) continue;
    const looksLikeImage = isImageDestination(link.destination);
    if (link.labelTo <= link.labelFrom && !looksLikeImage) continue;
    if (nearCursor(state, link.from, link.to, focused)) continue;
    const href = openableHref(link.destination);
    // A link whose address is plainly an image is drawn as the picture, by the
    // same rule that decides a paste (`isImageDestination`), though its `!` is
    // missing. The file is not touched; the line shows its source when the
    // cursor comes to it. Ctrl/Cmd+click asks to open the address, as on any
    // link, and a picture that fails to load degrades to the link chip.
    if (looksLikeImage) {
      const alt = text.slice(link.labelFrom, link.labelTo);
      replaced.push({
        from: link.from,
        to: link.to,
        decoration: Decoration.replace({
          widget: new ImageWidget(resolve(link.destination), link.destination, alt, undefined, href ?? undefined),
        }).range(link.from, link.to),
      });
      continue;
    }
    decorations.push(Decoration.replace({}).range(link.from, link.labelFrom));
    decorations.push(
      Decoration.mark({
        class: href ? "cm-mdlink" : "cm-mdlink cm-mdlink-inert",
        attributes: href
          ? { "data-link-url": href, title: `${href}\nCtrl+click to open` }
          : { title: "This link cannot be opened from the note" },
      }).range(link.labelFrom, link.labelTo),
    );
    decorations.push(
      Decoration.replace(href ? { widget: new LinkOpenWidget(href) } : {}).range(link.labelTo, link.to),
    );
  }
  // A cloze off the cursor is a pill holding its answer, so the line reads as
  // prose with the Card's blanks marked. The shared grammar decides what is a
  // cloze, and a line it makes no Card of, such as a heading, keeps its text.
  // This runs on every transaction, so it jumps between `{{c` occurrences
  // rather than walking every line, and takes the covered ranges once: the
  // clozes it adds never overlap one another.
  const blocked = covered();
  for (let at = text.indexOf("{{c"); at !== -1; ) {
    const line = state.doc.lineAt(at);
    at = text.indexOf("{{c", line.to);
    if (nearCursor(state, line.from, line.to, focused)) continue;
    if (!parseCardLine(line.text).cards.some((card) => card.side.startsWith("c"))) continue;
    for (const span of findClozeSpans(line.text)) {
      const from = line.from + span.from;
      const to = line.from + span.to;
      if (blocked.some((range) => from < range.to && to > range.from)) continue;
      replaced.push({
        from,
        to,
        decoration: Decoration.replace({
          widget: new ClozeWidget(span.number, span.answer, span.hint),
        }).range(from, to),
      });
    }
  }
  // A footnote marker is its superscript number, and a definition at the end
  // starts with that number, until the cursor comes to edit either.
  const parts = findFootnoteParts(text, covered());
  const numbers = new Map(listFootnotes(parts).map((note) => [note.id, note]));
  for (const ref of parts.refs) {
    const note = numbers.get(ref.id);
    if (!note || nearCursor(state, ref.from, ref.to, focused)) continue;
    replaced.push({
      from: ref.from,
      to: ref.to,
      decoration: Decoration.replace({ widget: new FootnoteRefWidget(note.number, footnoteHover(ref.id, note.text)) }).range(
        ref.from,
        ref.to,
      ),
    });
  }
  for (const def of parts.defs) {
    decorations.push(Decoration.line({ class: "cm-footnote-def" }).range(state.doc.lineAt(def.from).from));
    const note = numbers.get(def.id);
    if (!note || nearCursor(state, def.from, def.markerTo, focused)) continue;
    replaced.push({
      from: def.from,
      to: def.markerTo,
      decoration: Decoration.replace({ widget: new FootnoteLabelWidget(note.number) }).range(
        def.from,
        def.markerTo,
      ),
    });
  }
  // An image stays visible while its source is being edited, drawn just
  // after it, so changing a width or a path shows the result at once.
  const images: Range<Decoration>[] = [];
  for (const image of findImages(text, covered())) {
    const widget = new ImageWidget(resolve(image.target), image.target, image.alt, image.width);
    if (nearCursor(state, image.from, image.to, focused)) {
      images.push(Decoration.widget({ widget, side: 1 }).range(image.to));
    } else {
      replaced.push({
        from: image.from,
        to: image.to,
        decoration: Decoration.replace({ widget }).range(image.from, image.to),
      });
    }
  }
  const kept = decorations.filter(
    (decoration) =>
      !replaced.some((span) =>
        decoration.from === decoration.to
          ? decoration.from > span.from && decoration.from <= span.to
          : decoration.from < span.to && decoration.to > span.from,
      ),
  );
  kept.push(...images, ...replaced.map((span) => span.decoration));

  // `Decoration.set` with `sort` orders by position *and* by each
  // decoration's start side, which a hand-written comparator gets wrong as
  // soon as a line decoration and a replacement share a position.
  return Decoration.set(kept, true);
}

/**
 * Toggles the checkbox on one line, between done and not-done. A deferred task
 * becomes done; nothing here ever *sets* deferred, because that is carry-over's
 * decision and not a click's (DESIGN.md §5).
 */
export function toggleTaskLine(
  view: EditorView,
  lineNumber: number,
  onAction?: (change: TaskToggle) => void,
): void {
  // A locked note's boxes are inert: nothing is written here, and `onAction`
  // would otherwise save and cascade a tick the editor refused to make.
  if (view.state.readOnly) return;
  const line = view.state.doc.line(lineNumber);
  const task = line.text.match(TASK_LINE);
  if (!task) return;
  const box = task[3] ?? " ";
  const next = box.toLowerCase() === "x" ? " " : "x";
  const at = line.from + (task[0] ?? "").indexOf(`[${box}]`);
  // Not undoable. The Service applies the tick's cascade to subtasks and to
  // the other copy of a committed task; Ctrl+Z reverting only this character
  // would let autosave write the old box back, outside the completion route,
  // and leave those copies disagreeing (HANDOFF §8 trap 7). Untick by clicking.
  view.dispatch({
    changes: { from: at + 1, to: at + 2, insert: next },
    annotations: Transaction.addToHistory.of(false),
  });
  // Ticking a box is a discrete act, not typing: it persists straight away
  // rather than waiting for an explicit save the user has no reason to expect.
  // Report the line, not just the text: completion has to cascade through
  // subtasks and reach the other copy of a committed task, and only the
  // Service can do that.
  onAction?.({ content: view.state.doc.toString(), line: lineNumber, done: next === "x" });
}

/** A checkbox ticked in the editor, as App.tsx receives it. */
export interface TaskToggle {
  content: string;
  line: number;
  done: boolean;
}

/** Carries the editor's focus into the state, where the decoration field can read it. */
const focusChanged = StateEffect.define<boolean>();

/**
 * The live-preview extension.
 *
 * The decorations live in a `StateField`: they are a pure function of the
 * state and the focus. Focus is the one input that is not already state, so
 * `focusChangeEffect` turns each focus change into an effect the field sees.
 *
 * A previous version kept a view plugin that *returned* an effect from
 * `update`, expecting CodeMirror to dispatch it. It does not — the return value
 * is ignored — so no decoration was ever drawn. Do not reintroduce that shape.
 */
export function livePreview(
  onAction?: (change: TaskToggle) => void,
  onFollow?: (link: LinkTarget) => void,
): Extension {
  const handlers: PreviewHandlers = {
    toggle: (view, line) => toggleTaskLine(view, line, onAction),
    follow: (link) => onFollow?.(link),
  };

  const preview = StateField.define<{ focused: boolean; decorations: DecorationSet }>({
    create: (state) => ({ focused: false, decorations: buildPreview(state, false, handlers) }),
    update(value, transaction) {
      let focused = value.focused;
      for (const effect of transaction.effects) if (effect.is(focusChanged)) focused = effect.value;
      const rebuild =
        transaction.docChanged ||
        transaction.selection !== undefined ||
        // A compartment switching `reminderHighlights` changes what is drawn
        // without touching the document or the selection.
        transaction.reconfigured ||
        focused !== value.focused ||
        // The Markdown parse finishes in the background; when it lands, the
        // syntax marks it found have to be hidden too.
        syntaxTree(transaction.state) !== syntaxTree(transaction.startState);
      if (!rebuild) return value;
      return { focused, decorations: buildPreview(transaction.state, focused, handlers) };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });

  return [preview, EditorView.focusChangeEffect.of((_state, focusing) => focusChanged.of(focusing))];
}
