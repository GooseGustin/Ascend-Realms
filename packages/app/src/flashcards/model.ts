import type { CardGrade, ScheduledCard } from "@ascend/shared";
import { CARD_GRADES } from "@ascend/shared";

/**
 * The pure parts of the Flashcards widget (ADR-0034, #76): what a grade is
 * called, which key gives it, and how an interval and a Card's origin read.
 */

/** The grade each of the keys 1 to 4 gives, in FSRS's own order. */
export const GRADE_KEYS: Readonly<Record<string, CardGrade>> = Object.fromEntries(
  CARD_GRADES.map((grade, index) => [String(index + 1), grade]),
);

/** A grade as a button names it. */
export const GRADE_LABELS: Readonly<Record<CardGrade, string>> = {
  again: "Again",
  hard: "Hard",
  good: "Good",
  easy: "Easy",
};

/** The key that gives a grade: `again` is 1, `easy` is 4. */
export function gradeKey(grade: CardGrade): string {
  return String(CARD_GRADES.indexOf(grade) + 1);
}

/**
 * An interval the Service reports in minutes, as a grade button shows it:
 * `1m`, `10m`, `3h`, `4d`, `2mo`, `1y`. The unit is the largest that still
 * leaves a whole number of at least one, so `90` minutes reads `2h`, rounded.
 */
export function formatInterval(minutes: number): string {
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)}h`;
  const days = hours / 24;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${Math.round((days / 365) * 10) / 10}y`;
}

/** The note's file name without its folder or `.md`. */
function noteName(path: string): string {
  const file = path.split("/").pop() ?? path;
  return file.replace(/\.md$/, "");
}

/** Where a Card came from, as the line under its answer reads: `note › heading`. */
export function cardOrigin(card: Pick<ScheduledCard, "path" | "headings">): string {
  const heading = card.headings.at(-1);
  return heading ? `${noteName(card.path)} › ${heading}` : noteName(card.path);
}

/** A retention share (0 to 1) as the summary shows it; a dash when nothing has been reviewed. */
export function formatRetention(retention: number | undefined): string {
  return retention === undefined ? "—" : `${Math.round(retention * 100)}%`;
}
