import type { ReadingPosition } from "../api";

/**
 * Where the reader left a note: the editor's scroll offset and its selection.
 * The map is the view state's `positions`, keyed by note path.
 *
 * The logic is here, apart from CodeMirror and the DOM, because happy-dom does
 * no layout: everything below talks to a small structural view, which a test
 * fakes and the real `EditorView` satisfies.
 */

/** The most notes whose position is kept; the oldest go first. Matches the Service. */
export const MAX_POSITIONS = 200;

/** The slice of an `EditorView` this module reads and writes. */
export interface PositionView {
  scrollDOM: { scrollTop: number };
  state: { doc: { length: number }; selection: { main: { anchor: number; head: number } } };
  dispatch: (spec: { selection: { anchor: number; head: number } }) => void;
}

/** What the reader is looking at now. */
export function capturePosition(view: PositionView): ReadingPosition {
  const { anchor, head } = view.state.selection.main;
  return { scrollTop: Math.max(0, view.scrollDOM.scrollTop), anchor, head };
}

/**
 * `position` with the selection pulled inside a document of `length`
 * characters. The file may have changed on disk since it was saved, and a
 * selection past the end would make CodeMirror throw.
 */
export function clampPosition(position: ReadingPosition, length: number): ReadingPosition {
  const inside = (offset: number) => Math.max(0, Math.min(Math.floor(offset), length));
  return {
    scrollTop: Math.max(0, position.scrollTop),
    anchor: inside(position.anchor),
    head: inside(position.head),
  };
}

/**
 * `positions` with `path` set to `position` and made the newest entry, trimmed
 * to `MAX_POSITIONS` so the view state does not grow without bound.
 */
export function withPosition(
  positions: Record<string, ReadingPosition>,
  path: string,
  position: ReadingPosition,
): Record<string, ReadingPosition> {
  const others = Object.entries(positions).filter(([key]) => key !== path);
  // Built with fromEntries, not assignment: a path is user text.
  return Object.fromEntries([...others, [path, position]].slice(-MAX_POSITIONS));
}

/**
 * `positions` without the notes that are no longer in `files`, so a note that
 * was deleted or moved outside Ascend does not leave an entry behind. Returns
 * the same object when nothing is dropped.
 */
export function prunePositions(
  positions: Record<string, ReadingPosition>,
  files: readonly string[],
): Record<string, ReadingPosition> {
  const live = new Set(files);
  const kept = Object.entries(positions).filter(([path]) => live.has(path));
  return kept.length === Object.keys(positions).length ? positions : Object.fromEntries(kept);
}

/** The frame scheduler a restore waits on; the browser's, or a test's. */
export interface FrameClock {
  request: (callback: () => void) => number;
  cancel: (id: number) => void;
}

/** A restore in flight. */
export interface Restore {
  /** Stops any pending pass; the reader's own movement calls this. */
  cancel: () => void;
  /** True once every pass has run or the restore was cancelled. */
  readonly done: boolean;
}

/**
 * Puts the reader back where they were, once the note is in the editor.
 *
 * Decorations and widgets (images, tables, math) change line heights as they
 * lay out, so the scroll offset that was right a moment ago is not right now:
 * the position is applied at once, and again on each of the next two frames,
 * by which time the first measure has landed. A pass that finds the reader has
 * moved (`moved()`) does nothing and ends the restore, so it never fights them.
 *
 * The scroll offset is written to the scroller, not asked of
 * `scrollIntoView`: the offset is what was saved, and a line near the top of
 * the saved view would otherwise be re-centred and drift by a few pixels.
 */
export function startRestore(
  view: PositionView,
  saved: ReadingPosition,
  clock: FrameClock,
  moved: () => boolean,
): Restore {
  let passes = 0;
  let frame: number | undefined;
  let finished = false;

  const apply = () => {
    const target = clampPosition(saved, view.state.doc.length);
    const current = view.state.selection.main;
    if (current.anchor !== target.anchor || current.head !== target.head) {
      view.dispatch({ selection: { anchor: target.anchor, head: target.head } });
    }
    view.scrollDOM.scrollTop = target.scrollTop;
  };

  const next = () => {
    frame = undefined;
    if (finished) return;
    if (moved()) {
      finished = true;
      return;
    }
    apply();
    passes += 1;
    if (passes >= 3) {
      finished = true;
      return;
    }
    frame = clock.request(next);
  };

  // The first pass is synchronous, so a note whose layout is already known
  // appears in place rather than flashing at the top.
  next();

  return {
    cancel() {
      finished = true;
      if (frame !== undefined) clock.cancel(frame);
      frame = undefined;
    },
    get done() {
      return finished;
    },
  };
}
