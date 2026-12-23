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

/**
 * What "start my last Dungeon" would do, resolved against the vault as it is
 * now (issue #19). The side panel shows `allowlist` before the run begins, as
 * ADR-0018 requires of every launcher.
 */
export interface QuickStartPlan {
  realm: string;
  preset: string | undefined;
  minutes: number;
  /** The effective allowlist the run would fix at start, normalised and sorted. */
  allowlist: string[];
}

/**
 * The Realm in front in the app and its three theme tokens, as the side panel
 * dresses itself from them (issue #127). `realm` is null when none is known.
 * A token is null when the Realm sets none; `font` is the Realm's typography
 * name (`sans`, `serif` or `mono`), which the panel maps to a font stack.
 */
export interface PanelContext {
  realm: {
    path: string;
    name: string;
    wash: string | null;
    accent: string | null;
    font: string | null;
  } | null;
}

/**
 * Hostnames normalised the one way (`normaliseHost`), each once, sorted. An
 * entry that is not a hostname is dropped: the compiler would drop it anyway,
 * and the launcher must not show a site the browser never blocks.
 */
function hostList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const host = normaliseHost(value);
    if (host !== undefined) seen.add(host);
  }
  return [...seen].sort();
}

/**
 * Whether a rule on `parent` reaches `host`: the host itself or any subdomain
 * of it, the way a DNR `requestDomains` entry matches. Both sides are
 * normalised hostnames.
 */
export function coversHost(parent: string, host: string): boolean {
  return host === parent || host.endsWith(`.${parent}`);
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
 *
 * Subdomain overlaps are settled here, once (issue #49). The most specific
 * entry decides a host, so an allowed `google.com` never reopens a blocked
 * `news.google.com`; the compiler enforces that with excluded domains, and
 * priority only settles two tiers naming the very same host. Two overlaps
 * are settled in the lists themselves. An allowlist entry at or under an
 * always-blocked site is dropped, since nothing reopens one. A Soft Block whose
 * nearest listed parent is Hard, or that sits under an always-blocked site,
 * becomes Hard: the phrase could never open it, so calling it Soft would lie.
 */
export function resolveEffectiveRules(
  realmAllowlist: string[],
  preset: Preset | undefined,
  alwaysBlocked: string[] = [],
): EffectiveRules {
  const always = hostList(alwaysBlocked);
  if (!preset) return { alwaysBlocked: always, allowlist: [], hard: [], soft: [] };

  const underAlways = (host: string) => always.some((parent) => coversHost(parent, host));
  const allowlist = hostList([...realmAllowlist, ...preset.allowlist]).filter((host) => !underAlways(host));
  const allowed = new Set([...allowlist, ...always]);
  const blocks = presetBlocks(preset).filter((block) => !allowed.has(block.host));

  // Every listed host and what it says, so a Soft Block can find the nearest
  // entry above it. Shorter hosts first: a Soft parent turned Hard has to be
  // settled before its own Soft subdomains look at it.
  const verdict = new Map<string, "allow" | "hard" | "soft">();
  for (const host of allowlist) verdict.set(host, "allow");
  for (const block of blocks) verdict.set(block.host, block.kind);
  const nearestParent = (host: string): "allow" | "hard" | "soft" | undefined => {
    for (let dot = host.indexOf("."); dot !== -1; dot = host.indexOf(".", dot + 1)) {
      const found = verdict.get(host.slice(dot + 1));
      if (found) return found;
    }
    return undefined;
  };
  const byLength = [...blocks].sort((a, b) => a.host.split(".").length - b.host.split(".").length);
  for (const block of byLength) {
    if (block.kind === "soft" && (underAlways(block.host) || nearestParent(block.host) === "hard")) {
      verdict.set(block.host, "hard");
    }
  }

  const hard: string[] = [];
  const soft: string[] = [];
  for (const block of blocks) (verdict.get(block.host) === "soft" ? soft : hard).push(block.host);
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
 * lower-cased, with any scheme, path, query, port or trailing dot dropped, and
 * a leading `www.` too, so pasting `https://www.reddit.com/r/all` gives
 * `reddit.com` and blocks the whole site. Returns `undefined` when what is
 * left is not a hostname. A Domain is a website here, always.
 *
 * This is the only normaliser (issue #49): the resolver, the rule compiler,
 * Soft Block passes and the Preset and Realm files all read hosts through it,
 * so a hand-edited `YouTube.com/` is shown and enforced in one form.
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
  if (!new RegExp(`^${label}(?:\\.${label})*$`).test(host)) return undefined;
  // `www.com` keeps its `www.`: what would be left is a bare top-level domain.
  const bare = host.replace(/^www\./, "");
  return bare !== host && bare.includes(".") ? bare : host;
}

/** Milliseconds of focus so far: the run up to `at`, less every paused stretch. */
export function focusMillis(
  run: Pick<DungeonRun, "startedAt" | "endsAt" | "pausedAt" | "pausedMs">,
  at: number,
): number {
  const end = Math.min(at, run.endsAt);
  const openPause = run.pausedAt === undefined ? 0 : Math.max(0, end - run.pausedAt);
  return Math.max(0, end - run.startedAt - run.pausedMs - openPause);
}

/** `mm:ss`, or `h:mm:ss` past an hour. Never negative. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}
