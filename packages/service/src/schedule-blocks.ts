import type { Database } from "bun:sqlite";
import type { CalendarBlock, IsoDate } from "@ascend/shared";

/**
 * The Schedule blocks that fall in `[from, to]`, for `calendar.range`.
 *
 * This is the seam the Schedule slice (#149) replaces. It lives in its own
 * file so that slice can rewrite it without touching the calendar query.
 * `realm` is the Realm folder to filter by, or `null` for every block.
 */
export async function queryScheduleBlocks(
  _context: { vault: string; database: Database },
  _from: IsoDate,
  _to: IsoDate,
  _realm: string | null,
): Promise<CalendarBlock[]> {
  return [];
}
