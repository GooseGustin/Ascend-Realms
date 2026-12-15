import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { codeRanges, findFootnoteParts, findHighlights, listFootnotes, type Footnote } from "./annotations";

/**
 * The open note's outline, read from the editor rather than from the text.
 *
 * The editor already holds a Markdown syntax tree for the note, so the outline
 * walks that tree instead of running a second parser on render. It also means
 * a `# comment` inside a fenced code block is not mistaken for a heading, which
 * a line-by-line regex would get wrong.
 *
 * The panel and the editor live in different parts of the page, so they meet
 * through an `OutlineLink`: the editor side is a CodeMirror extension that
 * reports, the panel side subscribes and asks the editor to jump.
 */

/** One heading in the outline. */
export interface OutlineHeading {
  /** `#` is 1, `##` is 2, `###` is 3; deeper headings are not listed. */
  readonly level: 1 | 2 | 3;
  /** The heading's text, without its `#` marks. */
  readonly text: string;
  /** The document offset where the heading line starts. */
  readonly from: number;
  /** The 1-based line number of the heading. */
  readonly line: number;
}

/** One highlight, as the Highlights panel lists it. */
export interface HighlightEntry {
  readonly text: string;
  /** Where the highlight starts, for jumping to it. */
  readonly from: number;
  readonly line: number;
}

/**
 * The note's highlights and footnotes, read from the editor like the headings.
 * The Highlights panel renders them; they ride on the outline's link because
 * it already follows the one open editor and can jump in it.
 */
export interface Annotations {
  readonly highlights: readonly HighlightEntry[];
  readonly footnotes: readonly Footnote[];
}

/** Every highlight and footnote in the note, outside code. */
export function readAnnotations(state: EditorState): Annotations {
  const text = state.doc.toString();
  const code = codeRanges(state);
  return {
    highlights: findHighlights(text, code).map((highlight) => ({
      text: highlight.text,
      from: highlight.from,
      line: state.doc.lineAt(highlight.from).number,
    })),
    footnotes: listFootnotes(findFootnoteParts(text, code)),
  };
}

const NO_ANNOTATIONS: Annotations = { highlights: [], footnotes: [] };

/** What the outline panel renders. */
export interface OutlineSnapshot {
  /** Whether an editor is open to read from and jump in. */
  readonly attached: boolean;
  readonly headings: readonly OutlineHeading[];
  readonly annotations: Annotations;
  /** The index into `headings` of the heading the reader is in, if any. */
  readonly current: number | null;
}

const HEADING_NODES: Record<string, 1 | 2 | 3> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
};

/**
 * Every `#` to `###` heading in the note, in document order.
 *
 * Only ATX headings count, as the issue scoped it. Setext headings are left out
 * on purpose: an unclosed frontmatter block's `---` reads as one, and listing a
 * property line as a heading is worse than omitting a style nobody here writes.
 * The editor never holds the frontmatter block (the Notes widget keeps it
 * outside), so a YAML comment cannot be read as a heading here.
 */
export function readHeadings(state: EditorState): OutlineHeading[] {
  // The tree is parsed lazily; asking for the whole document keeps a long
  // note's later headings from going missing until the user scrolls to them.
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const headings: OutlineHeading[] = [];
  tree.iterate({
    enter: (node) => {
      const level = HEADING_NODES[node.name];
      if (level === undefined) return;
      const text = state.doc
        .sliceString(node.from, node.to)
        .replace(/^\s*#{1,3}\s*/, "")
        .replace(/\s+#+\s*$/, "")
        .trim();
      // An empty `#` has nothing to show and nothing to tell apart from its neighbours.
      if (text) {
        headings.push({ level, text, from: node.from, line: state.doc.lineAt(node.from).number });
      }
      return false;
    },
  });
  return headings;
}

/**
 * The index of the heading that `position` sits under: the last heading at or
 * before it. `null` when the position is above the first heading.
 */
export function currentHeading(headings: readonly OutlineHeading[], position: number): number | null {
  let current: number | null = null;
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    if (!heading || heading.from > position) break;
    current = index;
  }
  return current;
}

/** The editor-and-panel meeting point; one per page, created by the app. */
export interface OutlineLink {
  /** Add to the note editor's extensions so the outline can follow it. */
  readonly extension: Extension;
  /** `useSyncExternalStore`'s subscribe: called whenever the snapshot changes. */
  subscribe(listener: () => void): () => void;
  /** The latest snapshot. Stable between changes, as React requires. */
  snapshot(): OutlineSnapshot;
  /** Move the cursor to `from`, scroll it to the top of the editor, and focus it. */
  jump(from: number): void;
}

const DETACHED: OutlineSnapshot = { attached: false, headings: [], current: null, annotations: NO_ANNOTATIONS };

/** Compared by value: these are small, and a new array on every keystroke would re-render the panel. */
function sameAnnotations(a: Annotations, b: Annotations): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameHeadings(a: readonly OutlineHeading[], b: readonly OutlineHeading[]): boolean {
  return (
    a.length === b.length &&
    a.every((heading, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        heading.level === other.level &&
        heading.text === other.text &&
        heading.from === other.from
      );
    })
  );
}

/**
 * The document position at the top of what the reader can see.
 *
 * The note may scroll inside the editor or with the page, depending on its
 * height, so this measures against whichever edge is lower: the editor's own
 * top or the window's.
 */
function topVisiblePosition(view: EditorView): number {
  const top = Math.max(view.scrollDOM.getBoundingClientRect().top, 0);
  return view.lineBlockAtHeight(top - view.documentTop).from;
}

/**
 * Creates the link between one note editor and the outline panel.
 *
 * The current heading follows whichever the reader did last: moving the cursor
 * or scrolling. Following only the cursor would leave the highlight behind the
 * moment someone scrolls to read, which is most of what an outline is for.
 */
export function createOutlineLink(): OutlineLink {
  let attachedView: EditorView | null = null;
  let current: OutlineSnapshot = DETACHED;
  const listeners = new Set<() => void>();

  const publish = (next: OutlineSnapshot) => {
    const headingsSame = sameHeadings(next.headings, current.headings);
    const annotationsSame = sameAnnotations(next.annotations, current.annotations);
    if (next.attached === current.attached && next.current === current.current && headingsSame && annotationsSame) {
      return;
    }
    // Keep the old arrays when they are unchanged, so a row list keyed on
    // them does not re-render on every cursor move.
    current = {
      ...next,
      headings: headingsSame ? current.headings : next.headings,
      annotations: annotationsSame ? current.annotations : next.annotations,
    };
    for (const listener of listeners) listener();
  };

  const tracker = ViewPlugin.fromClass(
    class {
      headings: OutlineHeading[];
      annotations: Annotations;
      position: number;
      readonly onWindowScroll = () => this.followScroll();

      constructor(readonly view: EditorView) {
        attachedView = view;
        this.headings = readHeadings(view.state);
        this.annotations = readAnnotations(view.state);
        this.position = view.state.selection.main.head;
        this.report();
        window.addEventListener("scroll", this.onWindowScroll, { passive: true });
      }

      update(update: ViewUpdate) {
        if (update.docChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) {
          this.headings = readHeadings(update.state);
          this.annotations = readAnnotations(update.state);
        }
        if (update.selectionSet) this.position = update.state.selection.main.head;
        else if (update.docChanged) this.position = update.changes.mapPos(this.position);
        this.report();
      }

      followScroll() {
        // Measuring layout belongs in a read phase, not in the event itself.
        this.view.requestMeasure({
          read: (view) => topVisiblePosition(view),
          write: (position) => {
            this.position = position;
            this.report();
          },
        });
      }

      report() {
        if (attachedView !== this.view) return;
        publish({
          attached: true,
          headings: this.headings,
          annotations: this.annotations,
          current: currentHeading(this.headings, this.position),
        });
      }

      destroy() {
        window.removeEventListener("scroll", this.onWindowScroll);
        // A newer editor may already have taken over; only the attached one detaches.
        if (attachedView !== this.view) return;
        attachedView = null;
        publish(DETACHED);
      }
    },
    {
      eventHandlers: {
        scroll() {
          this.followScroll();
        },
      },
    },
  );

  return {
    extension: tracker,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => current,
    jump(from) {
      const view = attachedView;
      if (!view) return;
      const position = Math.min(from, view.state.doc.length);
      view.dispatch({
        selection: { anchor: position },
        effects: EditorView.scrollIntoView(position, { y: "start", yMargin: 24 }),
      });
      view.focus();
    },
  };
}
