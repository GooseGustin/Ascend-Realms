/**
 * Arrow-key movement in the file tree, as a pure function.
 *
 * It follows the WAI-ARIA tree pattern: Up and Down step through the visible
 * rows, Home and End jump to either end, Right opens a closed folder or steps
 * into an open one, and Left closes an open folder or climbs to the parent.
 * The explorer reads each row's level and expanded state off the DOM and does
 * what this returns, so the rules can be tested without rendering a tree.
 */

/** What the movement rules need to know about one visible row. */
export interface TreeRow {
  /** 1-based depth, as `aria-level` carries it. */
  level: number;
  /** `true` or `false` for a folder; `undefined` for a note. */
  expanded: boolean | undefined;
}

/** Move focus to a row, or open/close a folder in place. */
export type TreeMove = { focus: number } | { toggle: number } | null;

/** What pressing `key` on row `index` should do, or `null` to let the key through. */
export function treeKeyMove(rows: readonly TreeRow[], index: number, key: string): TreeMove {
  const row = rows[index];
  if (!row) return null;
  const last = rows.length - 1;

  switch (key) {
    case "ArrowDown":
      return { focus: Math.min(index + 1, last) };
    case "ArrowUp":
      return { focus: Math.max(index - 1, 0) };
    case "Home":
      return { focus: 0 };
    case "End":
      return { focus: last };
    case "ArrowRight":
      if (row.expanded === false) return { toggle: index };
      if (row.expanded === true && (rows[index + 1]?.level ?? 0) > row.level)
        return { focus: index + 1 };
      return null;
    case "ArrowLeft": {
      if (row.expanded === true) return { toggle: index };
      for (let parent = index - 1; parent >= 0; parent -= 1) {
        if ((rows[parent]?.level ?? row.level) < row.level) return { focus: parent };
      }
      return null;
    }
    default:
      return null;
  }
}
