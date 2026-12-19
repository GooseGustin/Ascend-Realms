/**
 * The Dungeon's cross-process shapes, and the one rule resolver both the
 * launcher and the Service use.
 *
 * The resolver lives here rather than in the Service because the launcher has
 * to show the effective rules *before* a run starts (ADR-0018), and the
 * Service has to fix the same rules *at* start. Two implementations of one
 * precedence order is how "why is this blocked?" gets two answers.
 */

import type { SoftPass } from "./blocking.js";

/** Where the user-level Presets live, vault-relative (ADR-0013). */
export const PRESETS_PATH = "Core/Presets.md";

/**
 * A Preset as `Core/Presets.md` declares it (DESIGN.md §6, ADR-0018). Every
 * list holds hostnames, never Realm names: a domain is a website here.
 */
export interface Preset {
  name: string;
  allowlist: string[];
  blocklist: string[];
  hard: string[];
  soft: string[];
  /** The phrase typed to Override; `undefined` when the Preset sets none. */
  phrase: string | undefined;
  suggestedMinutes: number | undefined;
}

/**
 * The rules a Dungeon runs under, resolved once at start. `alwaysBlocked` is
 * the Always-Blocked List (ADR-0032), which no allowlist reopens; it is empty
 * until that list ships.
 */
export interface EffectiveRules {
  alwaysBlocked: string[];
  allowlist: string[];
  hard: string[];
  soft: string[];
}

/** A run in progress, as the Service reports it. Times are epoch milliseconds. */
export interface DungeonRun {
  id: string;
  /** The Realm fixed at start; switching Realm Tab never changes it. */
  realm: string;
  preset: string | undefined;
  status: "running" | "paused";
  startedAt: number;
  /** Fixed at start. Only +5m and a shortening move it, never a pause. */
  endsAt: number;
  /** Set while paused. */
  pausedAt: number | undefined;
  /** Paused time already closed off by a resume, in milliseconds. */
  pausedMs: number;
  interruptions: number;
  overrides: number;
  blockedAttempts: number;
  /** Whether ending early, shortening or passing a Soft Block needs a phrase typed. */
  needsPhrase: boolean;
  rules: EffectiveRules;
  /** Soft Blocks passed in this run and still open (issue #13). */
  passes: SoftPass[];
}

/** How a run ended. `recovered` means a Service restart found it already past its end. */
export type SessionEndReason = "completed" | "ended-early" | "recovered";

/** A finished run: what `Core/Sessions/YYYY-MM-DD.md` records, plus where. */
export interface SessionRecord {
  id: string;
  realm: string;
  preset: string | undefined;
  startedAt: number;
  endedAt: number;
  focusMinutes: number;
  interruptions: number;
  overrides: number;
  blockedAttempts: number;
  reason: SessionEndReason;
  /**
   * Cards reviewed while the run lasted, counted from the Review Log. Absent
   * when none were, so a Session without flashcards reads as it always did.
   */
  cardsReviewed?: number;
  /** How many of those were not graded `again`. Present exactly when `cardsReviewed` is. */
  cardsPassed?: number;
  /** The vault-relative Session note the record was appended to. */
  path: string;
}

/**
 * Everything the Dungeon panel draws from. `now` is the Service's clock at the
 * moment of the answer, so the tab can count down against the Service rather
 * than its own throttled timers.
 */
export interface DungeonState {
  now: number;
  run: DungeonRun | undefined;
  /** The last finished run, until the user starts another or dismisses it. */
  last: SessionRecord | undefined;
}

/** The state plus the Presets, which the launcher needs and state events do not carry. */
export interface DungeonOverview extends DungeonState {
  presets: Preset[];
}

function hostList(values: string[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const host = value.trim().toLowerCase();
    if (host) seen.add(host);
  }
  return [...seen].sort();
}

/**
 * Resolves the effective rules in ADR-0018's order: the Always-Blocked List
 * first; then "allowed now", the Realm allowlist united with the Preset's,
 * which never reopens an always-blocked site; then everything else on the
 * Preset, Hard or Soft.
 *
 * A blocklist entry the Preset classifies as neither is treated as Hard: an
 * unclassified distraction should fail closed, and a user who wants a way
 * through can list it under `soft`. An entry listed as both is Hard, for the
 * same reason. With no Preset, only the Always-Blocked List applies.
 */
export function resolveEffectiveRules(
  realmAllowlist: string[],
  preset: Preset | undefined,
  alwaysBlocked: string[] = [],
): EffectiveRules {
  const always = hostList(alwaysBlocked);
  const alwaysSet = new Set(always);
  if (!preset) return { alwaysBlocked: always, allowlist: [], hard: [], soft: [] };

  const allowlist = hostList([...realmAllowlist, ...preset.allowlist]).filter(
    (host) => !alwaysSet.has(host),
  );
  const allowed = new Set([...allowlist, ...always]);
  const hard: string[] = [];
  const soft: string[] = [];
  for (const block of presetBlocks(preset)) {
    if (allowed.has(block.host)) continue;
    (block.kind === "soft" ? soft : hard).push(block.host);
  }
  return { alwaysBlocked: always, allowlist, hard, soft };
}

/** One site a Preset blocks, and how: Hard never loads, Soft asks for the phrase. */
export interface PresetBlock {
  host: string;
  kind: "hard" | "soft";
}

/**
 * Every site a Preset blocks, each classified once, sorted by hostname. The
 * resolver and the Focus settings editor both read a Preset through this, so
 * the page shows a site as Hard exactly when a Dungeon would treat it so.
 *
 * A blocklist entry the Preset classifies as neither is Hard: an unclassified
 * distraction should fail closed, and a user who wants a way through can list
 * it under `soft`. An entry listed as both is Hard, for the same reason.
 */
export function presetBlocks(preset: Pick<Preset, "blocklist" | "hard" | "soft">): PresetBlock[] {
  const declaredHard = new Set(hostList(preset.hard));
  const declaredSoft = new Set(hostList(preset.soft));
  return hostList([...preset.blocklist, ...preset.hard, ...preset.soft]).map((host) => ({
    host,
    kind: declaredSoft.has(host) && !declaredHard.has(host) ? "soft" : "hard",
  }));
}

/**
 * A hostname as a Preset stores it, from whatever the user typed: trimmed,
 * lower-cased, with any scheme, path, query or port dropped, so pasting
 * `https://www.reddit.com/r/all` gives `www.reddit.com`. Returns `undefined`
 * when what is left is not a hostname. A Domain is a website here, always.
 */
export function normaliseHost(value: string): string | undefined {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  if (host.length === 0 || host.length > 253) return undefined;
  const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
  return new RegExp(`^${label}(?:\\.${label})*$`).test(host) ? host : undefined;
}

/** Milliseconds of focus so far: the run up to `at`, less every paused stretch. */
export function focusMillis(run: DungeonRun, at: number): number {
  const end = Math.min(at, run.endsAt);
  const openPause = run.pausedAt === undefined ? 0 : Math.max(0, end - run.pausedAt);
  return Math.max(0, end - run.startedAt - run.pausedMs - openPause);
}
