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
import type { SyntaxNode } from "@lezer/common";
import { parseReminderTime } from "@ascend/shared";
import { parseProperties } from "./notes/Properties";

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
const BLOCK_ID = /\s+\^[A-Za-z0-9]{6}(?=\s|$)/g;
const CARRIED = /\s+%%carried:(\d+)%%(?=\s|$)/g;
const TAG = /(^|\s)(#[A-Za-z][\w/-]*)/g;
const WIKILINK = /(!?)\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g;

type TaskState = "open" | "done" | "deferred";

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
 * load, which is inside the frontmatter, so a note opened and not yet clicked
 * would show its raw `---` block. An unfocused editor is a rendered document.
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
 * The line items of the collapsed properties strip, as `[key, value]` pairs.
 *
 * It reads frontmatter through `parseProperties`, the same reader the
 * Properties panel uses, so the strip and the panel cannot disagree about what
 * a note's properties are. The note `id` is left out there too: 36 characters
 * of no interest to the person reading.
 */
export function frontmatterSummary(content: string): Array<[string, string]> {
  const parsed = parseProperties(content);
  const items: Array<[string, string]> = parsed.other.map((property) => [
    property.key,
    property.value,
  ]);
  if (parsed.tags.length > 0) {
    items.push(["tags", parsed.tags.map((tag) => `#${tag}`).join(" ")]);
  }
  if (parsed.created) items.push(["created", parsed.created.slice(0, 10)]);
  return items;
}

/**
 * The frontmatter block, collapsed into one strip of properties while the
 * cursor is elsewhere.
 *
 * Pressing it puts the cursor on the first line of the block and focuses the
 * editor, which is exactly the condition that releases the collapse — so the
 * raw YAML comes back by the same rule as every other decoration, rather than
 * through a second editing surface. The handler is bound to the widget on
 * `mousedown` for the reason the checkbox's is (HANDOFF §8, trap 6).
 */
class FrontmatterWidget extends WidgetType {
  constructor(readonly items: Array<[string, string]>) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof FrontmatterWidget &&
      other.items.length === this.items.length &&
      other.items.every(([key, value], index) => {
        const mine = this.items[index];
        return mine !== undefined && mine[0] === key && mine[1] === value;
      })
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const strip = document.createElement("div");
    strip.className = "cm-frontmatter";
    strip.setAttribute("role", "button");
    strip.tabIndex = 0;
    const described = this.items.map(([key, value]) => `${key} ${value}`).join(", ");
    strip.setAttribute(
      "aria-label",
      `Properties${described ? `: ${described}` : ""}. Press Enter to edit the frontmatter.`,
    );
    strip.title = "Edit the frontmatter";

    if (this.items.length === 0) {
      const empty = document.createElement("span");
      empty.className = "cm-frontmatter-empty";
      empty.textContent = "Properties";
      strip.append(empty);
    }
    for (const [key, value] of this.items) {
      const item = document.createElement("span");
      item.className = "cm-frontmatter-item";
      const keyNode = document.createElement("span");
      keyNode.className = "cm-frontmatter-key";
      keyNode.textContent = key;
      const valueNode = document.createElement("span");
      valueNode.className = "cm-frontmatter-value";
      valueNode.textContent = value || "—";
      item.append(keyNode, valueNode);
      strip.append(item);
    }

    const open = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      const { doc } = view.state;
      view.dispatch({ selection: { anchor: doc.line(Math.min(2, doc.lines)).from } });
      view.focus();
    };
    strip.addEventListener("mousedown", open);
    strip.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") open(event);
    });
    return strip;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/**
 * The frontmatter block, when the note has one.
 *
 * Frontmatter is configuration, not prose, and Markdown reads `---` as a rule —
 * which is why an unhidden block renders as a setext heading. A block counts
 * only when `---` is the very first line and a closing `---` follows; a `---`
 * anywhere further down the note is a horizontal rule and nothing more, which
 * is the same rule Obsidian and every static-site tool apply.
 */
export function frontmatterRange(state: EditorState): { from: number; to: number } | null {
  if (state.doc.lines < 2 || state.doc.line(1).text.trim() !== "---") return null;
  for (let number = 2; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    if (line.text.trim() === "---") return { from: state.doc.line(1).from, to: line.to };
  }
  return null;
}

/**
 * The range the collapsed strip replaces, or `null` when the block is shown
 * raw — because there is none, or because the cursor is inside it.
 *
 * One blank line after the block is swallowed with it; otherwise every note
 * would open on an empty line under the strip.
 */
export function collapsedFrontmatter(
  state: EditorState,
  focused: boolean,
): { from: number; to: number } | null {
  const block = frontmatterRange(state);
  if (!block || nearCursor(state, block.from, block.to, focused)) return null;
  const closing = state.doc.lineAt(block.to).number;
  const next = closing < state.doc.lines ? state.doc.line(closing + 1) : null;
  return { from: block.from, to: next && next.text.trim() === "" ? next.to : block.to };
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
  collapsed: { from: number; to: number } | null,
): void {
  const reminders = state.facet(reminderHighlights);
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    if (collapsed && line.from >= collapsed.from && line.to <= collapsed.to) continue;
    const text = line.text;
    const onCursor = nearCursor(state, line.from, line.to, focused);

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
 * inside a `StateField` — which is what lets the frontmatter strip replace
 * line breaks, something CodeMirror refuses from a view plugin.
 */
export function buildPreview(
  state: EditorState,
  focused: boolean,
  handlers: PreviewHandlers,
): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const collapsed = collapsedFrontmatter(state, focused);

  if (collapsed) {
    const text = state.doc.sliceString(collapsed.from, collapsed.to);
    decorations.push(
      Decoration.replace({ widget: new FrontmatterWidget(frontmatterSummary(text)), block: true }).range(
        collapsed.from,
        collapsed.to,
      ),
    );
  }

  syntaxTree(state).iterate({
    enter: (node) => {
      // Inside a collapsed block the strip already stands for everything; a
      // mark hidden under it would be a second decoration on hidden text.
      if (collapsed && node.from >= collapsed.from && node.to <= collapsed.to) return;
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
      markNodeSyntax(node.node, state, decorations, focused);
    },
  });
  lineDecorations(state, decorations, handlers, focused, collapsed);

  // `Decoration.set` with `sort` orders by position *and* by each
  // decoration's start side, which a hand-written comparator gets wrong as
  // soon as a line decoration and a replacement share a position.
  return Decoration.set(decorations, true);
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
 * The decorations live in a `StateField` rather than a view plugin, because
 * the frontmatter strip replaces line breaks and CodeMirror only accepts that
 * from a field. Focus is the one input that is not already state, so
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
