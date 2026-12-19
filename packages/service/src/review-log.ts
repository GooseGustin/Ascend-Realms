import type { CardGrade, CardSide } from "@ascend/shared";
import { localDateString } from "@ascend/shared";

/**
 * The Review Log's grammar (ADR-0034). One note per local day,
 * `Core/Reviews/YYYY-MM-DD.md`, one line per review:
 *
 * ```markdown
 * - 14:32 good c1 [[Studying/Anatomy/Upper limb#^a1b2c3]]
 * ```
 *
 * Local time to the minute, grade, side, and a path-qualified wiki link to the
 * Card's line. The link is an ordinary wiki link on purpose: ADR-0030's rename
 * pass rewrites it when the note moves, which is what keeps a Card's history
 * attached to it. Pure functions only; the indexer reads with them and the
 * review operation writes with them, so the two can never disagree.
 */

/** The folder every Review Log note lives in. */
export const REVIEW_LOG_FOLDER = "Core/Reviews/";

/** One review as a Review Log line records it. */
export interface ReviewEntry {
  /** Local time of the review, to the minute, as epoch milliseconds. */
  at: number;
  grade: CardGrade;
  side: CardSide;
  /** Vault-relative path of the note holding the Card, with its `.md`. */
  notePath: string;
  blockId: string;
}

const ENTRY =
  /^\s*[-*+]\s+(\d{2}):(\d{2})\s+(again|hard|good|easy)\s+(fwd|rev|c[1-9]\d*)\s+\[\[([^\]|#]+)#\^([A-Za-z0-9]{6})(?:\|[^\]]*)?\]\]\s*$/;
const LOG_NAME = /^Core\/Reviews\/(\d{4})-(\d{2})-(\d{2})\.md$/;

/** Whether a vault path is a Review Log note. */
export function isReviewLogPath(notePath: string): boolean {
  return notePath.startsWith(REVIEW_LOG_FOLDER);
}

/** The Review Log note for the local day `at` falls on. */
export function reviewLogPath(at: number): string {
  return `${REVIEW_LOG_FOLDER}${localDateString(new Date(at))}.md`;
}

/** `at` rounded down to the minute, the precision the Review Log keeps. */
export function toLoggedMinute(at: number): number {
  const date = new Date(at);
  date.setSeconds(0, 0);
  return date.getTime();
}

/**
 * The line a review appends. The link drops `.md`, as Obsidian writes one, and
 * keeps the full path so a same-named note in another folder is never meant.
 */
export function formatReviewEntry(entry: ReviewEntry): string {
  const date = new Date(entry.at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const target = entry.notePath.replace(/\.md$/, "");
  return `- ${time} ${entry.grade} ${entry.side} [[${target}#^${entry.blockId}]]`;
}

/**
 * Every well-formed entry in one Review Log note, in file order. The date
 * comes from the file name, so a note outside `Core/Reviews/` or with any
 * other name yields nothing. A line that does not parse is not an entry and
 * is skipped: the note is the user's, and a hand-written remark in it must not
 * stop the rest of the log from counting.
 */
export function parseReviewLog(logPath: string, content: string): ReviewEntry[] {
  const name = LOG_NAME.exec(logPath);
  if (!name) return [];
  const [year, month, day] = [Number(name[1]), Number(name[2]), Number(name[3])];
  const entries: ReviewEntry[] = [];
  for (const line of content.split(/\r?\n/)) {
    const match = ENTRY.exec(line);
    if (!match) continue;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) continue;
    const target = (match[5] ?? "").trim();
    entries.push({
      at: new Date(year, month - 1, day, hours, minutes).getTime(),
      grade: match[3] as CardGrade,
      side: match[4] as CardSide,
      notePath: target.endsWith(".md") ? target : `${target}.md`,
      blockId: match[6] ?? "",
    });
  }
  return entries;
}
