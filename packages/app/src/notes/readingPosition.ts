import type { ReadingPosition } from "../api";

/**
 * Where the reader left a note: the editor's scroll offset and its selection.
 * The map is the view state's `positions`, keyed by note path.
 */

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
