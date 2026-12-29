import type { SessionRecord } from "./dungeon.js";
import type { ReminderFired } from "./reminders.js";

/**
 * Notices: what the Service has to tell the user that the user did not ask
 * for (issue #21). Today that is a Reminder coming due and a Dungeon ending on
 * its own, and vault sync halting on a conflict (ADR-0014). One notice has two
 * surfaces: a toast in every open app tab, and one browser notification
 * through the extension, in one browser only.
 *
 * The wording lives here, in the shared package, so the toast and the
 * extension's notification say the same thing.
 */

/** What raised the notice. */
export type NoticeKind = "reminder" | "dungeon-ended" | "sync-halted";

/** One notice, as the Service records and delivers it. */
export interface Notice {
  /**
   * Stable for one firing and unique across firings. It keys the Service's
   * delivery record, the app's toast and the extension's notification, which
   * is what stops a resend from showing twice anywhere.
   */
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  /** True for a Reminder that fired late; the toast is styled to say so. */
  missed: boolean;
  /** When the Service raised it, in epoch milliseconds. */
  createdAt: number;
}

/**
 * How old a notice may be and still be shown or delivered. A tab opened, a
 * socket replayed or a browser connected long after the firing would
 * otherwise ring for something the user has already lived through.
 */
export const NOTICE_FRESH_MS = 15 * 60 * 1000;

/**
 * How long the Service waits for the chosen browser to acknowledge a notice
 * before it offers the notice to the next one.
 */
export const NOTICE_ACK_TIMEOUT_MS = 10_000;

/** The event the Service sends to the one extension chosen to show a notice. */
export const NOTICE_SHOW = "notice.show";

/** The command the extension answers {@link NOTICE_SHOW} with. */
export const NOTICE_ACK = "notice.ack";

/** The command an app tab reports whether the user is looking at it with. */
export const APP_PRESENCE = "app.presence";

/** The notice for a fired Reminder. A late one says when it was due: "Missed at 14:30". */
export function reminderNotice(reminder: ReminderFired): Notice {
  return {
    id: `reminder:${reminder.path}:${reminder.line}:${reminder.time}:${reminder.firedAt}`,
    kind: "reminder",
    title: reminder.missed ? `Missed at ${reminder.time}` : `Reminder · ${reminder.time}`,
    body: reminder.text,
    missed: reminder.missed,
    createdAt: reminder.firedAt,
  };
}

/**
 * The notice for a Dungeon that ended on its own, or `undefined` for one the
 * user ended early: they were there, and a notification would tell them what
 * they just did. A run closed by a restart is announced, because the user was
 * promised a notice at its end and the Service was not there to give it.
 */
export function dungeonEndedNotice(record: SessionRecord, now: number): Notice | undefined {
  if (record.reason === "ended-early") return undefined;
  const scope = record.preset ? `${record.realm} · ${record.preset}` : record.realm;
  const minutes = `${record.focusMinutes} focus minute${record.focusMinutes === 1 ? "" : "s"}`;
  return {
    id: `dungeon-ended:${record.id}`,
    kind: "dungeon-ended",
    title: "Dungeon ended",
    body:
      record.reason === "recovered"
        ? `${scope}: ${minutes}, closed while Ascend was not running`
        : `${scope}: ${minutes}`,
    missed: false,
    createdAt: now,
  };
}

/**
 * The notice for vault sync halting on a conflict. ADR-0014: the Service never
 * fails quietly on anything that stops the vault being saved, and the app tab
 * may go unopened for days, so a halt is announced the way a Reminder is.
 */
export function syncHaltedNotice(paths: string[], now: number): Notice {
  const files = paths.length > 0 ? paths.join(", ") : "the vault";
  return {
    id: `sync-halted:${now}`,
    kind: "sync-halted",
    title: "Vault sync halted",
    body: `Pulling changes conflicted in ${files}. Auto-commit is paused and both versions are kept; open Ascend to choose which version to keep.`,
    missed: false,
    createdAt: now,
  };
}

/** Whether `value` has the shape of a {@link Notice}; both ends check what they receive. */
export function isNotice(value: unknown): value is Notice {
  if (typeof value !== "object" || value === null) return false;
  const notice = value as Record<string, unknown>;
  return (
    typeof notice.id === "string" &&
    notice.id.length > 0 &&
    (notice.kind === "reminder" || notice.kind === "dungeon-ended" || notice.kind === "sync-halted") &&
    typeof notice.title === "string" &&
    typeof notice.body === "string" &&
    typeof notice.missed === "boolean" &&
    typeof notice.createdAt === "number"
  );
}
