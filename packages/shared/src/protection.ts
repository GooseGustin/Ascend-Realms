/**
 * Protection Gaps (CONTEXT.md): periods the Service could detect when
 * blocking was not in force, such as no extension heartbeat while the Service
 * ran, or Incognito without extension access.
 *
 * The extension tells the Service what it knows about its own enforcement in
 * every heartbeat; the Service turns that, and the silence when no heartbeat
 * arrives, into gap records. Gaps live in the SQLite cache only. They are
 * never written to the vault in Stage 2.
 */

/**
 * What kind of gap a record is:
 * - `no-extension`: no extension heartbeat reached the Service for longer than
 *   the threshold, so no browser was known to be enforcing anything;
 * - `incognito`: a browser's extension reported that it may not run in
 *   Incognito windows, so a private window there is unblocked;
 * - `fault`: a browser's extension reported that part of its enforcement
 *   failed, for example a ruleset that would not enable (ADR-0033).
 */
export type ProtectionGapKind = "no-extension" | "incognito" | "fault";

/** One Protection Gap, open (no `endedAt`) or closed. Times are ISO strings. */
export interface ProtectionGap {
  id: number;
  kind: ProtectionGapKind;
  /** The browser the gap belongs to; absent only for a `no-extension` gap opened before any browser was heard. */
  browser: string | undefined;
  /** For `fault`, the extension's stable code, e.g. `ruleset:adult`. */
  code: string | undefined;
  /** Free text from the extension explaining a fault, for display only. */
  detail: string | undefined;
  startedAt: string;
  /** Absent while the gap is still open. */
  endedAt: string | undefined;
}

/**
 * One enforcement failure the extension is currently aware of. It keeps
 * reporting the fault in every heartbeat while it lasts; leaving it out of a
 * heartbeat is how the extension says it has cleared.
 */
export interface ProtectionFault {
  /** Stable and machine-readable: `[a-z0-9_.:-]`, at most 64 characters. */
  code: string;
  /** Human-readable, at most 200 characters; shown in the app as is. */
  detail?: string | undefined;
}

/**
 * The fault code for a declarativeNetRequest ruleset that failed to enable,
 * e.g. `ruleset:adult` when `updateEnabledRulesets` rejects on a rule-count
 * limit (docs/stage2-adult-blocklist-research.md).
 */
export function rulesetFaultCode(rulesetId: string): string {
  return `ruleset:${rulesetId}`;
}

/**
 * The fault code for Chrome refusing the dynamic rules a Dungeon or the
 * Always-Blocked List needs (`updateDynamicRules` rejected, issue #12). Chrome
 * applies such an update whole or not at all, so the browser is enforcing the
 * old rules or none while the user believes they are protected.
 */
export const DYNAMIC_RULES_FAULT = "dnr:dynamic";

/** The rule a fault code must match; the Service refuses a heartbeat that breaks it. */
export const PROTECTION_FAULT_CODE_RULE = /^[a-z0-9_.:-]{1,64}$/;
