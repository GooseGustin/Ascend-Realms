/**
 * Card grammar (ADR-0034, CONTEXT.md "Card").
 *
 * A Card is a line in an ordinary Note, written in syntax Anki already uses:
 *
 * | Line                                   | Cards                         |
 * |----------------------------------------|-------------------------------|
 * | `front :: back`                        | one, side `fwd`               |
 * | `front ::: back`                       | two, sides `fwd` and `rev`    |
 * | `… {{c1::answer}} … {{c2::ans::hint}}` | one per distinct `cN`         |
 * | `[^cN]: front :: back`                 | one, side `fwd` (`:::`: two)  |
 *
 * The last form is how the editor's Card button stores a Q/A Card: a footnote
 * definition in the note's footnotes area, with a `[^cN]` marker in the text it
 * came from. Its identity is the `^blockid` ending the definition line, like
 * any other Card's. A footnote definition without a spaced `::` is an ordinary
 * footnote, and the older sibling-line forms above keep working.
 *
 * This is the only definition of the grammar. The Service's indexer reads Cards
 * with it, and the editor's Card button (issue #79) writes them with it, so the
 * line a user makes from the toolbar is always a line the index will find.
 *
 * Rules a reader of the vault needs to know:
 *
 * - The `::` or `:::` separator must have whitespace on both sides. That keeps
 *   prose such as `std::vector`, `Foo::Bar` and every URL out of the index: a URL
 *   holds no whitespace, so a `::` inside one (`http://[::1]:8080`,
 *   `https://host/a::b`) can never be a separator. `front::back`, with no
 *   spaces, is therefore not a Card.
 * - `==text==` is a highlight and never a cloze; the highlight button and the
 *   Highlights panel own it.
 * - Inline code, fenced code (at any indent) and indented code blocks are
 *   never Cards, so a note can quote the syntax.
 * - Headings are structure, never Cards; they become a Card's heading context.
 * - A line with a cloze is a cloze line only; a `::` on it is text.
 */

import { BLOCK_ID_PATTERN } from "./block-id.js";

/**
 * Which way round a Card is asked: `fwd` and `rev` for `::` and `:::` lines,
 * `cN` for the cloze numbered N.
 */
export type CardSide = "fwd" | "rev" | `c${number}`;

/** One Card as its line defines it. */
export interface CardFace {
  side: CardSide;
  /** What is asked. A cloze front shows its blank as `[...]`, or `[hint]`. */
  front: string;
  /** The answer. A cloze back is the whole line with every answer filled in. */
  back: string;
}

/** What one line holds: its block id, when it has one, and its Cards. */
export interface CardLine {
  /** The line's six-character `^blockid`, or undefined for a Card not yet reviewed. */
  blockId: string | undefined;
  /** The `id` of `[^id]:` when the line is a footnote definition; absent otherwise. */
  footnoteId?: string;
  /** Empty when the line is not a Card. */
  cards: CardFace[];
}

/** One Card found in a note, with where it sits. */
export interface FoundCard extends CardFace {
  /** 1-based, counting every line of the file, frontmatter included. */
  line: number;
  /**
   * The line exactly as written. It is the identity of a Card that has no block
   * id yet: ADR-0034 keys such a Card by note path plus line text.
   */
  text: string;
  blockId: string | undefined;
  /**
   * For a footnote-definition Card, the 1-based line of its `[^id]` marker in
   * the text, the passage the Card came from. Absent for every other Card, and
   * when the marker is missing. `headings` then are the ones above the marker.
   */
  refLine?: number;
  /** The headings above the Card (above its marker, for a footnote Card), outermost first. */
  headings: string[];
}

/** One Card as `GET /api/cards` returns it, read from the Service's index. */
export interface IndexedCard extends CardFace {
  /** Vault-relative POSIX path of the note holding the Card. */
  path: string;
  /** 1-based line number in that note. */
  line: number;
  /**
   * The line as written. A Card without a block id is identified by it, so a
   * review of such a Card sends it back (`CardReviewRequest.text`).
   */
  text: string;
  blockId: string | undefined;
  /** See `FoundCard.refLine`: where to open the note for a footnote-definition Card. */
  refLine?: number;
  /** The headings above the Card, outermost first. */
  headings: string[];
}

/** How well a Card was recalled, as the Review Log records it (ADR-0034). */
export type CardGrade = "again" | "hard" | "good" | "easy";

/** Every grade, worst first: the order FSRS numbers them 1 to 4. */
export const CARD_GRADES: readonly CardGrade[] = ["again", "hard", "good", "easy"];

/**
 * Where a Card is in its schedule. `new` has never been reviewed; `learning`
 * is in its (re)learning steps, minutes apart; `review` is spaced by days.
 */
export type CardState = "new" | "learning" | "review";

/**
 * One Card as `GET /api/cards` and `GET /api/cards/queue` return it: the
 * indexed Card plus its line text and its FSRS schedule. The schedule is
 * rebuilt from the Review Log, so none of it is stored anywhere but the vault.
 */
export interface ScheduledCard extends IndexedCard {
  state: CardState;
  /** When the Card is next due, as an ISO timestamp; undefined for a new Card. */
  due: string | undefined;
  /** The interval each grade would give if the Card were reviewed now, in minutes. */
  intervals: Record<CardGrade, number>;
}

/** Today's review queue for a Realm, from `GET /api/cards/queue`. */
export interface CardQueue {
  /**
   * Learning Cards already due, then due review Cards, then new Cards, each
   * group interleaved across notes; learning Cards due later today come last.
   */
  cards: ScheduledCard[];
  /** How many more new Cards the Realm may introduce today, after this queue's. */
  newRemaining: number;
}

/**
 * What the Flashcards widget's summary shows, from `GET /api/cards/stats`:
 * counts over the same Cards (and the same `source`) the queue draws from.
 */
export interface CardStats {
  /** Learning and review Cards in today's queue: what Review would ask first. */
  due: number;
  /** New Cards in today's queue, after the Realm's daily cap. */
  new: number;
  /** Cards that fall due during the next local day, beyond today's queue. */
  tomorrow: number;
  /** Reviews logged in the last 30 days. */
  reviews: number;
  /** The share of those reviews not graded `again`, 0 to 1; undefined when there are none. */
  retention: number | undefined;
}

/** The body of `POST /api/cards/review`. */
export interface CardReviewRequest {
  /** Vault-relative path of the note holding the Card. */
  path: string;
  side: CardSide;
  grade: CardGrade;
  /** The Card's block id, when it has one. Identifies the Card on its own. */
  blockId?: string | undefined;
  /** The line as the client last saw it; required when there is no block id. */
  text?: string | undefined;
  /** Where the client last saw the line, to choose between identical lines. */
  line?: number | undefined;
}

/** What `POST /api/cards/review` answers. */
export interface CardReviewResult {
  path: string;
  side: CardSide;
  grade: CardGrade;
  /** The Card's block id, written by this review when the line had none. */
  blockId: string;
  /** Whether this review wrote the block id into the note. */
  stamped: boolean;
  /** The Review Log note the entry was appended to. */
  logPath: string;
  /** The review's time as logged, to the minute, as an ISO timestamp. */
  reviewedAt: string;
  /** The Card with its new schedule. */
  card: ScheduledCard | undefined;
}

/** The two-way separator. The one-way separator is its first two characters. */
export const REVERSIBLE_SEPARATOR = ":::";
/** The one-way separator, `front :: back`. */
export const SEPARATOR = "::";

/** `{{cN::answer}}` or `{{cN::answer::hint}}`; the `d` flag gives group offsets. */
const CLOZE = /\{\{c(\d+)::(.*?)(?:::(.*?))?\}\}/dg;
/** A separator standing between whitespace, so `a::b` and URLs never match. */
const SEPARATOR_PATTERN = /(?<=\s)(:{2,3})(?=\s)/;
/** List bullet or number, optional checkbox, and any blockquote markers before them. */
const LEADING_MARKER = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[[^\]]\]\s+)?)?/;
/** A footnote definition's opening `[^id]:`, with the space after it. */
const FOOTNOTE_DEFINITION = /^[ \t]*\[\^([^\]\s]+)\]:[ \t]*/;
/** A `[^id]` footnote marker. */
const FOOTNOTE_MARKER = /\[\^([^\]\s]+)\]/g;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*))?$/;
/**
 * A fence at any indent, after any blockquote markers, so a fence nested in a
 * list item is still a fence. Group 2 is the rest of the line: the info string
 * on an opening fence, and nothing but whitespace on a closing one.
 */
export const FENCE = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})(.*)$/;
/** A list item's indent, marker and the spaces after it, which together give its content column. */
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;

/** The column a run of leading whitespace reaches, a tab advancing to the next multiple of four as in CommonMark. */
function columnsOf(prefix: string): number {
  let column = 0;
  for (const character of prefix) column = character === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

/** The column of a line's first non-whitespace character. */
function indentOf(line: string): number {
  return columnsOf(/^[ \t]*/.exec(line)?.[0] ?? "");
}

/**
 * Replaces every inline code span with NUL characters of the same length, so
 * the grammar cannot see a separator or cloze inside one while every offset
 * still points at the same character in the original. A span opens on a run of
 * backticks and closes on the next run of exactly the same length, as in
 * CommonMark; an unmatched run is literal text.
 */
function maskInlineCode(text: string): string {
  let masked = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      masked += text[index];
      index += 1;
      continue;
    }
    let run = 0;
    while (text[index + run] === "`") run += 1;
    let close = -1;
    for (let probe = index + run; probe < text.length; ) {
      if (text[probe] !== "`") {
        probe += 1;
        continue;
      }
      let length = 0;
      while (text[probe + length] === "`") length += 1;
      if (length === run) {
        close = probe;
        break;
      }
      probe += length;
    }
    if (close === -1) {
      masked += text.slice(index, index + run);
      index += run;
      continue;
    }
    masked += "\0".repeat(close + run - index);
    index = close + run;
  }
  return masked;
}

interface Cloze {
  number: number;
  start: number;
  end: number;
  answer: string;
  hint: string | undefined;
}

/** One `{{cN::answer}}` or `{{cN::answer::hint}}` in a line, with where it sits. */
export interface ClozeSpan {
  /** The `N` of `cN`. */
  number: number;
  /** Offset of the opening `{{` in the line. */
  from: number;
  /** Offset just past the closing `}}`. */
  to: number;
  answer: string;
  hint: string | undefined;
}

function findClozes(content: string): Cloze[] {
  const masked = maskInlineCode(content);
  const clozes: Cloze[] = [];
  for (const match of masked.matchAll(CLOZE)) {
    const number = Number(match[1]);
    const indices = match.indices;
    const answerAt = indices?.[2];
    if (!indices || !answerAt || number < 1 || match.index === undefined) continue;
    const hintAt = indices[3];
    clozes.push({
      number,
      start: match.index,
      end: match.index + match[0].length,
      // Read from the original, not the masked copy, so inline code inside an
      // answer comes back as written.
      answer: content.slice(answerAt[0], answerAt[1]),
      hint: hintAt ? content.slice(hintAt[0], hintAt[1]) : undefined,
    });
  }
  return clozes;
}

function renderCloze(content: string, clozes: Cloze[], blank: number | undefined): string {
  let out = "";
  let cursor = 0;
  for (const cloze of clozes) {
    out += content.slice(cursor, cloze.start);
    out += cloze.number === blank ? `[${cloze.hint || "..."}]` : cloze.answer;
    cursor = cloze.end;
  }
  return (out + content.slice(cursor)).trim();
}

function clozeCards(content: string, clozes: Cloze[]): CardFace[] {
  const back = renderCloze(content, clozes, undefined);
  const numbers = [...new Set(clozes.map((cloze) => cloze.number))].sort((a, b) => a - b);
  return numbers.map((number) => ({
    side: `c${number}` as const,
    front: renderCloze(content, clozes, number),
    back,
  }));
}

function separatorCards(content: string): CardFace[] {
  const match = SEPARATOR_PATTERN.exec(maskInlineCode(content));
  if (!match || match.index === undefined) return [];
  const separator = match[1] ?? SEPARATOR;
  const front = content.slice(0, match.index).trim();
  const back = content.slice(match.index + separator.length).trim();
  if (!front || !back) return [];
  const forward: CardFace = { side: "fwd", front, back };
  return separator === REVERSIBLE_SEPARATOR
    ? [forward, { side: "rev", front: back, back: front }]
    : [forward];
}

/** The text of an ATX heading line, or undefined when the line is not one. */
function headingText(line: string): string | undefined {
  const match = HEADING.exec(line);
  if (!match) return undefined;
  return (match[1] ?? "")
    .replace(BLOCK_ID_PATTERN, "")
    .replace(/\s+#+\s*$/, "")
    .trim();
}

/**
 * The part of a Card line that holds the Card: the line without its
 * `^blockid`, its footnote label (`[^c1]:`), its list bullet and its
 * blockquote markers. The Anki export reads a cloze line's text from here.
 */
export function cardLineContent(line: string): string {
  const withoutId = line.replace(BLOCK_ID_PATTERN, "");
  const footnote = FOOTNOTE_DEFINITION.exec(withoutId);
  return footnote
    ? withoutId.slice(footnote[0].length).trimEnd()
    : withoutId.replace(LEADING_MARKER, "").trimEnd();
}

/**
 * The Cards one line makes, ignoring whether it sits in a code fence: use
 * `findCards` for a whole note. A heading makes none.
 */
export function parseCardLine(line: string): CardLine {
  const blockId = BLOCK_ID_PATTERN.exec(line)?.[1];
  if (headingText(line) !== undefined) return { blockId, cards: [] };
  // A footnote definition's body is the Card, never its `[^id]:` label.
  const footnote = FOOTNOTE_DEFINITION.exec(line.replace(BLOCK_ID_PATTERN, ""));
  const content = cardLineContent(line);
  const clozes = findClozes(content);
  const cards = clozes.length ? clozeCards(content, clozes) : separatorCards(content);
  return { blockId, ...(footnote?.[1] ? { footnoteId: footnote[1] } : {}), cards };
}

/**
 * Every Card in a note's lines, skipping code and every line before
 * `startIndex` — the caller passes the index after the frontmatter block, which
 * it finds with the Service's frontmatter reader so the two never disagree.
 * Line numbers count from the top of the file all the same, as Tasks do.
 *
 * Code is never a Card (ADR-0034), so this follows the two CommonMark rules a
 * note most often uses to hold it. A fence opens at any indent, so one nested
 * in a list item hides its contents, and closes on the same character at least
 * as long. An indented code block is a line four columns past where a block
 * may start, when no paragraph is open for it to continue: at the top level
 * that is column four, and inside a list it is four past the list item's
 * content column, so a nested `- term :: definition` stays a Card. A list ends
 * at a line that is not a list item and starts left of its content, when that
 * line follows a blank line or is a heading or a fence.
 */
export function findCards(lines: readonly string[], startIndex = 0): FoundCard[] {
  const found: FoundCard[] = [];
  const headings: { level: number; text: string }[] = [];
  let fence: { marker: string; length: number } | undefined;
  // The content column of the list item the scan is inside, or undefined at the top level.
  let listContent: number | undefined;
  // Whether the previous line was paragraph text, which an indented line continues rather than starting code.
  let paragraphOpen = false;
  // Where each footnote marker first appears, with the headings above it, so a
  // footnote-definition Card (which sits at the end of the note) can say which
  // passage and section it came from.
  const markers = new Map<string, { line: number; headings: string[] }>();

  lines.forEach((line, index) => {
    if (index < startIndex) return;
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      // A fence closes on the same character, at least as long, with nothing after it.
      if (
        fenceMatch?.[1]?.[0] === fence.marker &&
        fenceMatch[1].length >= fence.length &&
        (fenceMatch[2] ?? "").trim() === ""
      ) {
        fence = undefined;
      }
      return;
    }
    if (line.trim() === "") {
      paragraphOpen = false;
      return;
    }

    const indent = indentOf(line);
    if (!paragraphOpen && indent >= (listContent ?? 0) + 4) return;

    // A backtick fence's info string may not hold a backtick; such a line opens inline code instead.
    const fenceRun = fenceMatch?.[1];
    const opensFence =
      fenceRun !== undefined && !(fenceRun.startsWith("`") && (fenceMatch?.[2] ?? "").includes("`"));
    const heading = headingText(line);
    const listItem = LIST_ITEM.exec(line);
    if (listItem) {
      listContent = columnsOf(listItem[0]);
    } else if (
      listContent !== undefined &&
      indent < listContent &&
      (!paragraphOpen || heading !== undefined || opensFence)
    ) {
      listContent = undefined;
    }

    if (opensFence && fenceRun !== undefined) {
      fence = { marker: fenceRun[0] ?? "`", length: fenceRun.length };
      paragraphOpen = false;
      return;
    }
    if (heading !== undefined) {
      const level = /#+/.exec(line)?.[0].length ?? 1;
      while (headings.length && (headings[headings.length - 1]?.level ?? 0) >= level) headings.pop();
      headings.push({ level, text: heading });
      paragraphOpen = false;
      return;
    }
    paragraphOpen = true;

    const { blockId, footnoteId, cards } = parseCardLine(line);
    const trail = headings.map((entry) => entry.text);
    if (footnoteId === undefined) {
      for (const match of maskInlineCode(line).matchAll(FOOTNOTE_MARKER)) {
        const id = match[1] ?? "";
        if (!markers.has(id)) markers.set(id, { line: index + 1, headings: trail });
      }
    }
    const marker = footnoteId === undefined ? undefined : markers.get(footnoteId);
    for (const card of cards) {
      found.push({
        ...card,
        line: index + 1,
        text: line,
        blockId,
        ...(marker ? { refLine: marker.line } : {}),
        headings: marker ? marker.headings : trail,
      });
    }
  });

  return found;
}

/**
 * Every cloze in one line, with its offsets, skipping inline code. The editor's
 * live preview draws each as a pill from this, so what the preview shows as a
 * cloze is exactly what the indexer counts as one.
 */
export function findClozeSpans(line: string): ClozeSpan[] {
  return findClozes(line).map((cloze) => ({
    number: cloze.number,
    from: cloze.start,
    to: cloze.end,
    answer: cloze.answer,
    hint: cloze.hint,
  }));
}

/**
 * The number a new cloze on this line should take: one past the highest
 * already there, so the Card button adds `c2` beside an existing `c1` rather
 * than folding the new blank into the old Card. A cloze written inside inline
 * code is not one, so it is skipped the way the indexer skips it.
 */
export function nextClozeNumber(line: string): number {
  let highest = 0;
  for (const cloze of findClozes(line)) highest = Math.max(highest, cloze.number);
  return highest + 1;
}
