/**
 * Which notes the user locked read-only in the editor. The map is the view
 * state's `locked`, keyed by vault path, and it is an editor guard only: the
 * Service and the other widgets (Task Pool, Capture, Yesterday, Flashcards)
 * still write to a locked note, and the editor reloads what they write.
 */

/** The most locked notes kept; the oldest go first. Matches the Service. */
export const MAX_LOCKED = 500;

/**
 * `locked` with `path` locked (`on`) or unlocked. A lock goes to the end, so a
 * note locked again counts as the newest when the cap trims the oldest.
 */
export function withLock(
  locked: Record<string, true>,
  path: string,
  on: boolean,
): Record<string, true> {
  const others = Object.entries(locked).filter(([key]) => key !== path);
  // Built with fromEntries, not assignment: a path is user text.
  return Object.fromEntries(on ? [...others, [path, true as const]].slice(-MAX_LOCKED) : others);
}

/**
 * `locked` without the notes that are no longer in `files`, so a note deleted
 * or moved outside Ascend does not leave a lock behind. Returns the same
 * object when nothing is dropped.
 */
export function pruneLocked(locked: Record<string, true>, files: readonly string[]): Record<string, true> {
  const live = new Set(files);
  const kept = Object.entries(locked).filter(([path]) => live.has(path));
  return kept.length === Object.keys(locked).length ? locked : Object.fromEntries(kept);
}
