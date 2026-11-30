import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type {
  DungeonOverview,
  DungeonRun,
  DungeonState,
  Preset,
  SessionEndReason,
  SessionRecord,
  SoftPass,
  SoftPassGrant,
} from "@ascend/shared";
import {
  BLOCKING_MESSAGES,
  blockingRulesFor,
  focusMillis,
  localDateString,
  normaliseHost,
  PASS_MINUTES,
  resolveEffectiveRules,
} from "@ascend/shared";
import { queryRealms, reindexNote } from "./indexer.js";
import { type OperationContext, OperationError } from "./operations.js";
import { loadPresets } from "./presets.js";
import { writeFileAtomic } from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";

/**
 * The Dungeon: a focus run the Service times (DESIGN.md §6, Stage 2 spec).
 *
 * The run is a small state machine — idle, running ⇄ paused, ended — whose
 * events are start, pause, resume, extend, shorten, end early and the clock
 * passing the end time. The Service owns the clock because browsers throttle
 * background-tab timers; the app tab only draws a countdown from the times
 * this module reports.
 *
 * The live run is kept in SQLite (`005_dungeon.sql`), never in the vault: the
 * Session is appended to `Core/Sessions/YYYY-MM-DD.md` only once the run ends,
 * so git never commits a half-written record (ADR-0013).
 *
 * The effective rules are resolved and fixed at start, so the launcher's
 * summary is honest and every browser enforces the same thing. Each change
 * of state also pushes the rules to the extensions (`blocking.rules`), and
 * the blocked page loads they report are added to the run here.
 */

/** What the Dungeon needs: the vault and index, a clock, and an event sink. */
export interface DungeonContext extends OperationContext {
  /** The Service's clock, injectable so tests can move time by hand. */
  now?: (() => number) | undefined;
  /**
   * A clock that only moves forward, in milliseconds (`performance.now`). The
   * tick compares it with `now` to tell the wall clock being set from time
   * passing. Without one, wall-clock jumps go undetected, which is what the
   * tests that move `now` by hand want.
   */
  monotonic?: (() => number) | undefined;
  /** Pushes an event to every socket. */
  publish?: ((type: string, payload: unknown) => void) | undefined;
}

/** Events the Dungeon pushes. */
export const DUNGEON_EVENTS = {
  /** The run changed: started, paused, resumed, moved, or ended. Payload is a `DungeonState`. */
  state: "dungeon.state",
  /** A Session section was appended to the day file. Payload is the `SessionRecord`. */
  sessionWritten: "session.written",
} as const;

/** The socket commands this module answers. */
export const DUNGEON_COMMANDS = [
  "dungeon.state",
  "dungeon.start",
  "dungeon.pause",
  "dungeon.resume",
  "dungeon.extend",
  "dungeon.shorten",
  "dungeon.end",
  "dungeon.dismiss",
] as const;

/** How much +5m and −5m move the end time by default. */
export const STEP_MINUTES = 5;

/** The longest run the launcher accepts, in minutes. A day is not a Dungeon. */
export const MAX_MINUTES = 8 * 60;

/** How stale the heartbeat may grow before a tick refreshes it. */
const HEARTBEAT_MS = 15_000;

/** A finished run whose Session write failed is retried after this long. */
const FLUSH_RETRY_MS = 30_000;

/**
 * A heartbeat older than this means the clock stopped beating: the machine
 * slept, or the process was frozen. The tick beats every second and the
 * heartbeat is refreshed every 15 s, so an awake Service never gets near it.
 */
const SUSPENSION_MS = 60_000;

/**
 * How far the wall clock may drift from the monotonic clock between two ticks
 * before it counts as having been set. Ticks are a second apart, so honest
 * drift is milliseconds.
 */
const CLOCK_JUMP_MS = 5_000;

/**
 * The last wall and monotonic readings each cache's tick took. Monotonic time
 * means nothing across processes, so this lives in memory, keyed by the
 * database the run is stored in.
 */
const clockSamples = new WeakMap<Database, { wall: number; mono: number }>();

/**
 * The Session write in flight for each cache. One run at a time can be
 * ended, so one write at a time is all there is; a second caller waits for
 * the first rather than reading the day file before the first has written.
 */
const sessionWrites = new WeakMap<Database, Promise<SessionRecord>>();

/**
 * The run as stored. It carries what clients are not sent — the phrase — and
 * the bookkeeping a restart needs: when the Service last saw the run alive,
 * and, once it has ended, when and why.
 */
interface StoredRun extends DungeonRun {
  phrase: string | undefined;
  /** The last moment the Service recorded the run alive; a crash ends a run here. */
  seenAt: number;
  endedAt?: number;
  endReason?: SessionEndReason;
}

function clock(context: DungeonContext): number {
  return (context.now ?? Date.now)();
}

// ------------------------------------------------------------------ storage

function readSlot<T>(context: DungeonContext, slot: "run" | "last"): T | undefined {
  const row = context.database
    .query("SELECT state_json FROM dungeon WHERE slot = ?")
    .get(slot) as { state_json?: string } | null;
  if (!row?.state_json) return undefined;
  try {
    return JSON.parse(row.state_json) as T;
  } catch {
    return undefined;
  }
}

function writeSlot(context: DungeonContext, slot: "run" | "last", value: unknown): void {
  context.database.run(
    "INSERT OR REPLACE INTO dungeon(slot, state_json, updated_at) VALUES (?, ?, ?)",
    [slot, JSON.stringify(value), clock(context)],
  );
}

function clearSlot(context: DungeonContext, slot: "run" | "last"): void {
  context.database.run("DELETE FROM dungeon WHERE slot = ?", [slot]);
}

/**
 * The stored run, ended or not. A run stored before Soft Block passes existed
 * (issue #13) has no pass list; it reads as having none.
 */
function readRun(context: DungeonContext): StoredRun | undefined {
  const run = readSlot<StoredRun>(context, "run");
  if (!run) return undefined;
  return Array.isArray(run.passes) ? run : { ...run, passes: [] };
}

/** The run in progress, or undefined; a run that has ended is not in progress. */
function activeRun(context: DungeonContext): StoredRun | undefined {
  const run = readRun(context);
  return run && run.endedAt === undefined ? run : undefined;
}

function requireRun(context: DungeonContext): StoredRun {
  const run = activeRun(context);
  if (!run) throw new OperationError("no_dungeon", "No Dungeon is running", 409);
  return run;
}

/**
 * Drops the server-only fields, so the phrase never travels with a run: not
 * in `dungeon.state` events, not in the blocking rules every extension
 * holds. The Presets themselves do carry it — see `dungeonOverview`.
 */
function publicRun(run: StoredRun): DungeonRun {
  return {
    id: run.id,
    realm: run.realm,
    preset: run.preset,
    status: run.status,
    startedAt: run.startedAt,
    endsAt: run.endsAt,
    pausedAt: run.pausedAt,
    pausedMs: run.pausedMs,
    interruptions: run.interruptions,
    overrides: run.overrides,
    blockedAttempts: run.blockedAttempts,
    needsPhrase: run.needsPhrase,
    rules: run.rules,
    passes: run.passes,
  };
}

// ------------------------------------------------------------------ realms

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

// -------------------------------------------------------------------- state

/** What the panel draws: the run in progress, the last finished one, and the time. */
export function dungeonState(context: DungeonContext): DungeonState {
  const stored = readRun(context);
  const run = stored && stored.endedAt === undefined ? publicRun(stored) : undefined;
  // A run that has ended but whose Session is still being written is shown as
  // ended already: the user is done with it, whatever the disk is doing.
  const last =
    stored && stored.endedAt !== undefined ? toRecord(stored) : readSlot<SessionRecord>(context, "last");
  return { now: clock(context), run, last };
}

/**
 * The state plus the Presets, which the launcher needs and events do not carry.
 *
 * The Presets go out whole, phrase included, and that is deliberate (issue
 * #48). The phrase is friction, not a secret: it sits in plain text in
 * `Core/Presets.md`, which the user owns, and the Focus settings in the app
 * tab edit it. What must not happen is a run carrying it, so that no
 * extension or pushed event ever holds the answer to its own challenge; that
 * is `publicRun`'s job. This reply goes only to the client that asked.
 */
export function dungeonOverview(context: DungeonContext): DungeonOverview {
  return { ...dungeonState(context), presets: loadPresets(context) };
}

/**
 * Tells every client what changed. The blocking rules go out with every
 * state change, not only at start and end: +5m and a shortening move the end
 * time, which is when each browser stops enforcing on its own. The rules go
 * first, so a browser is blocking before the panel says the run has begun.
 */
function announce(context: DungeonContext): DungeonState {
  const state = dungeonState(context);
  context.publish?.(BLOCKING_MESSAGES.rules, blockingRulesFor(state.run));
  context.publish?.(DUNGEON_EVENTS.state, state);
  return state;
}

// --------------------------------------------------------------- lifecycle

/** What a Dungeon starts from. */
export interface StartInput {
  realm: string;
  preset?: string | undefined;
  minutes: number;
}

/**
 * Starts a run. The Realm and the rules are fixed here, so switching Realm
 * Tab mid-run cannot loosen them, and the end time is fixed here, so only an
 * explicit +5m or shortening ever moves it.
 *
 * A run that has ended but whose Session is not on disk yet is written first:
 * replacing it would lose that Session. If it still cannot be written, the
 * new run is refused and the old one stays for the tick to retry.
 */
export async function startDungeon(context: DungeonContext, input: StartInput): Promise<DungeonState> {
  const stored = readRun(context);
  if (stored?.endedAt !== undefined) {
    try {
      await flush(context, stored);
    } catch {
      throw new OperationError(
        "session_unwritten",
        "The last Session could not be written to the vault yet. Try again in a moment.",
        409,
      );
    }
  }
  if (activeRun(context)) {
    throw new OperationError("dungeon_running", "A Dungeon is already running", 409);
  }
  if (!Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > MAX_MINUTES) {
    throw new OperationError(
      "invalid_duration",
      `A Dungeon runs for 1 to ${MAX_MINUTES} whole minutes`,
    );
  }
  const realm = queryRealms(context.database).find((item) => item.path === input.realm);
  if (!realm) throw new OperationError("unknown_realm", `No Realm called "${input.realm}"`, 404);
  let preset: Preset | undefined;
  if (input.preset !== undefined) {
    preset = loadPresets(context).find((item) => item.name === input.preset);
    if (!preset) throw new OperationError("unknown_preset", `No Preset called "${input.preset}"`, 404);
  }

  const now = clock(context);
  const run: StoredRun = {
    id: crypto.randomUUID(),
    realm: realm.path,
    preset: preset?.name,
    status: "running",
    startedAt: now,
    endsAt: now + input.minutes * 60_000,
    pausedAt: undefined,
    pausedMs: 0,
    interruptions: 0,
    overrides: 0,
    blockedAttempts: 0,
    needsPhrase: preset?.phrase !== undefined,
    rules: resolveEffectiveRules(stringList(realm.config.allowlist), preset),
    passes: [],
    phrase: preset?.phrase,
    seenAt: now,
  };
  // Starting another clears the last summary: the panel moves on with the user.
  context.database.transaction(() => {
    clearSlot(context, "last");
    writeSlot(context, "run", run);
  })();
  // A clock reading taken before this run began is no baseline for it.
  clockSamples.delete(context.database);
  return announce(context);
}

/**
 * Pauses the run. The end time stays where it is, so a pause comes out of the
 * focus minutes rather than quietly lengthening the run, and each pause is
 * one declared Interruption.
 */
export function pauseDungeon(context: DungeonContext): DungeonState {
  const run = requireRun(context);
  if (run.status === "paused") return dungeonState(context);
  const now = clock(context);
  writeSlot(context, "run", {
    ...run,
    status: "paused",
    pausedAt: now,
    interruptions: run.interruptions + 1,
    seenAt: now,
  } satisfies StoredRun);
  return announce(context);
}

/** Resumes a paused run, closing the paused stretch off against focus time. */
export function resumeDungeon(context: DungeonContext): DungeonState {
  const run = requireRun(context);
  if (run.status !== "paused" || run.pausedAt === undefined) return dungeonState(context);
  const now = clock(context);
  writeSlot(context, "run", {
    ...run,
    status: "running",
    pausedAt: undefined,
    pausedMs: run.pausedMs + Math.max(0, now - run.pausedAt),
    seenAt: now,
  } satisfies StoredRun);
  return announce(context);
}

/**
 * Moves the end time later. Free: staying longer should cost nothing. The
 * whole run, start to end, stays within `MAX_MINUTES`, so +5m pressed over
 * and over cannot turn a Dungeon into a day.
 */
export function extendDungeon(context: DungeonContext, minutes = STEP_MINUTES): DungeonState {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) {
    throw new OperationError("invalid_duration", "Extend by a positive whole number of minutes");
  }
  const run = requireRun(context);
  if (run.endsAt + minutes * 60_000 - run.startedAt > MAX_MINUTES * 60_000) {
    throw new OperationError("invalid_duration", `A Dungeon runs for at most ${MAX_MINUTES} minutes`);
  }
  const now = clock(context);
  writeSlot(context, "run", { ...run, endsAt: run.endsAt + minutes * 60_000, seenAt: now } satisfies StoredRun);
  return announce(context);
}

function normalisePhrase(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * Leaving takes a deliberate act: the Preset's phrase, typed. A Preset-less
 * run has no phrase to ask for, so it asks for nothing, but leaving early is
 * still counted.
 */
function checkPhrase(run: StoredRun, phrase: string | undefined): void {
  if (run.phrase === undefined) return;
  if (phrase === undefined || normalisePhrase(phrase) !== normalisePhrase(run.phrase)) {
    throw new OperationError("wrong_phrase", "That is not the Preset's phrase", 400);
  }
}

/**
 * Moves the end time earlier. Shortening counts as ending early — an
 * Override that needs the phrase — so that pressing −5m until the clock runs
 * out is not a way to leave for free. Shortening past now ends the run.
 */
export async function shortenDungeon(
  context: DungeonContext,
  input: { minutes?: number | undefined; phrase?: string | undefined },
): Promise<DungeonState> {
  const minutes = input.minutes ?? STEP_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 1) {
    throw new OperationError("invalid_duration", "Shorten by a positive whole number of minutes");
  }
  const run = requireRun(context);
  checkPhrase(run, input.phrase);
  const now = clock(context);
  const shortened: StoredRun = {
    ...run,
    endsAt: run.endsAt - minutes * 60_000,
    overrides: run.overrides + 1,
    seenAt: now,
  };
  if (shortened.endsAt <= now) {
    // The run lasted until now, not until the earlier time asked for.
    await finish(context, { ...shortened, endsAt: now }, "ended-early", now);
    return dungeonState(context);
  }
  writeSlot(context, "run", shortened);
  return announce(context);
}

/** Ends the run now, with the phrase, counting one Override. */
export async function endDungeonEarly(
  context: DungeonContext,
  input: { phrase?: string | undefined },
): Promise<DungeonState> {
  const run = requireRun(context);
  checkPhrase(run, input.phrase);
  const now = clock(context);
  await finish(context, { ...run, overrides: run.overrides + 1 }, "ended-early", now);
  return dungeonState(context);
}

/** The most blocked page loads one report may add; more than this is not a person. */
export const MAX_ATTEMPTS_PER_REPORT = 1_000;

/**
 * Adds blocked page loads an extension reported to the run they happened
 * in. A report for any other run is dropped, not added to the current one:
 * a browser that was offline when its run ended would otherwise credit a
 * later run with attempts it never saw. Returns whether the count landed.
 */
export function recordBlockedAttempts(
  context: DungeonContext,
  input: { runId: string; count: number },
): boolean {
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > MAX_ATTEMPTS_PER_REPORT) {
    throw new OperationError(
      "invalid_payload",
      `"count" must be a whole number from 1 to ${MAX_ATTEMPTS_PER_REPORT}`,
    );
  }
  const run = activeRun(context);
  if (!run || run.id !== input.runId) return false;
  writeSlot(context, "run", {
    ...run,
    blockedAttempts: run.blockedAttempts + input.count,
    seenAt: clock(context),
  } satisfies StoredRun);
  // The count changes no rule, so only the state goes out.
  context.publish?.(DUNGEON_EVENTS.state, dungeonState(context));
  return true;
}

/** The passes still open at `now`. One whose time has come is already closed. */
function openPasses(run: StoredRun, now: number): SoftPass[] {
  return run.passes.filter((pass) => pass.until > now);
}

/**
 * Passes a Soft Block: the Preset's phrase, typed on the challenge page,
 * opens that one site for `PASS_MINUTES` and counts one Override (CONTEXT.md,
 * "Override"). A wrong phrase opens nothing and counts nothing.
 *
 * Only a site the run fixed as Soft can be passed. A Hard Block has no
 * Override, and the extension naming a host it was never asked to challenge
 * is not a reason to open it.
 *
 * Asking again while the site is still open grants nothing new: two browsers
 * showing the challenge at once, or a double submit, would otherwise count
 * two Overrides for one decision. The open pass is returned as it stands.
 */
export function passSoftBlock(
  context: DungeonContext,
  input: { host: string; phrase?: string | undefined },
): SoftPassGrant {
  const run = requireRun(context);
  const host = normaliseHost(input.host);
  const soft = new Set(run.rules.soft.map((item) => normaliseHost(item)));
  if (host === undefined || !soft.has(host)) {
    throw new OperationError("not_soft_block", `"${input.host}" is not a Soft Block in this Dungeon`, 400);
  }
  checkPhrase(run, input.phrase);
  const now = clock(context);
  const passes = openPasses(run, now);
  const existing = passes.find((pass) => pass.host === host);
  if (existing) return { pass: existing, rules: blockingRulesFor(publicRun({ ...run, passes })) };

  const pass: SoftPass = { host, until: now + PASS_MINUTES * 60_000 };
  writeSlot(context, "run", {
    ...run,
    passes: [...passes, pass],
    overrides: run.overrides + 1,
    seenAt: now,
  } satisfies StoredRun);
  const state = announce(context);
  return { pass, rules: blockingRulesFor(state.run) };
}

/** Clears the ended summary, returning the panel to its launcher. */
export function dismissSession(context: DungeonContext): DungeonState {
  clearSlot(context, "last");
  return announce(context);
}

// ----------------------------------------------------------------- the end

function toRecord(run: StoredRun): SessionRecord {
  const endedAt = run.endedAt ?? run.endsAt;
  return {
    id: run.id,
    realm: run.realm,
    preset: run.preset,
    startedAt: run.startedAt,
    endedAt,
    focusMinutes: Math.round(focusMillis(run, endedAt) / 60_000),
    interruptions: run.interruptions,
    overrides: run.overrides,
    blockedAttempts: run.blockedAttempts,
    reason: run.endReason ?? "completed",
    path: sessionPath(run.startedAt),
  };
}

/** The day file a run belongs to: the local date it started on. */
export function sessionPath(startedAt: number): string {
  return `Core/Sessions/${localDateString(new Date(startedAt))}.md`;
}

function clockTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * One Session as a delimited Markdown section, in DESIGN.md §6's format plus
 * the `Blocked attempts` line the Stage 2 spec adds. Aggregates only
 * (ADR-0013): no sites, no URLs.
 */
export function renderSession(record: SessionRecord): string {
  const scope = record.preset ? `${record.realm} · ${record.preset}` : record.realm;
  return [
    `## Session — ${clockTime(record.startedAt)}–${clockTime(record.endedAt)} (${scope})`,
    "",
    `- Focus minutes: ${record.focusMinutes}`,
    `- Interruptions: ${record.interruptions}`,
    `- Overrides: ${record.overrides}`,
    `- Blocked attempts: ${record.blockedAttempts}`,
    "",
  ].join("\n");
}

/**
 * Appends a Session section to its day file through the atomic-write path,
 * creating the file with a date heading when it is the day's first run.
 *
 * It refuses to append the same section twice. A crash between writing the
 * file and clearing the run would otherwise replay the append on restart; the
 * heading names the run's start, end and Realm, which no two runs share.
 */
export async function appendSession(vault: string, record: SessionRecord): Promise<boolean> {
  const filePath = (await resolveVaultNote(vault, record.path)).absolute;
  await mkdir(path.dirname(filePath), { recursive: true });
  const existing = await readFile(filePath, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  const section = renderSession(record);
  const heading = section.split("\n", 1)[0] ?? "";
  if (existing?.split(/\r?\n/).includes(heading)) return false;
  const date = path.posix.basename(record.path, ".md");
  const base = existing ?? `# ${date}\n`;
  const separator = base.endsWith("\n\n") ? "" : base.endsWith("\n") ? "\n" : "\n\n";
  await writeFileAtomic(filePath, `${base}${separator}${section}`);
  return true;
}

/**
 * Ends a run. The ending is recorded in SQLite first, synchronously, so a
 * second end racing this one finds no run in progress and a crash during the
 * file write leaves a run that startup knows to finish.
 */
async function finish(
  context: DungeonContext,
  run: StoredRun,
  reason: SessionEndReason,
  at: number,
): Promise<SessionRecord> {
  const ended: StoredRun = { ...run, endedAt: at, endReason: reason, seenAt: clock(context) };
  writeSlot(context, "run", ended);
  return flush(context, ended);
}

/**
 * Writes an ended run's Session, then moves it from `run` to `last`. One
 * write runs at a time: a caller that arrives while one is in flight gets
 * that write's result instead of starting a second.
 */
function flush(context: DungeonContext, ended: StoredRun): Promise<SessionRecord> {
  const inFlight = sessionWrites.get(context.database);
  if (inFlight) return inFlight;
  const write = writeSession(context, ended).finally(() => sessionWrites.delete(context.database));
  sessionWrites.set(context.database, write);
  return write;
}

async function writeSession(context: DungeonContext, ended: StoredRun): Promise<SessionRecord> {
  const record = toRecord(ended);
  const written = await appendSession(context.vault, record);
  await reindexNote(context.database, context.vault, record.path);
  context.database.transaction(() => {
    // Only this run is cleared. Whatever replaced it in the slot meanwhile is
    // a run in progress, and deleting it would end it with no Session and
    // lift every browser's blocking mid-run.
    const cleared = context.database.run(
      "DELETE FROM dungeon WHERE slot = 'run' AND json_extract(state_json, '$.id') = ?",
      [ended.id],
    );
    if (cleared.changes > 0) writeSlot(context, "last", record);
  })();
  if (written) {
    context.onChange?.([record.path]);
    context.publish?.(DUNGEON_EVENTS.sessionWritten, record);
  }
  announce(context);
  return record;
}

// -------------------------------------------------------------- the clock

/**
 * How far the wall clock was set since the last tick, or 0. The wall clock
 * moving further than the monotonic clock did is someone (or NTP) setting
 * it, not time passing. Every tick takes a reading, idle or not, so a jump
 * made between runs is not charged to the next one.
 */
function wallClockJump(context: DungeonContext, now: number): number {
  if (!context.monotonic) return 0;
  const mono = context.monotonic();
  const previous = clockSamples.get(context.database);
  clockSamples.set(context.database, { wall: now, mono });
  if (!previous) return 0;
  const jump = now - previous.wall - (mono - previous.mono);
  return Math.abs(jump) > CLOCK_JUMP_MS ? jump : 0;
}

/**
 * The run with every wall-clock time on it moved by `by`, so a clock set
 * forward or back leaves the run exactly as long, and as far along, as it
 * was. The moved end time goes to every browser, which compare it with
 * their own, equally moved, clocks.
 */
function shiftRun(run: StoredRun, by: number): StoredRun {
  return {
    ...run,
    startedAt: run.startedAt + by,
    endsAt: run.endsAt + by,
    pausedAt: run.pausedAt === undefined ? undefined : run.pausedAt + by,
    seenAt: run.seenAt + by,
    passes: run.passes.map((pass) => ({ ...pass, until: pass.until + by })),
  };
}

/**
 * The run with the stretch since it was last seen taken off its focus time.
 * Nobody can vouch for time the Service did not see — a sleep, a frozen
 * process, a restart — so it counts as paused. A run already paused has that
 * stretch inside its open pause, and loses it there.
 */
function discountUnseen(run: StoredRun, now: number): StoredRun {
  if (run.status === "paused") return run;
  return { ...run, pausedMs: run.pausedMs + Math.max(0, now - run.seenAt) };
}

/** The last moment a run was seen alive, within its own start and end. */
function lastSeenAt(run: StoredRun): number {
  return Math.min(run.endsAt, Math.max(run.seenAt, run.startedAt));
}

/**
 * One beat of the Service clock. Ends a run whose end time has passed —
 * exactly at that end time, however late the tick — keeps the heartbeat a
 * restart reads fresh, and retries a Session write that failed.
 *
 * Time the clock did not beat through is not focus (issue #48). A wall clock
 * set forward or back moves the whole run with it. A heartbeat older than
 * `SUSPENSION_MS` means the machine slept: inside the run, the gap comes off
 * focus time; past its end, the run is closed where it was last seen, as
 * `abandoned`, the way a restart closes one. Where the monotonic clock stops
 * during sleep (macOS, Linux), a sleep reads as a clock jump instead, and the
 * run carries on with the time it had left. Either way, no run ends
 * `completed` on time nobody saw.
 *
 * Returns the record when this tick ended a run.
 */
export async function tickDungeon(context: DungeonContext): Promise<SessionRecord | undefined> {
  const now = clock(context);
  const jump = wallClockJump(context, now);
  const stored = readRun(context);
  if (!stored) return undefined;
  if (stored.endedAt !== undefined) {
    // finish() is mid-write, or its write failed. Only an old ending is
    // retried, and never while a write is in flight, so a tick never races
    // the write it would duplicate.
    if (sessionWrites.has(context.database)) return undefined;
    if (now - stored.seenAt >= FLUSH_RETRY_MS) return flush(context, stored);
    return undefined;
  }
  let run = jump === 0 ? stored : shiftRun(stored, jump);
  let moved = jump !== 0;
  if (now - run.seenAt > SUSPENSION_MS) {
    if (now >= run.endsAt) return finish(context, run, "abandoned", lastSeenAt(run));
    run = discountUnseen(run, now);
    moved = true;
  }
  if (now >= run.endsAt) {
    // A run that sat paused until its time ran out was not completed.
    return finish(context, run, run.status === "paused" ? "paused" : "completed", run.endsAt);
  }
  const passes = openPasses(run, now);
  if (moved || passes.length < run.passes.length) {
    // A pass ran out, or the run's times moved. Pushing the rules from here,
    // on the Service clock, is what brings a challenge back, or keeps a
    // browser from lifting its blocks at a stale end time, everywhere at once.
    writeSlot(context, "run", { ...run, passes, seenAt: now });
    announce(context);
    return undefined;
  }
  if (now - run.seenAt >= HEARTBEAT_MS) writeSlot(context, "run", { ...run, seenAt: now });
  return undefined;
}

/** Marks the run seen now; the Service calls it on a graceful stop. */
export function recordHeartbeat(context: DungeonContext): void {
  const run = activeRun(context);
  if (run) writeSlot(context, "run", { ...run, seenAt: clock(context) });
}

/**
 * Brings a run through a Service restart. A run whose end time has not
 * passed is resumed as it was, paused or not: its end time is fixed, so the
 * clock simply carries on, but the downtime is not counted as focus. One
 * whose end time passed while the Service was
 * down is closed with what was recorded — it ends at the last moment the
 * Service saw it alive, because crediting the downtime as focus would make
 * the Session claim work nobody can vouch for. A run that ended but whose
 * Session was never written is written now.
 */
export async function recoverDungeon(
  context: DungeonContext,
): Promise<"none" | "resumed" | "closed"> {
  const stored = readRun(context);
  if (!stored) return "none";
  if (stored.endedAt !== undefined) {
    await flush(context, stored);
    return "closed";
  }
  const now = clock(context);
  if (now < stored.endsAt) {
    writeSlot(context, "run", { ...discountUnseen(stored, now), passes: openPasses(stored, now), seenAt: now });
    announce(context);
    return "resumed";
  }
  await finish(context, stored, "recovered", lastSeenAt(stored));
  return "closed";
}

// --------------------------------------------------------------- commands

type Payload = Record<string, unknown>;

function invalid(message: string): OperationError {
  return new OperationError("invalid_payload", message);
}

function optionalString(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalid(`"${key}" must be a string`);
  return value;
}

function optionalNumber(payload: Payload, key: string): number | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(`"${key}" must be a number`);
  return value;
}

/**
 * Runs one `dungeon.*` command, for either transport: the socket dispatches
 * here, and the HTTP routes parse their body into the same payload. One
 * implementation, two transports.
 */
export async function runDungeonCommand(
  context: DungeonContext,
  type: string,
  payload: Payload,
): Promise<DungeonState | DungeonOverview> {
  switch (type) {
    case "dungeon.state":
      return dungeonOverview(context);
    case "dungeon.start": {
      const realm = optionalString(payload, "realm");
      const minutes = optionalNumber(payload, "minutes");
      if (!realm) throw invalid('"realm" must be a non-empty string');
      if (minutes === undefined) throw invalid('"minutes" must be a number');
      const preset = optionalString(payload, "preset");
      return startDungeon(context, { realm, minutes, ...(preset ? { preset } : {}) });
    }
    case "dungeon.pause":
      return pauseDungeon(context);
    case "dungeon.resume":
      return resumeDungeon(context);
    case "dungeon.extend":
      return extendDungeon(context, optionalNumber(payload, "minutes") ?? STEP_MINUTES);
    case "dungeon.shorten":
      return shortenDungeon(context, {
        minutes: optionalNumber(payload, "minutes"),
        phrase: optionalString(payload, "phrase"),
      });
    case "dungeon.end":
      return endDungeonEarly(context, { phrase: optionalString(payload, "phrase") });
    case "dungeon.dismiss":
      return dismissSession(context);
    default:
      throw new OperationError("unknown_command", `Unknown command "${type}"`);
  }
}

/** Whether a command type belongs to this module. */
export function isDungeonCommand(type: string): boolean {
  return (DUNGEON_COMMANDS as readonly string[]).includes(type);
}
