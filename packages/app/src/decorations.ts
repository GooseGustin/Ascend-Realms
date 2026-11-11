import { RangeSetBuilder, type EditorState, type Extension, type Range, StateField, StateEffect } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";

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

class TaskBoxWidget extends WidgetType {
  constructor(
    readonly taskState: TaskState,
    readonly line: number,
    readonly toggle: (line: number) => void,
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

  override toDOM(): HTMLElement {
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
      this.toggle(this.line);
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

/**
 * Frontmatter is configuration, not prose, and Markdown reads `---` as a rule —
 * which is why an unhidden block renders as a setext heading. It is hidden
 * while the cursor is outside it and revealed the moment the cursor enters, the
 * same bargain as every other mark here. The Notes widget shows the same keys
 * as properties above the editor.
 */
function frontmatterRange(state: EditorState): { from: number; to: number } | null {
  if (state.doc.lines < 2 || state.doc.line(1).text.trim() !== "---") return null;
  for (let number = 2; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    if (line.text.trim() === "---") return { from: state.doc.line(1).from, to: line.to };
  }
  return null;
}

function lineDecorations(
  state: EditorState,
  decorations: Range<Decoration>[],
  toggle: (line: number) => void,
  follow: (link: LinkTarget) => void,
  focused: boolean,
): void {
  const frontmatter = frontmatterRange(state);
  if (frontmatter && !nearCursor(state, frontmatter.from, frontmatter.to, focused)) {
    const after = state.doc.lineAt(frontmatter.to).number;
    const trailing =
      after < state.doc.lines && state.doc.line(after + 1).text.trim() === ""
        ? state.doc.line(after + 1).to
        : frontmatter.to;
    decorations.push(Decoration.replace({}).range(frontmatter.from, trailing));
  }

  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    if (
      frontmatter &&
      line.from >= frontmatter.from &&
      line.to <= frontmatter.to &&
      !nearCursor(state, frontmatter.from, frontmatter.to, focused)
    )
      continue;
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
          Decoration.replace({ widget: new TaskBoxWidget(taskState, number, toggle) }).range(
            line.from + indent,
            line.from + (task[0] ?? "").length,
          ),
        );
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
        Decoration.replace({ widget: new LinkWidget(label, { target, blockId }, follow) }).range(
          line.from + match.index,
          line.from + match.index + match[0].length,
        ),
      );
    }
  }
}

function build(
  view: EditorView,
  toggle: (line: number) => void,
  follow: (link: LinkTarget) => void,
): DecorationSet {
  const { state } = view;
  const focused = view.hasFocus;
  const decorations: Range<Decoration>[] = [];

  syntaxTree(state).iterate({
    enter: (node) => {
      markNodeSyntax(node.node, state, decorations, focused);
    },
  });
  lineDecorations(state, decorations, toggle, follow, focused);

  decorations.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  for (const decoration of decorations)
    builder.add(decoration.from, decoration.to, decoration.value);
  return builder.finish();
}

/**
 * Toggles the checkbox on one line, between done and not-done. A deferred task
 * becomes done; nothing here ever *sets* deferred, because that is carry-over's
 * decision and not a click's (DESIGN.md §5).
 */
function toggleTaskLine(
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
  view.dispatch({ changes: { from: at + 1, to: at + 2, insert: next } });
  // Ticking a box is a discrete act, not typing: it persists straight away
  // rather than waiting for an explicit save the user has no reason to expect.
  // Report the line, not just the text: completion has to cascade through
  // subtasks and reach the other copy of a committed task, and only the
  // Service can do that.
  onAction?.({ content: view.state.doc.toString(), line: lineNumber, done: next === "x" });
}

export interface TaskToggle {
  content: string;
  line: number;
  done: boolean;
}

/**
 * StateEffect to request a full rebuild of live preview decorations.
 * Used when the editor gains/loses focus or the viewport changes significantly.
 */
const rebuildPreview = StateEffect.define<null>();

/**
 * StateField that holds the live preview decorations.
 * StateFields are required (not ViewPlugins) when decorations replace line breaks.
 */
const previewDecorations = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(value, transaction) {
    // Map existing decorations through the transaction's changes
    value = value.map(transaction.changes);

    // Rebuild if document changed, selection changed, viewport changed, focus changed,
    // or if we explicitly requested a rebuild
    const shouldRebuild =
      transaction.docChanged ||
      transaction.selection ||
      transaction.effects.some((e) => e.is(rebuildPreview));

    if (shouldRebuild) {
      // We need to access the view to build decorations.
      // The view is available during view creation/update, but not here.
      // We'll defer to the EditorView's plugin system for the actual build.
      // For now, return the mapped value; the ViewPlugin below will handle rebuilds.
      // Actually, we CAN rebuild here if we have access to the view, but we don't.
      // The standard pattern is to use a ViewPlugin to trigger rebuilds and store in a StateField.
    }

    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Live preview extension using StateField + ViewPlugin pattern.
 * The StateField holds decorations (allowing line-break replacements).
 * The ViewPlugin detects when to rebuild and returns a StateEffect.
 */
export function livePreview(
  onAction?: (change: TaskToggle) => void,
  onFollow?: (link: LinkTarget) => void,
): Extension {
  const follow = (link: LinkTarget) => onFollow?.(link);

  // StateField that holds the decorations. It can safely use Decoration.replace
  // across line breaks because it provides via EditorView.decorations.from().
  const decorationsField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      value = value.map(tr.changes);
      for (const effect of tr.effects) {
        if (effect.is(setPreviewDecorations)) {
          return effect.value;
        }
      }
      return value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  const setPreviewDecorations = StateEffect.define<DecorationSet>();

  return [
    decorationsField,
    ViewPlugin.fromClass(
      class {
        constructor(readonly view: EditorView) {
          // Initial build is deferred to the first update cycle.
          // The constructor runs during view creation (an update), so we cannot
          // dispatch or return effects here. The first `update` call will handle it.
        }
        update(update: ViewUpdate) {
          if (
            update.docChanged ||
            update.selectionSet ||
            update.viewportChanged ||
            update.focusChanged
          ) {
            const decos = build(
              update.view,
              (line) => toggleTaskLine(update.view, line, onAction),
              follow,
            );
            // Return the effect instead of dispatching. CodeMirror will add it
            // to the next transaction, avoiding "update in progress" errors.
            return setPreviewDecorations.of(decos);
          }
        }
      },
      { decorations: (plugin) => plugin.view.state.field(decorationsField) },
    ),
  ];
}
