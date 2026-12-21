import { FENCE } from "@ascend/shared";

/** How many top-level checkboxes a note has, finished and not. */
export interface TaskProgress {
  done: number;
  open: number;
}

/** A top-level list item with a checkbox: no indent, any bullet or ordered marker. */
const TOP_LEVEL_BOX = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX>])\](?:[ \t]|$)/;

/**
 * The completion of a note's top-level checkboxes, read from its text.
 *
 * Only unindented items count, so ticking a subtask never moves the bar. A
 * deferred box (`[>]`) is left out of both counts: it is not this note's job
 * any more, and counting it as open would stall a Daily at 90%. Code fences
 * are skipped, and a note that opts out of tasks (`tasks: false` in its
 * frontmatter) has no progress at all. Computed from the draft, so the bar
 * follows typing rather than waiting for a save and a reindex.
 *
 * @param body The note without its frontmatter.
 * @param head The frontmatter block, or an empty string.
 */
export function taskProgress(body: string, head = ""): TaskProgress {
  const progress: TaskProgress = { done: 0, open: 0 };
  if (/^tasks:[ \t]*false[ \t]*$/m.test(head)) return progress;
  let fence: { char: string; length: number } | undefined;
  for (const line of body.split(/\r?\n/)) {
    const match = FENCE.exec(line);
    if (match) {
      const marker = match[1] ?? "";
      const char = marker.charAt(0);
      if (!fence) fence = { char, length: marker.length };
      else if (char === fence.char && marker.length >= fence.length && (match[2] ?? "").trim() === "") fence = undefined;
      continue;
    }
    if (fence) continue;
    const box = TOP_LEVEL_BOX.exec(line)?.[1];
    if (box === undefined || box === ">") continue;
    if (box === " ") progress.open += 1;
    else progress.done += 1;
  }
  return progress;
}

/**
 * A thin bar under the note path showing how much of the note's top-level
 * checklist is done: the todos, or the study coverage, in one glance. It has
 * no number on purpose, only motion, and it is absent when the note has no
 * top-level checkboxes. Screen readers get the counts through the progressbar
 * role.
 */
export function NoteProgress({ body, head }: { body: string; head: string }) {
  const { done, open } = taskProgress(body, head);
  const total = done + open;
  if (total === 0) return null;
  return (
    <div
      className="note-progress"
      role="progressbar"
      aria-label="Top-level tasks done"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${total} top-level tasks done`}
    >
      <div className="note-progress-fill" style={{ width: `${(done / total) * 100}%` }} />
    </div>
  );
}
