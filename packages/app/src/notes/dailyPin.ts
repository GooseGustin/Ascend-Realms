/** A dated Daily Note's path: `Core/Daily/YYYY-MM-DD.md`. */
const DAILY_NOTE = /^Core\/Daily\/\d{4}-\d{2}-\d{2}\.md$/;

/** Whether `path` is a dated Daily Note. */
export function isDailyNotePath(path: string): boolean {
  return DAILY_NOTE.test(path);
}

/**
 * Moves a pinned Daily Note forward to today's. A pinned Daily Note means
 * "keep today's plan to hand", so when the day turns over the pin should
 * follow the day instead of staying on the note it was set on.
 *
 * Only an older Daily Note's pin moves. Today's note takes the first such
 * pin's place in the order, and the rest are dropped. If no older Daily Note
 * is pinned, nothing changes. That way, a user who unpinned today's note on
 * purpose is not overruled on the next rescan.
 *
 * @returns the new pin list, and the Daily Notes that lost their pin, which
 *   the caller keeps open as ordinary tabs.
 */
export function rollDailyPin(
  pins: readonly string[],
  todayPath: string,
): { pins: string[]; unpinned: string[] } {
  const unpinned = pins.filter((pin) => pin !== todayPath && DAILY_NOTE.test(pin));
  if (unpinned.length === 0) return { pins: [...pins], unpinned: [] };

  const next: string[] = [];
  for (const pin of pins) {
    if (pin === unpinned[0]) {
      if (!next.includes(todayPath)) next.push(todayPath);
    } else if (!unpinned.includes(pin) && !next.includes(pin)) {
      next.push(pin);
    }
  }
  return { pins: next, unpinned };
}
