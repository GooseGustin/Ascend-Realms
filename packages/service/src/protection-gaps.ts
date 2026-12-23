import type { Database } from "bun:sqlite";
import type { ProtectionFault, ProtectionGap, ProtectionGapKind } from "@ascend/shared";

/**
 * Protection Gaps (issue #22, CONTEXT.md): periods the Service could detect
 * when blocking was not in force.
 *
 * Three signals feed it, all from the extension connection:
 * - silence: a browser seen during this run whose `extension.heartbeat` stops
 *   for longer than `thresholdMs` opens its own `no-extension` gap, dated from
 *   its last heartbeat, even while another browser keeps beating (issue #50:
 *   disabling the extension in one browser must not hide behind another). Only
 *   that browser's next heartbeat closes it. Before any browser has been seen,
 *   silence opens one browserless `no-extension` gap from when the Service
 *   started watching, and the first heartbeat from any browser closes it;
 * - `incognitoAllowed: false` in a browser's heartbeat opens an `incognito` gap
 *   for that browser, and `true` closes it;
 * - `faults` in a browser's heartbeat open a `fault` gap per code, and a code
 *   that drops out of the list closes its gap. This is the hook the Hard Blocks
 *   work reports "ruleset failed to enable" through (ADR-0033).
 *
 * A browser's own `incognito` and `fault` gaps also close when that browser
 * goes silent, at the last heartbeat that confirmed them, because past that
 * point the Service no longer knows; its `no-extension` gap takes over.
 *
 * The Service's clock drives `checkProtectionGaps`, like the Dungeon's tick.
 * Gaps are kept in SQLite (`007_protection_gaps.sql`) and never in the vault.
 */

/** The event published whenever a gap opens or closes; the payload is the `ProtectionGap`. */
export const PROTECTION_GAP_EVENT = "protection.gap";

/** What the monitor needs, passed in explicitly; `lastHeartbeats` and `lastCheckedAt` move. */
export interface ProtectionGapContext {
  database: Database;
  publish?: ((type: string, payload: unknown) => void) | undefined;
  /** Silence longer than this is a gap. The extension registry's stale limit, 60 s. */
  thresholdMs: number;
  /** Silence is measured from here until the first heartbeat arrives. */
  watchingSince: number;
  /** The latest heartbeat of each browser seen during this run, by browser name. */
  lastHeartbeats: Map<string, number>;
  /** When `checkProtectionGaps` last ran, to tell a suspended Service from a silent extension. */
  lastCheckedAt: number | undefined;
}

/** What one heartbeat says about enforcement in its browser. Absent fields claim nothing. */
export interface ExtensionReport {
  browser: string;
  incognitoAllowed?: boolean | undefined;
  faults?: ProtectionFault[] | undefined;
}

/**
 * Creates a monitor that starts watching at `startedAt`. Call
 * `recoverProtectionGaps` before the first check, so a crash's leftovers are
 * closed first.
 */
export function createProtectionGapMonitor(options: {
  database: Database;
  startedAt: number;
  publish?: ((type: string, payload: unknown) => void) | undefined;
  thresholdMs?: number | undefined;
}): ProtectionGapContext {
  return {
    database: options.database,
    publish: options.publish,
    thresholdMs: options.thresholdMs ?? 60_000,
    watchingSince: options.startedAt,
    lastHeartbeats: new Map(),
    lastCheckedAt: undefined,
  };
}

interface Row {
  id: number;
  kind: ProtectionGapKind;
  browser: string;
  code: string;
  detail: string;
  started_at: number;
  last_seen_at: number;
  ended_at: number | null;
}

function toGap(row: Row): ProtectionGap {
  return {
    id: row.id,
    kind: row.kind,
    browser: row.browser || undefined,
    code: row.code || undefined,
    detail: row.detail || undefined,
    startedAt: new Date(row.started_at).toISOString(),
    endedAt: row.ended_at === null ? undefined : new Date(row.ended_at).toISOString(),
  };
}

function openRows(database: Database): Row[] {
  return database.query("SELECT * FROM protection_gaps WHERE ended_at IS NULL ORDER BY id").all() as Row[];
}

function announce(context: ProtectionGapContext, id: number): void {
  const row = context.database.query("SELECT * FROM protection_gaps WHERE id = ?").get(id) as Row | null;
  if (row) context.publish?.(PROTECTION_GAP_EVENT, toGap(row));
}

function openGap(
  context: ProtectionGapContext,
  gap: { kind: ProtectionGapKind; browser?: string; code?: string; detail?: string },
  startedAt: number,
  seenAt: number,
): void {
  const result = context.database
    .query(
      `INSERT INTO protection_gaps (kind, browser, code, detail, started_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(gap.kind, gap.browser ?? "", gap.code ?? "", gap.detail ?? "", startedAt, seenAt);
  announce(context, Number(result.lastInsertRowid));
}

function closeGap(context: ProtectionGapContext, row: Row, endedAt: number): void {
  // A gap never ends before it started, whatever order the clocks arrive in.
  const at = Math.max(endedAt, row.started_at);
  context.database.query("UPDATE protection_gaps SET ended_at = ?, last_seen_at = ? WHERE id = ?").run(at, at, row.id);
  announce(context, row.id);
}

function touch(context: ProtectionGapContext, row: Row, seenAt: number, detail?: string): void {
  context.database
    .query("UPDATE protection_gaps SET last_seen_at = ?, detail = ? WHERE id = ?")
    .run(seenAt, detail ?? row.detail, row.id);
}

/**
 * Whether the Service itself was not running for a while before `now`: the
 * check ran on a steady beat, and a hole longer than the threshold since the
 * last one means the process was suspended, typically by the machine sleeping.
 * That time is not a Protection Gap, because the definition counts only what
 * happened while the Service ran, and a gap for every night's sleep would
 * teach the user to ignore the list.
 */
function wasSuspended(context: ProtectionGapContext, now: number): boolean {
  return context.lastCheckedAt !== undefined && now - context.lastCheckedAt > context.thresholdMs;
}

/**
 * Closes the gaps a previous Service lifetime left open, each at the last
 * moment it was confirmed. A clean stop closes them itself; this covers a
 * crash. Returns how many were closed. Nothing is published: at start-up no
 * client is connected yet, and the app reads the list when it opens it.
 */
export function recoverProtectionGaps(context: ProtectionGapContext): number {
  const rows = openRows(context.database);
  for (const row of rows) {
    context.database
      .query("UPDATE protection_gaps SET ended_at = last_seen_at WHERE id = ?")
      .run(row.id);
  }
  return rows.length;
}

/**
 * Takes in one heartbeat. Any heartbeat ends a `no-extension` gap; the
 * browser's own report then opens or closes its `incognito` and `fault` gaps.
 */
export function recordExtensionReport(context: ProtectionGapContext, report: ExtensionReport, now: number): void {
  const suspended = wasSuspended(context, now);
  context.lastHeartbeats.set(report.browser, now);
  const rows = openRows(context.database);

  for (const row of rows) {
    // The browserless gap means no browser was ever heard, so any heartbeat
    // ends it; a browser's own gap ends only on that browser's heartbeat.
    if (row.kind !== "no-extension" || (row.browser !== "" && row.browser !== report.browser)) continue;
    // After a suspension the silence ended when the Service stopped
    // watching, not when it woke up and heard the heartbeat.
    closeGap(context, row, suspended ? (context.lastCheckedAt ?? now) : now);
  }

  const mine = rows.filter((row) => row.kind !== "no-extension" && row.browser === report.browser);

  if (report.incognitoAllowed !== undefined) {
    const open = mine.find((row) => row.kind === "incognito");
    if (report.incognitoAllowed && open) closeGap(context, open, now);
    else if (!report.incognitoAllowed && open) touch(context, open, now);
    else if (!report.incognitoAllowed) openGap(context, { kind: "incognito", browser: report.browser }, now, now);
  }

  if (report.faults !== undefined) {
    const reported = new Map(report.faults.map((fault) => [fault.code, fault.detail ?? ""]));
    for (const row of mine.filter((item) => item.kind === "fault")) {
      if (reported.has(row.code)) {
        touch(context, row, now, reported.get(row.code));
        reported.delete(row.code);
      } else {
        closeGap(context, row, now);
      }
    }
    for (const [code, detail] of reported) {
      openGap(context, { kind: "fault", browser: report.browser, code, detail }, now, now);
    }
  }
}

/**
 * The Service clock's beat. Opens a `no-extension` gap for each browser that
 * has been silent for longer than the threshold, dated from its last
 * heartbeat, and closes a browser's own `incognito` and `fault` gaps once it
 * has gone silent. Before any browser has been heard, one browserless gap
 * covers the silence. After a suspension it starts watching afresh instead of
 * counting the sleep.
 */
export function checkProtectionGaps(context: ProtectionGapContext, now: number): void {
  if (wasSuspended(context, now)) {
    const asleepAt = context.lastCheckedAt ?? now;
    // A gap a heartbeat confirmed after waking belongs to the new watch.
    for (const row of openRows(context.database)) {
      if (row.last_seen_at <= asleepAt) closeGap(context, row, asleepAt);
    }
    // Silence is measured from now; a heartbeat heard on waking is later
    // still, and `silentSince` below takes whichever is later.
    context.watchingSince = now;
  }
  context.lastCheckedAt = now;

  const rows = openRows(context.database);
  for (const row of rows) {
    if (row.kind === "no-extension") touch(context, row, now);
    else if (now - row.last_seen_at > context.thresholdMs) closeGap(context, row, row.last_seen_at);
  }

  const silentSince = (lastHeartbeat: number | undefined): number =>
    Math.max(lastHeartbeat ?? context.watchingSince, context.watchingSince);
  const isOpenFor = (browser: string): boolean =>
    rows.some((row) => row.kind === "no-extension" && row.browser === browser);

  if (context.lastHeartbeats.size === 0) {
    const since = silentSince(undefined);
    if (now - since > context.thresholdMs && !isOpenFor("")) openGap(context, { kind: "no-extension" }, since, now);
    return;
  }
  for (const [browser, lastHeartbeat] of context.lastHeartbeats) {
    const since = silentSince(lastHeartbeat);
    if (now - since > context.thresholdMs && !isOpenFor(browser)) {
      openGap(context, { kind: "no-extension", browser }, since, now);
    }
  }
}

/** Closes every open gap at `now`, because the Service is stopping and will no longer watch. */
export function stopWatchingProtectionGaps(context: ProtectionGapContext, now: number): void {
  for (const row of openRows(context.database)) closeGap(context, row, now);
}

/** The most recent gaps, open and closed, newest first. */
export function listProtectionGaps(database: Database, limit = 100): ProtectionGap[] {
  const rows = database
    .query("SELECT * FROM protection_gaps ORDER BY started_at DESC, id DESC LIMIT ?")
    .all(Math.max(1, Math.min(limit, 500))) as Row[];
  return rows.map(toGap);
}
