import { Facet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { toSpeechSegments, type SpeechSegment } from "./speechText";

/**
 * Read aloud inside the editor: the highlight on the sentence being spoken,
 * and the two actions the selection bar offers.
 *
 * The actions are a facet so `annotations.ts`, which draws the floating bar,
 * need not know about React or the speech engine: the editor component
 * provides them, and the bar shows the buttons only where they are provided.
 */

/** What the selection bar can ask for. */
export interface ReadAloudActions {
  /** Speak the selection. */
  readHighlighted: (view: EditorView) => void;
  /** Speak from the selection's start to the end of the note. */
  readFromHere: (view: EditorView) => void;
}

/** Where the selection bar's Read actions come from; none means it shows none. */
export const readAloudActions = Facet.define<ReadAloudActions, ReadAloudActions | null>({
  combine: (values) => values[0] ?? null,
});

/** Marks the sentence being spoken, or clears the mark with null. */
export const setReading = StateEffect.define<{ from: number; to: number } | null>();

const readingField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setReading)) continue;
      if (!effect.value) return Decoration.none;
      const length = transaction.state.doc.length;
      const from = Math.min(effect.value.from, length);
      const to = Math.min(effect.value.to, length);
      return to > from ? Decoration.set([Decoration.mark({ class: "cm-reading" }).range(from, to)]) : Decoration.none;
    }
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The extension that draws the current sentence. */
export const readingHighlight: Extension = readingField;

/**
 * Shows `segment` as the sentence being spoken and scrolls it into view, or
 * clears the highlight for null. The scroll only moves when the sentence is
 * off screen, with a margin so it never sits against the edge.
 */
export function showReading(view: EditorView, segment: SpeechSegment | null): void {
  if (!segment) {
    view.dispatch({ effects: setReading.of(null) });
    return;
  }
  view.dispatch({
    effects: [
      setReading.of({ from: segment.from, to: segment.to }),
      EditorView.scrollIntoView(segment.from, { y: "nearest", yMargin: 80 }),
    ],
  });
}

/** The sentences to speak for the editor's current selection, for "Read". */
export function highlightedSegments(view: EditorView): SpeechSegment[] {
  const { from, to } = view.state.selection.main;
  if (to <= from) return [];
  const found = toSpeechSegments(view.state.doc.toString(), { from, to });
  return found.length > 0 ? found : codeSegments(view, from, to);
}

/** The sentences from the selection's start (or the cursor) to the end of the note. */
export function segmentsFromHere(view: EditorView): SpeechSegment[] {
  const { from } = view.state.selection.main;
  const found = toSpeechSegments(view.state.doc.toString(), { from });
  return found.length > 0 ? found : codeSegments(view, from, view.state.doc.length);
}

/**
 * Reading skips fenced code, because a note read from the top should not recite
 * code. Selecting code and pressing Read is a plain request to hear it, so when
 * nothing else in the range can be spoken, the selected text is read as it is.
 */
function codeSegments(view: EditorView, from: number, to: number): SpeechSegment[] {
  return toSpeechSegments(view.state.doc.sliceString(from, to)).map((segment) => ({
    ...segment,
    from: segment.from + from,
    to: segment.to + from,
  }));
}
