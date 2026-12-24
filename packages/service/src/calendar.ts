import type { Database } from "bun:sqlite";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  CALENDAR_MAX_DAYS,
  isIsoDate,
  occurrencesInRange,
  parseTaskTokens,
  shiftDate,
  type CalendarDay,
  type CalendarRange,
  type CalendarScope,
  type CalendarSession,
  type CalendarTask,
  type IsoDate,
  type Task,
} from "@ascend/shared";
import { queryCalendarTasks, queryRealms } from "./indexer.js";
import { OperationError } from "./operations.js";
import { dailyOwners } from "./panel-today.js";
import { panelContext } from "./panel-context.js";
import { queryScheduleBlocks } from "./schedule.js";

/** What the query needs: the vault for Session files, the index for everything else. */
export interface CalendarContext {
  vault: string;
  database: Database;
}

/** The input of `calendar.range`, after validation. */
export interface CalendarQuery {
  from: IsoDate;
  to: IsoDate;
  scope: CalendarScope;
}

const DAY_MS = 86_400_000;
const DAILY_NOTE = /^Core\/Daily\/(\d{4}-\d{2}-\d{2})\.md$/;

function invalid(message: string): OperationError {
  return new OperationError("invalid_payload", message);
}

function dayNumber(date: IsoDate): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) / DAY_MS;
}

/**
 * Checks a raw `calendar.range` payload and returns the query. Refuses, with
 * `invalid_payload`, a date that is not a real `YYYY-MM-DD`, an end before the
 * start, a range wider than 62 days (both ends counted: a calendar grid is at
 * most six weeks, and an unbounded range would let a client make the Service
 * read every Session file), and a scope that is neither `realm` nor `all`.
 */
export function parseCalendarQuery(payload: Record<string, unknown>): CalendarQuery {
  const { from, to, scope = "realm" } = payload;
  if (typeof from !== "string" || !isIsoDate(from)) throw invalid('"from" must be a date written YYYY-MM-DD');
  if (typeof to !== "string" || !isIsoDate(to)) throw invalid('"to" must be a date written YYYY-MM-DD');
  if (scope !== "realm" && scope !== "all") throw invalid('"scope" must be "realm" or "all"');
  const days = dayNumber(to) - dayNumber(from) + 1;
  if (days < 1) throw invalid('"to" must not be before "from"');
  if (days > CALENDAR_MAX_DAYS) throw invalid(`A range is at most ${CALENDAR_MAX_DAYS} days`);
  return { from, to, scope };
}

function emptyDay(): CalendarDay {
  return { tasks: [], sessions: [], blocks: [] };
}

function describe(task: Task): Pick<CalendarTask, "text" | "time" | "durationMinutes"> {
  return {
    text: parseTaskTokens(task.text).body,
    time: task.schedule?.time?.time ?? null,
    durationMinutes: task.schedule?.time?.durationMinutes ?? null,
  };
}

/**
 * Whether a Task of top folder `owner` belongs in a Realm's scope.
 *
 * The rule, kept the same as `daily.tasks` (`panelToday`): a Task belongs to
 * the top folder of its note, or for a Daily line to the top folder of the
 * source it was committed from. A Core Task is therefore in no Realm's scope,
 * only in `all`, because it was not planned in that Realm by path. A Daily line
 * with no source (typed into the Daily Note) has no owner and shows in every
 * Realm's scope, since hiding it would leave a Task the calendar can never show.
 * With no Realm in front nothing is filtered.
 */
function inScope(owner: string | undefined, realm: string | null): boolean {
  return realm === null || owner === undefined || owner === realm;
}

/** Tasks for the range: planned one-offs, repeat occurrences and Daily Note lines. */
function collectTasks(
  database: Database,
  { from, to }: CalendarQuery,
  realm: string | null,
  days: Record<IsoDate, CalendarDay>,
): CalendarTask[] {
  const { sources, daily } = queryCalendarTasks(database, from, to);
  const copies = daily.filter((line) => DAILY_NOTE.test(line.path));
  const ownerOfCopy = dailyOwners(database, copies);
  const needsStart: CalendarTask[] = [];

  // Daily copies by block id and date. A repeat occurrence is done when its
  // copy on that date is ticked: derived, no state is stored.
  const copyOn = new Map<string, Task>();
  for (const line of copies) {
    const date = DAILY_NOTE.exec(line.path)?.[1];
    if (date && line.blockId) copyOn.set(`${line.blockId}\n${date}`, line);
  }
  // Dates on which a source Task is already shown, so its own Daily copy is not shown twice.
  const shown = new Set<string>();

  for (const source of sources) {
    const owner = source.path.split("/")[0] ?? "";
    if (!inScope(owner, realm)) continue;
    const schedule = source.schedule;
    const base = {
      ...describe(source),
      path: source.path,
      line: source.line,
      blockId: source.blockId ?? null,
      realm: owner,
    };
    const rule = schedule?.rule;
    if (rule) {
      const until = rule.until ?? null;
      if (schedule.needsStart) {
        needsStart.push({ ...base, kind: "repeat", done: false, needsStart: true, until, ended: false });
        continue;
      }
      for (const date of occurrencesInRange(rule, from, to)) {
        const copy = source.blockId ? copyOn.get(`${source.blockId}\n${date}`) : undefined;
        if (source.blockId) shown.add(`${source.blockId}\n${date}`);
        days[date]?.tasks.push({
          ...base,
          kind: "repeat",
          done: copy?.done ?? false,
          needsStart: false,
          until,
          ended: until === date,
        });
      }
    } else if (schedule?.plannedDate !== undefined) {
      const date = schedule.plannedDate;
      const copy = source.blockId ? copyOn.get(`${source.blockId}\n${date}`) : undefined;
      if (source.blockId) shown.add(`${source.blockId}\n${date}`);
      days[date]?.tasks.push({
        ...base,
        kind: "planned",
        done: source.done || (copy?.done ?? false),
        needsStart: false,
        until: null,
        ended: false,
      });
    }
  }

  for (const line of copies) {
    const date = DAILY_NOTE.exec(line.path)?.[1];
    if (!date) continue;
    if (line.blockId && shown.has(`${line.blockId}\n${date}`)) continue;
    const owner = ownerOfCopy(line);
    if (!inScope(owner, realm)) continue;
    days[date]?.tasks.push({
      ...describe(line),
      kind: "daily",
      path: line.path,
      line: line.line,
      blockId: line.blockId ?? null,
      realm: owner ?? null,
      done: line.done,
      needsStart: false,
      until: null,
      ended: false,
    });
  }
  return needsStart;
}

/**
 * Parses one day's Session file into Sessions. The heading carries the start,
 * end, Realm and Preset; the bullets carry the focus minutes and, when the run
 * did not complete, the reason (see `renderSession`). A section that does not
 * match is skipped: the file is the user's and may have been edited.
 */
export function parseSessionsFile(text: string, notePath: string): CalendarSession[] {
  const sessions: CalendarSession[] = [];
  let current: CalendarSession | undefined;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^## Session — (\d{2}:\d{2})–(\d{2}:\d{2}) \((.+)\)\s*$/.exec(line);
    if (heading) {
      const [realm = "Core", preset] = (heading[3] ?? "").split(" · ");
      current = {
        realm,
        preset: preset ?? null,
        start: heading[1] ?? "",
        end: heading[2] ?? "",
        focusMinutes: 0,
        reason: "completed",
        path: notePath,
      };
      sessions.push(current);
      continue;
    }
    if (line.startsWith("## ")) current = undefined;
    if (!current) continue;
    const minutes = /^- Focus minutes: (\d+)\s*$/.exec(line);
    if (minutes) current.focusMinutes = Number(minutes[1]);
    const ended = /^- Ended: (ended-early|recovered)\s*$/.exec(line);
    if (ended) current.reason = ended[1] as CalendarSession["reason"];
  }
  return sessions;
}

async function readSessions(
  vault: string,
  date: IsoDate,
  realm: { path: string; name: string } | null,
): Promise<CalendarSession[]> {
  const notePath = `Core/Sessions/${date}.md`;
  let text: string;
  try {
    text = await readFile(path.join(vault, ...notePath.split("/")), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const all = parseSessionsFile(text, notePath);
  return realm === null ? all : all.filter((s) => s.realm === realm.path || s.realm === realm.name);
}

/**
 * Everything dated in `[from, to]`, grouped by date: Tasks (planned, repeating
 * and in a Daily Note), Sessions that started that day, and Schedule blocks.
 * The Service owns the expansion; the app only draws it.
 *
 * Scope `realm` uses the Realm the app has in front, read from the shared view
 * state as `panel.context` does. With none in front it filters nothing, as
 * `daily.tasks` does. Scope `all` never filters.
 */
export async function queryCalendarRange(
  context: CalendarContext,
  query: CalendarQuery,
): Promise<CalendarRange> {
  const { from, to, scope } = query;
  const front = scope === "realm" ? (panelContext(context.database).realm ?? null) : null;
  const realm = front?.path ?? null;
  const known = front ? (queryRealms(context.database).find((r) => r.path === front.path) ?? null) : null;

  const days: Record<IsoDate, CalendarDay> = {};
  const dates: IsoDate[] = [];
  for (let date = from; dayNumber(date) <= dayNumber(to); date = shiftDate(date, 1)) {
    days[date] = emptyDay();
    dates.push(date);
  }

  const needsStart = collectTasks(context.database, query, realm, days);
  for (const date of dates) {
    const day = days[date];
    if (!day) continue;
    day.sessions = await readSessions(context.vault, date, known ?? (realm ? { path: realm, name: realm } : null));
  }
  // Schedule.md spells a Realm by its name and matches it case-insensitively.
  // A heading naming no known Realm shows nowhere.
  const knownNames = queryRealms(context.database).map((r) => r.name);
  const occurrences = queryScheduleBlocks(context, from, to, known?.name ?? realm ?? undefined, knownNames);
  for (const { date, block } of occurrences) {
    days[date]?.blocks.push({
      date,
      start: block.start,
      end: block.end,
      overnight: block.overnight,
      durationMinutes: block.durationMinutes,
      title: block.title,
      realm: block.realm ?? null,
      sourceLine: block.line,
      warning: block.warning !== undefined,
    });
  }
  for (const day of Object.values(days)) {
    // All-day Tasks first, then by start time, then by place in the note.
    day.tasks.sort((a, b) => (a.time ?? "").localeCompare(b.time ?? "") || a.path.localeCompare(b.path) || a.line - b.line);
    day.blocks.sort((a, b) => a.start.localeCompare(b.start));
  }
  return { from, to, scope, realm, days, needsStart };
}
