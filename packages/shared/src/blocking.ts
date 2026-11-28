import type { DungeonRun, EffectiveRules } from "./dungeon.js";

/**
 * What the Service tells every connected extension to enforce, and the
 * message names both sides use for it (issue #12, Stage 2 spec).
 *
 * The Service resolves the effective rules once, when a Dungeon starts, with
 * the one resolver in `dungeon.ts`. This file only carries them: the
 * extension compiles them into Chrome blocking rules and never re-resolves
 * them, so a site is blocked in the browser exactly when the launcher said it
 * would be.
 */

/** The socket messages blocking travels on. */
export const BLOCKING_MESSAGES = {
  /**
   * Command: the rules in force now, answered with a `BlockingRules`. Event:
   * the rules changed (a run started, moved its end time, or ended); the
   * payload is the full `BlockingRules`, never a delta, so a browser that
   * missed one event is put right by the next.
   */
  rules: "blocking.rules",
  /** Command, extension only: `{ runId, count }` blocked page loads to add to the run. */
  attempts: "blocking.attempts",
  /** Command, extension only: `{ error }` — the browser refused the rules it was given. */
  failed: "blocking.failed",
  /** Event: an extension reported `blocking.failed`. Payload is a `BlockingFailure`. */
  failedEvent: "blocking.failed",
} as const;

/** A Dungeon's share of the rules: in force until `endsAt`, and not a moment after. */
export interface DungeonBlocking {
  /** The run the rules belong to; blocked attempts are reported against it. */
  runId: string;
  /**
   * Epoch milliseconds. The extension keeps enforcing until then even with no
   * Service to ask, and clears the rules itself once it passes.
   */
  endsAt: number;
  rules: EffectiveRules;
}

/**
 * Everything the extension enforces. One field per source of blocking, so a
 * source can be added without changing the meaning of another: the
 * Always-Blocked List (issue #15) joins as its own field with no end time,
 * and Soft Block passes (issue #13) as theirs.
 */
export interface BlockingRules {
  /** The run in progress, or `undefined` when no Dungeon runs. */
  dungeon: DungeonBlocking | undefined;
}

/** What the app is told when a browser could not apply its rules. */
export interface BlockingFailure {
  browser: string;
  error: string;
  at: number;
}

/**
 * The rules a run implies. A Preset-less run carries empty lists, so it
 * blocks nothing per run, but it is still sent: the run's end time is what
 * the extension counts blocked attempts against.
 */
export function blockingRulesFor(run: DungeonRun | undefined): BlockingRules {
  return {
    dungeon: run ? { runId: run.id, endsAt: run.endsAt, rules: run.rules } : undefined,
  };
}

function hostArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Narrows a `BlockingRules` that came over the socket or out of storage.
 * Returns `undefined` for anything malformed, so a bad message is ignored
 * rather than clearing the rules the browser is enforcing.
 */
export function parseBlockingRules(value: unknown): BlockingRules | undefined {
  if (!isRecord(value)) return undefined;
  const dungeon = value.dungeon;
  if (dungeon === undefined || dungeon === null) return { dungeon: undefined };
  if (!isRecord(dungeon) || !isRecord(dungeon.rules)) return undefined;
  const { runId, endsAt, rules } = dungeon;
  if (typeof runId !== "string" || runId.length === 0) return undefined;
  if (typeof endsAt !== "number" || !Number.isFinite(endsAt)) return undefined;
  const alwaysBlocked = hostArray(rules.alwaysBlocked);
  const allowlist = hostArray(rules.allowlist);
  const hard = hostArray(rules.hard);
  const soft = hostArray(rules.soft);
  if (!alwaysBlocked || !allowlist || !hard || !soft) return undefined;
  return { dungeon: { runId, endsAt, rules: { alwaysBlocked, allowlist, hard, soft } } };
}
