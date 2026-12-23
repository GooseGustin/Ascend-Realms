import { useEffect, useState } from "react";
import { toSpeechSegments } from "./speechText";
import type { ReadAloud } from "./useReadAloud";

/** Marks text in a rendered panel as readable aloud. */
export const READABLE_ATTRIBUTE = "data-readable";

/** Where the bar floats and what its two buttons would read. */
interface Pick {
  top: number;
  left: number;
  highlighted: string;
  /** The whole readable block the selection starts in, and where in it. */
  block: string | null;
  offset: number;
}

/** Reads the page's selection if it lies inside readable text, else null. */
function pickFromSelection(): Pick | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const block = start?.closest(`[${READABLE_ATTRIBUTE}]`) ?? null;
  if (!block) return null;
  const before = document.createRange();
  before.selectNodeContents(block);
  before.setEnd(range.startContainer, range.startOffset);
  const box = range.getBoundingClientRect();
  return {
    top: box.top,
    left: box.left,
    highlighted: selection.toString(),
    block: block.textContent ?? "",
    offset: before.toString().length,
  };
}

/**
 * The same two Read actions the editor's selection bar has, for a selection
 * in a rendered panel such as Triage, where there is no editor. "Read from
 * here" runs to the end of the block the selection starts in, which is the
 * whole of what that panel shows as one item.
 */
export function ReadSelectionBar({ reader }: { reader: ReadAloud }) {
  const [pick, setPick] = useState<Pick | null>(null);

  useEffect(() => {
    const update = () => setPick(pickFromSelection());
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);

  if (!pick || !reader.supported) return null;
  // On mousedown, so the click does not collapse the selection it acts on.
  const act = (segmentsOf: () => ReturnType<typeof toSpeechSegments>) => (event: { preventDefault: () => void }) => {
    event.preventDefault();
    reader.start(segmentsOf());
  };
  return (
    <div
      className="read-selection-bar"
      role="group"
      aria-label="Read the selection"
      style={{ top: Math.max(4, pick.top - 36), left: Math.max(4, pick.left) }}
    >
      <button type="button" onMouseDown={act(() => toSpeechSegments(pick.highlighted))}>
        Read highlighted
      </button>
      <button
        type="button"
        onMouseDown={act(() => toSpeechSegments(pick.block ?? "", { from: pick.offset }))}
      >
        Read from here
      </button>
    </div>
  );
}
