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
  // A browser refusing its rules has no message of its own: the extension
  // carries it as the `DYNAMIC_RULES_FAULT` in every heartbeat, which the
  // Service records as a Protection Gap until it clears (issue #22).
  /**
   * Command, extension only: `{ host, phrase }` typed on a Soft Block's
   * challenge page (issue #13). Answered with a `SoftPassGrant`, or the error
   * `wrong_phrase`. The pass reaches every browser as a `blocking.rules` event.
   */
  pass: "blocking.pass",
} as const;

/** Where the Always-Blocked List lives, vault-relative (ADR-0032). */
export const BLOCKLIST_PATH = "Core/Blocklist.md";

/**
 * The socket messages of the Always-Blocked List (issues #15 and #16). Each
 * answers with an `AlwaysBlockedList`, so the Focus settings page redraws
 * from one reply whatever it asked.
 *
 * Tightening is instant and loosening is slow (ADR-0032): `add` applies at
 * once, while `remove` needs the Lock Passphrase and queues a Pending Removal
 * that applies 24 hours later. `cancel` takes a Pending Removal back and needs
 * nothing, since it only tightens.
 */
export const ALWAYS_BLOCKED_MESSAGES = {
  /** Command: the list as the Service enforces it. */
  list: "blocklist.list",
  /**
   * Command: `{ site }` or `{ category }` added to `Core/Blocklist.md` and
   * enforced at once. A category must be one of `ALWAYS_BLOCKED_CATEGORIES`
   * (issue #17); anything else is refused with `invalid_category`.
   */
  add: "blocklist.add",
  /**
   * Command: `{ site, passphrase }` or `{ category, passphrase }`. Takes the
   * entry out of `Core/Blocklist.md` and queues its Pending Removal, or
   * authorises one a hand edit started.
   * Errors: `lock_not_set`, `wrong_passphrase`, `not_blocked`.
   */
  remove: "blocklist.remove",
  /**
   * Command: `{ site }` or `{ category }`. Drops the Pending Removal and
   * writes the entry back to the file.
   */
  cancel: "blocklist.cancel",
  /**
   * Command: `{ passphrase, holder }`. Sets the Lock Passphrase; refused with
   * `lock_already_set` while one is set. Only its hash is kept, in the OS
   * credential store.
   */
  setPassphrase: "passphrase.set",
  /** Command: starts the 7-day wait that clears a forgotten Lock Passphrase. */
  recoverPassphrase: "passphrase.recover",
} as const;

/**
 * The categories the Always-Blocked List can block, each backed by a static
 * ruleset the extension bundles (issue #17). `adult` is compiled from
 * StevenBlack's porn-only hosts file (ADR-0033). A name in `categories:` that
 * is not here is ignored, because nothing could enforce it.
 */
export const ALWAYS_BLOCKED_CATEGORIES = ["adult"] as const;

/** One of `ALWAYS_BLOCKED_CATEGORIES`. */
export type AlwaysBlockedCategory = (typeof ALWAYS_BLOCKED_CATEGORIES)[number];

/** Whether a string names a category the extension can enforce. */
export function isAlwaysBlockedCategory(value: string): value is AlwaysBlockedCategory {
  return (ALWAYS_BLOCKED_CATEGORIES as readonly string[]).includes(value);
}

/** What an Always-Blocked entry is: a hostname, or a bundled category. */
export type AlwaysBlockedKind = "site" | "category";

/**
 * Which entry a `blocklist.add`, `remove` or `cancel` names, as its payload
 * carries it: a site or a category, never both.
 */
export type AlwaysBlockedTarget = { site: string } | { category: string };

/** How long a Pending Removal waits once the Lock Passphrase authorises it (ADR-0032). */
export const PENDING_REMOVAL_MS = 24 * 60 * 60 * 1000;

/** How long recovering a forgotten Lock Passphrase waits (ADR-0032). */
export const PASSPHRASE_RECOVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** The shortest Lock Passphrase the Service accepts. */
export const PASSPHRASE_MIN_LENGTH = 8;

/**
 * Who holds the Lock Passphrase: the user, or a trusted person who set it so
 * the user never knows it. Recorded only so Focus settings can say which.
 */
export type PassphraseHolder = "self" | "trusted";

/**
 * A site or category taken off the Always-Blocked List that is still
 * enforced. A removal
 * asked for in Focus settings is authorised when it is queued; one a hand
 * edit to `Core/Blocklist.md` started waits for the Lock Passphrase, and its
 * 24 hours start only once that is entered.
 */
export interface PendingRemoval {
  kind: AlwaysBlockedKind;
  entry: string;
  /** When the removal was asked for, or first seen missing from the file. Epoch ms. */
  requestedAt: number;
  /** When it stops being enforced; absent while it awaits the Lock Passphrase. Epoch ms. */
  effectiveAt?: number | undefined;
}

/** Whether the Lock Passphrase is set, by whom, and any recovery under way. */
export interface PassphraseStatus {
  set: boolean;
  holder?: PassphraseHolder | undefined;
  /** When a recovery started from Focus settings clears the passphrase. Epoch ms. */
  recoveryEndsAt?: number | undefined;
}

/**
 * The Always-Blocked List's share of the rules: blocked at all times, with no
 * end time, in or out of a Dungeon. These are the sites the Service last
 * enforced, not whatever `Core/Blocklist.md` says now: a line deleted from
 * the file is still here until its removal is allowed (ADR-0032).
 *
 * Categories (issue #17, ADR-0033) are their own field, so the extension
 * never mistakes a category name for a hostname: each one enables a static
 * ruleset the extension bundles, rather than becoming dynamic rules.
 */
export interface AlwaysBlockedRules {
  sites: string[];
  /** Enforced categories, sorted, Pending Removals included. */
  categories: string[];
}

/** What the Focus settings page shows of the Always-Blocked List. */
export interface AlwaysBlockedList {
  /** Every site the Service enforces, sorted, Pending Removals included. */
  sites: string[];
  /** Every category the Service enforces, sorted, Pending Removals included. */
  categories: string[];
  /**
   * Enforced sites and categories on their way off the list, sorted by kind
   * then entry. Every enforced entry missing from `Core/Blocklist.md` is
   * one, so the page shows
   * where the file and the enforced list differ rather than hiding it.
   */
  pending: PendingRemoval[];
  passphrase: PassphraseStatus;
}

/** How long one pass keeps a Soft Block open (CONTEXT.md, "Soft Block"). */
export const PASS_MINUTES = 10;

/**
 * A Soft Block the user passed: `host` loads until `until`, epoch
 * milliseconds on the Service clock. The Service holds the pass and takes it
 * back at that time. The extension also lets it go then by itself, so a pass
 * never outlives its ten minutes because the Service went away.
 */
export interface SoftPass {
  host: string;
  until: number;
}

/** What `blocking.pass` answers: the pass, and the rules it put in force. */
export interface SoftPassGrant {
  pass: SoftPass;
  /**
   * The full rules with the pass in them. The asking browser applies these
   * before it opens the site rather than waiting for the event, so the page
   * it opens is not met by the challenge again.
   */
  rules: BlockingRules;
}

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
  /** The Realm the run is in, so the challenge page can name the Dungeon. */
  realm: string;
  /** The run's Preset. A run with Soft Blocks always has one. */
  preset: string | undefined;
  /** Whether a pass needs the Preset's phrase. A Preset may set none. */
  needsPhrase: boolean;
  /** Soft Blocks passed and still open. They end with the run, whatever their `until`. */
  passes: SoftPass[];
}

/**
 * Everything the extension enforces. One field per source of blocking, so a
 * source can be added without changing the meaning of another: the
 * Always-Blocked List (issue #15) is its own field with no end time, and
 * Soft Block passes (issue #13) ride on the run they were granted in, since
 * a pass means nothing once its Dungeon is over.
 */
export interface BlockingRules {
  /** Blocked at all times, whether or not a Dungeon runs. */
  alwaysBlocked: AlwaysBlockedRules;
  /** The run in progress, or `undefined` when no Dungeon runs. */
  dungeon: DungeonBlocking | undefined;
}

/**
 * The rules in force: the Always-Blocked List's sites and categories, and the run's. A
 * Preset-less run carries empty lists, so it blocks nothing per run, but it
 * is still sent: the run's end time is what the extension counts blocked
 * attempts against.
 */
export function blockingRulesFor(
  run: DungeonRun | undefined,
  alwaysBlocked: readonly string[] = [],
  categories: readonly string[] = [],
): BlockingRules {
  return {
    alwaysBlocked: { sites: [...alwaysBlocked], categories: [...categories] },
    dungeon: run
      ? {
          runId: run.id,
          endsAt: run.endsAt,
          rules: run.rules,
          realm: run.realm,
          preset: run.preset,
          needsPhrase: run.needsPhrase,
          passes: run.passes,
        }
      : undefined,
  };
}

function hostArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function passArray(value: unknown): SoftPass[] {
  if (!Array.isArray(value)) return [];
  const passes: SoftPass[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const { host, until } = item;
    if (typeof host === "string" && host.length > 0 && typeof until === "number" && Number.isFinite(until)) {
      passes.push({ host, until });
    }
  }
  return passes;
}

/**
 * Narrows a `BlockingRules` that came over the socket or out of storage.
 * Returns `undefined` for anything malformed, so a bad message is ignored
 * rather than clearing the rules the browser is enforcing.
 *
 * The fields issues #13 and #15 added are read leniently. Rules an older
 * extension stored before an upgrade lack them, and refusing those would
 * leave the browser enforcing nothing until it next reached the Service. A
 * missing pass list reads as no passes, which is the closed side; a missing
 * Always-Blocked List reads as empty, since a browser that stored none was
 * never sent one. A list that is present but malformed refuses the whole
 * message, so a bad payload never shrinks the list in force. Categories
 * (issue #17) are read the same way: missing reads as none, malformed
 * refuses.
 */
export function parseBlockingRules(value: unknown): BlockingRules | undefined {
  if (!isRecord(value)) return undefined;
  let alwaysBlocked: AlwaysBlockedRules = { sites: [], categories: [] };
  if (value.alwaysBlocked !== undefined) {
    if (!isRecord(value.alwaysBlocked)) return undefined;
    const sites = hostArray(value.alwaysBlocked.sites);
    if (!sites) return undefined;
    const categories =
      value.alwaysBlocked.categories === undefined ? [] : hostArray(value.alwaysBlocked.categories);
    if (!categories) return undefined;
    alwaysBlocked = { sites, categories };
  }
  const dungeon = value.dungeon;
  if (dungeon === undefined || dungeon === null) return { alwaysBlocked, dungeon: undefined };
  if (!isRecord(dungeon) || !isRecord(dungeon.rules)) return undefined;
  const { runId, endsAt, rules } = dungeon;
  if (typeof runId !== "string" || runId.length === 0) return undefined;
  if (typeof endsAt !== "number" || !Number.isFinite(endsAt)) return undefined;
  const runAlwaysBlocked = hostArray(rules.alwaysBlocked);
  const allowlist = hostArray(rules.allowlist);
  const hard = hostArray(rules.hard);
  const soft = hostArray(rules.soft);
  if (!runAlwaysBlocked || !allowlist || !hard || !soft) return undefined;
  return {
    alwaysBlocked,
    dungeon: {
      runId,
      endsAt,
      rules: { alwaysBlocked: runAlwaysBlocked, allowlist, hard, soft },
      realm: typeof dungeon.realm === "string" ? dungeon.realm : "",
      preset: typeof dungeon.preset === "string" ? dungeon.preset : undefined,
      // Unknown means ask: a phrase field the Service then ignores costs nothing.
      needsPhrase: dungeon.needsPhrase !== false,
      passes: passArray(dungeon.passes),
    },
  };
}
