import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Database } from "bun:sqlite";
import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card as FsrsCard,
  type Grade,
} from "ts-fsrs";
import type {
  CardGrade,
  CardQueue,
  CardReviewResult,
  CardSide,
  CardStats,
  CardState,
  IndexedCard,
  ScheduledCard,
} from "@ascend/shared";
import { BLOCK_ID_PATTERN, CARD_GRADES, findCards, localDateString } from "@ascend/shared";
import { locateFrontmatter } from "./frontmatter.js";
import { type CardQuery, queryCards, queryRealms, reindexNote } from "./indexer.js";
import { OperationError, type OperationContext } from "./operations.js";
import {
  formatReviewEntry,
  REVIEW_LOG_FOLDER,
  reviewLogPath,
  toLoggedMinute,
  type ReviewEntry,
} from "./review-log.js";
import { generateUniqueBlockId, parseFrontmatter, readTextIfExists, writeFileAtomic } from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";
import { withFileLocks } from "./write-lock.js";

/**
 * Card reviews and FSRS scheduling (ADR-0034).
 *
 * The Review Log notes are the only durable record. The indexer reads their
 * entries into `review_log`; this module replays those entries through FSRS
 * into `card_schedule`, and a review appends one entry and applies it to the
 * schedule incrementally. Replaying from nothing and applying reviews one at a
 * time run the same function on the same inputs (the logged minute, not the
 * wall clock), which is why a deleted cache rebuilds to identical due dates.
 */

/**
 * FSRS with its default weights and a desired retention of 0.9, as ADR-0034
 * fixes. Fuzz is off: it draws a random interval, and a schedule rebuilt from
 * the log must come out exactly as it went in.
 */
const scheduler = fsrs(generatorParameters({ request_retention: 0.9, enable_fuzz: false }));

/** At most this many new Cards are introduced per Realm per local day. */
export const NEW_CARDS_PER_DAY = 20;

const RATINGS: Record<CardGrade, Grade> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

const SIDE = /^(?:fwd|rev|c[1-9]\d*)$/;

/** What a review operation needs: the operation context plus a clock tests can set. */
export interface ReviewContext extends OperationContext {
  /** Epoch milliseconds; `Date.now` when absent. */
  now?: (() => number) | undefined;
}

interface ScheduleRow {
  note_path: string;
  block_id: string;
  side: string;
  due: number;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  last_review: number;
  first_day: string;
}

function toFsrsCard(row: ScheduleRow): FsrsCard {
  return {
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state as State,
    last_review: new Date(row.last_review),
  };
}

function readRow(database: Database, notePath: string, blockId: string, side: string): ScheduleRow | undefined {
  return (
    (database
      .query("SELECT * FROM card_schedule WHERE note_path = ? AND block_id = ? AND side = ?")
      .get(notePath, blockId, side) as ScheduleRow | null) ?? undefined
  );
}

/**
 * Applies one logged review to the schedule. A review timed before the Card's
 * last one (a clock set back, a hand-edited log) is treated as happening at
 * that last review, so FSRS never sees time run backwards; replay and the
 * incremental path both pass through here, so they agree on it.
 */
function applyEntry(database: Database, entry: ReviewEntry): void {
  const row = readRow(database, entry.notePath, entry.blockId, entry.side);
  const card = row ? toFsrsCard(row) : createEmptyCard(new Date(entry.at));
  const at = new Date(Math.max(entry.at, row?.last_review ?? entry.at));
  const next = scheduler.next(card, at, RATINGS[entry.grade]).card;
  database.run(
    `INSERT OR REPLACE INTO card_schedule
       (note_path, block_id, side, due, stability, difficulty, elapsed_days, scheduled_days,
        learning_steps, reps, lapses, state, last_review, first_day)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.notePath,
      entry.blockId,
      entry.side,
      next.due.getTime(),
      next.stability,
      next.difficulty,
      next.elapsed_days,
      next.scheduled_days,
      next.learning_steps,
      next.reps,
      next.lapses,
      next.state,
      at.getTime(),
      row?.first_day ?? localDateString(new Date(entry.at)),
    ],
  );
}

/**
 * A digest of the Review Log as the index holds it: every log note's path and
 * content hash, optionally leaving one out. Comparing it with the digest the
 * schedule was replayed from is how a changed log is noticed without reading
 * any file.
 */
function logSignature(database: Database, except?: string | undefined): string {
  const rows = database
    .query(
      `SELECT path, hash FROM notes
        WHERE substr(path, 1, length(?1)) = ?1 AND path <> ?2
        ORDER BY path`,
    )
    .all(REVIEW_LOG_FOLDER, except ?? "") as { path: string; hash: string }[];
  return Bun.hash(rows.map((row) => `${row.path}\0${row.hash}`).join("\n")).toString(16);
}

function storeSignature(database: Database, signature: string): void {
  database.run("INSERT OR REPLACE INTO card_replay (id, signature) VALUES (1, ?)", [signature]);
}

/**
 * Brings the schedule in line with the Review Log, replaying every entry in
 * date order when the log changed since the last replay: a cache rebuilt from
 * nothing, a log edited in Obsidian, or a rename whose link rewrite touched
 * the log. Otherwise it costs one small query.
 *
 * Entries are replayed whether or not their Card still exists. One whose line
 * was deleted leaves a schedule row nothing joins to, so it changes no answer;
 * keeping it means a line restored from git gets its history back.
 */
export function ensureSchedule(database: Database): void {
  const signature = logSignature(database);
  const stored = database.query("SELECT signature FROM card_replay WHERE id = 1").get() as {
    signature: string;
  } | null;
  if (stored?.signature === signature) return;
  database.transaction(() => {
    database.run("DELETE FROM card_schedule");
    const entries = database
      .query(
        `SELECT at, grade, side, note_path AS notePath, block_id AS blockId
           FROM review_log ORDER BY log_path, seq`,
      )
      .all() as ReviewEntry[];
    for (const entry of entries) applyEntry(database, entry);
    storeSignature(database, signature);
  })();
}

function stateOf(state: State): CardState {
  if (state === State.New) return "new";
  return state === State.Review ? "review" : "learning";
}

function withSchedule(card: IndexedCard, row: ScheduleRow | undefined, now: number): ScheduledCard {
  const at = new Date(Math.max(now, row?.last_review ?? now));
  const preview = scheduler.repeat(row ? toFsrsCard(row) : createEmptyCard(at), at);
  const intervals = Object.fromEntries(
    CARD_GRADES.map((grade) => [
      grade,
      Math.max(0, Math.round((preview[RATINGS[grade]].card.due.getTime() - at.getTime()) / 60_000)),
    ]),
  ) as Record<CardGrade, number>;
  return {
    ...card,
    state: row ? stateOf(row.state as State) : "new",
    due: row ? new Date(row.due).toISOString() : undefined,
    intervals,
  };
}

const scheduleKey = (notePath: string, blockId: string, side: string): string =>
  `${notePath}\0${blockId}\0${side}`;

/**
 * The Cards `queryCards` answers, each with its schedule: state, due date and
 * the interval every grade would give at `now`. A Card without a block id has
 * never been reviewed, so it is new.
 */
export function queryScheduledCards(database: Database, query: CardQuery, now: number): ScheduledCard[] {
  ensureSchedule(database);
  const realmPrefix = `${query.realm}/`;
  const rows = database
    .query("SELECT * FROM card_schedule WHERE substr(note_path, 1, length(?1)) = ?1")
    .all(realmPrefix) as ScheduleRow[];
  const byKey = new Map(rows.map((row) => [scheduleKey(row.note_path, row.block_id, row.side), row]));
  return queryCards(database, query).map((card) =>
    withSchedule(card, card.blockId ? byKey.get(scheduleKey(card.path, card.blockId, card.side)) : undefined, now),
  );
}

/**
 * Takes one Card from each note in turn, keeping each note's own order, so a
 * session does not drill one lecture's Cards back to back.
 */
function interleave(cards: ScheduledCard[]): ScheduledCard[] {
  const byNote = new Map<string, ScheduledCard[]>();
  for (const card of cards) {
    const list = byNote.get(card.path);
    if (list) list.push(card);
    else byNote.set(card.path, [card]);
  }
  const queues = [...byNote.values()];
  const out: ScheduledCard[] = [];
  for (let round = 0; out.length < cards.length; round += 1) {
    for (const queue of queues) {
      const card = queue[round];
      if (card) out.push(card);
    }
  }
  return out;
}

const byDue = (left: ScheduledCard, right: ScheduledCard): number =>
  Date.parse(left.due ?? "") - Date.parse(right.due ?? "");

/**
 * Today's queue for a Realm, narrowed by `source` as `GET /api/cards` is:
 * learning Cards already due, then review Cards due by the end of the local
 * day, then new Cards, each group interleaved across notes. Learning Cards due
 * later today come last, so a client can wait for them without asking again.
 *
 * New Cards are capped at {@link NEW_CARDS_PER_DAY} per Realm per day. The cap
 * counts every Card in the Realm first reviewed today, whatever `source` this
 * queue asks for, so two decks in one Realm share one allowance.
 */
export function queryCardQueue(database: Database, query: CardQuery, now: number): CardQueue {
  const cards = queryScheduledCards(database, query, now);
  const endOfDay = new Date(now);
  endOfDay.setHours(24, 0, 0, 0);
  const introduced = database
    .query(
      `SELECT COUNT(*) AS count FROM card_schedule
        WHERE substr(note_path, 1, length(?1)) = ?1 AND first_day = ?2`,
    )
    .get(`${query.realm}/`, localDateString(new Date(now))) as { count: number };
  const allowance = Math.max(0, NEW_CARDS_PER_DAY - introduced.count);

  const dueAt = (card: ScheduledCard) => Date.parse(card.due ?? "");
  const learningNow = cards.filter((card) => card.state === "learning" && dueAt(card) <= now).sort(byDue);
  const learningLater = cards
    .filter((card) => card.state === "learning" && dueAt(card) > now && dueAt(card) < endOfDay.getTime())
    .sort(byDue);
  const due = cards.filter((card) => card.state === "review" && dueAt(card) < endOfDay.getTime()).sort(byDue);
  const fresh = interleave(cards.filter((card) => card.state === "new")).slice(0, allowance);
  return {
    cards: [...interleave(learningNow), ...interleave(due), ...fresh, ...interleave(learningLater)],
    newRemaining: allowance - fresh.length,
  };
}

const DAY_MS = 86_400_000;

/**
 * The counts the Flashcards summary shows. Due and new come from the same
 * queue Review will walk, so the number on the button is the number of Cards
 * it asks. Retention is the share of the last 30 days' logged reviews not
 * graded `again`, over the same `source` as the queue; a review of a Card
 * since deleted still counts, because it still happened.
 */
export function queryCardStats(database: Database, query: CardQuery, now: number): CardStats {
  const { cards } = queryCardQueue(database, query, now);
  const endOfDay = new Date(now);
  endOfDay.setHours(24, 0, 0, 0);
  const endOfTomorrow = new Date(endOfDay);
  endOfTomorrow.setDate(endOfTomorrow.getDate() + 1);
  const tomorrow = queryScheduledCards(database, query, now).filter((card) => {
    const due = card.due === undefined ? Number.NaN : Date.parse(card.due);
    return card.state !== "new" && due >= endOfDay.getTime() && due < endOfTomorrow.getTime();
  }).length;

  const realmPrefix = `${query.realm}/`;
  const source = query.source ?? realmPrefix;
  const row = database
    .query(
      `SELECT COUNT(*) AS reviews, COALESCE(SUM(grade <> 'again'), 0) AS kept
         FROM review_log
        WHERE at >= ?4
          AND substr(note_path, 1, length(?1)) = ?1
          AND (CASE WHEN ?3 THEN substr(note_path, 1, length(?2)) = ?2 ELSE note_path = ?2 END)`,
    )
    .get(realmPrefix, source, source.endsWith("/") ? 1 : 0, now - 30 * DAY_MS) as {
    reviews: number;
    kept: number;
  };
  return {
    due: cards.filter((card) => card.state !== "new").length,
    new: cards.filter((card) => card.state === "new").length,
    tomorrow,
    reviews: row.reviews,
    retention: row.reviews === 0 ? undefined : row.kept / row.reviews,
  };
}

interface ReviewRequest {
  path: string;
  side: CardSide;
  grade: CardGrade;
  blockId: string | undefined;
  text: string | undefined;
  line: number | undefined;
}

function parseRequest(body: unknown): ReviewRequest {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const invalid = (message: string) => new OperationError("invalid_payload", message);
  if (typeof value.path !== "string" || !value.path) throw invalid("A review needs the Card's note path");
  if (typeof value.side !== "string" || !SIDE.test(value.side)) throw invalid("A review needs the Card's side");
  if (typeof value.grade !== "string" || !(CARD_GRADES as readonly string[]).includes(value.grade)) {
    throw invalid("A review's grade is again, hard, good or easy");
  }
  if (value.blockId !== undefined && (typeof value.blockId !== "string" || !/^[A-Za-z0-9]{6}$/.test(value.blockId))) {
    throw invalid("A Card's block id is six letters or digits");
  }
  if (value.text !== undefined && typeof value.text !== "string") throw invalid("A Card's text must be a string");
  if (value.line !== undefined && (typeof value.line !== "number" || !Number.isInteger(value.line))) {
    throw invalid("A Card's line must be a whole number");
  }
  if (value.blockId === undefined && value.text === undefined) {
    throw invalid("A Card without a block id is identified by its text");
  }
  return {
    path: value.path,
    side: value.side as CardSide,
    grade: value.grade as CardGrade,
    blockId: value.blockId as string | undefined,
    text: value.text as string | undefined,
    line: value.line as number | undefined,
  };
}

const withoutBlockId = (line: string): string => line.replace(BLOCK_ID_PATTERN, "").trimEnd();

/** Where each line of `content` starts and ends, terminator excluded, split as the indexer splits. */
function lineSpans(content: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (const match of content.matchAll(/\r?\n/g)) {
    spans.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  spans.push({ start, end: content.length });
  return spans;
}

/**
 * The Card a review names, found in the note as it is now. A block id names
 * it outright. Without one it is the line whose text matches, compared with
 * any block id removed, so a review sent just after another review stamped
 * the line still finds it; between identical lines the one nearest the line
 * the client saw wins.
 */
function locateCard(content: string, request: ReviewRequest): { index: number; blockId: string | undefined } {
  const lines = content.split(/\r?\n/);
  // Frontmatter is found the indexer's way, so a review reaches exactly the
  // Cards the index lists.
  const bounds = locateFrontmatter(content.replace(/\r\n?/g, "\n"));
  const found = findCards(lines, bounds ? bounds.closing + 1 : 0).filter((card) => card.side === request.side);
  const matches = request.blockId
    ? found.filter((card) => card.blockId === request.blockId)
    : found.filter((card) => withoutBlockId(card.text) === withoutBlockId(request.text ?? ""));
  const near = request.line ?? 0;
  const chosen = matches.sort((left, right) => Math.abs(left.line - near) - Math.abs(right.line - near))[0];
  if (!chosen) {
    throw new OperationError("card_not_found", "That Card is no longer in the note. Reload and try again.", 404);
  }
  return { index: chosen.line - 1, blockId: chosen.blockId };
}

/** Appends one line to a log note's text, keeping the line ending the note already uses. */
export function appendLine(existing: string | undefined, heading: string, line: string): string {
  const ending = existing?.includes("\r\n") ? "\r\n" : "\n";
  const base = existing ?? `${heading}${ending}${ending}`;
  const separator = base === "" || base.endsWith("\n") ? "" : ending;
  return `${base}${separator}${line}${ending}`;
}

/**
 * Records one review (ADR-0034).
 *
 * A Card whose line has no `^blockid` gets one first, appended to that line
 * and nothing else, so the rest of the note stays byte for byte as it was,
 * line endings and byte-order mark included. The stamp, the log append and
 * the schedule update run under the note's and the log's file locks, so a
 * save racing the review either lands first and is stamped on top of, or
 * finds the note's version moved and gets the 409 the editor merges from;
 * neither is lost (HANDOFF.md §8, trap 16).
 *
 * The entry goes to the Review Log note of the review's local day, at the
 * review's local minute, and the schedule is advanced with that same minute,
 * which is what a replay will use.
 */
export async function reviewCard(context: ReviewContext, body: unknown): Promise<CardReviewResult> {
  const request = parseRequest(body);
  const { absolute: noteFile, relative: notePath } = await resolveVaultNote(context.vault, request.path);
  const realm = notePath.split("/")[0] ?? "";
  // The indexer's rule for where Cards live: a note inside a Realm other than Core.
  const inRealm =
    realm !== "Core" && notePath.includes("/") && queryRealms(context.database).some((entry) => entry.path === realm);
  if (!inRealm) throw new OperationError("card_not_found", "Cards live in a Realm's notes", 404);

  const at = toLoggedMinute(context.now?.() ?? Date.now());
  const logPath = reviewLogPath(at);
  const logFile = (await resolveVaultNote(context.vault, logPath)).absolute;

  const result = await withFileLocks([noteFile, logFile], async () => {
    ensureSchedule(context.database);
    const content = await readTextIfExists(noteFile);
    if (content === undefined || parseFrontmatter(content).frontmatter.cards === false) {
      throw new OperationError("card_not_found", "That Card is no longer in the note. Reload and try again.", 404);
    }
    const located = locateCard(content, request);
    let blockId = located.blockId;
    if (blockId === undefined) {
      const taken = (id: string) =>
        content.includes(`^${id}`) ||
        context.database.query("SELECT 1 FROM blocks WHERE block_id = ? LIMIT 1").get(id) !== null;
      blockId = await generateUniqueBlockId(taken);
      const span = lineSpans(content)[located.index];
      if (!span) throw new OperationError("card_not_found", "That Card is no longer in the note.", 404);
      const line = content.slice(span.start, span.end);
      // A line already ending in whitespace takes the caret directly, so no
      // byte the user wrote is changed, only added to.
      const stamped = /\s$/.test(line) ? `${line}^${blockId}` : `${line} ^${blockId}`;
      await writeFileAtomic(noteFile, `${content.slice(0, span.start)}${stamped}${content.slice(span.end)}`);
    }

    const entry: ReviewEntry = { at, grade: request.grade, side: request.side, notePath, blockId };
    const existingLog = await readTextIfExists(logFile);
    // Whether the index read this log exactly as it is on disk; only then is
    // applying the one new entry the same as a replay.
    const indexedLog = context.database.query("SELECT hash FROM notes WHERE path = ?").get(logPath) as {
      hash: string;
    } | null;
    const logInSync =
      existingLog === undefined ? indexedLog === null : indexedLog?.hash === Bun.hash(existingLog).toString(16);
    const othersBefore = logSignature(context.database, logPath);

    await mkdir(path.dirname(logFile), { recursive: true });
    const heading = `# ${path.posix.basename(logPath, ".md")}`;
    await writeFileAtomic(logFile, appendLine(existingLog, heading, formatReviewEntry(entry)));

    if (located.blockId === undefined) await reindexNote(context.database, context.vault, notePath);
    await reindexNote(context.database, context.vault, logPath);
    context.database.transaction(() => {
      if (logInSync && logSignature(context.database, logPath) === othersBefore) {
        applyEntry(context.database, entry);
        storeSignature(context.database, logSignature(context.database));
      }
    })();
    // Anything else changed under the review, so the schedule is replayed.
    ensureSchedule(context.database);
    return { blockId, stamped: located.blockId === undefined };
  });

  const written = result.stamped ? [notePath, logPath] : [logPath];
  context.onChange?.(written);
  const card = queryScheduledCards(context.database, { realm, source: notePath }, at).find(
    (candidate) => candidate.blockId === result.blockId && candidate.side === request.side,
  );
  return {
    path: notePath,
    side: request.side,
    grade: request.grade,
    blockId: result.blockId,
    stamped: result.stamped,
    logPath,
    reviewedAt: new Date(at).toISOString(),
    card,
  };
}
