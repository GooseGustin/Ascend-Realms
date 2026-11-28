import { BellRing, Timer, X } from "lucide-react";
import { type Notice, NOTICE_FRESH_MS, type NoticeKind, reminderNotice, type ReminderFired } from "@ascend/shared";

/**
 * Toasts: notices the Service pushes that the user did not ask for, shown in
 * the corner of the app tab — a Reminder coming due, or a Dungeon ending on
 * its own. The browser notification is the other half: the Service sends it
 * to one extension, and skips it while the user is looking at this tab,
 * because the toast is then already in front of them (issue #21).
 *
 * A toast stays until it is dismissed. It exists to interrupt, and one that
 * faded on its own while the user looked at another window would have rung
 * for nobody.
 */

/** One toast as the corner shows it. */
export interface Toast {
  /** The notice's id, so a replayed event does not stack a duplicate. */
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  missed: boolean;
}

/**
 * How old a notice may be and still be shown. A tab opened, or a socket
 * replayed, long after the firing would otherwise ring for something the user
 * has already lived through. The Service uses the same limit for browsers.
 */
export const TOAST_FRESH_MS = NOTICE_FRESH_MS;

/** The toast for a `notice.raised` event, or `undefined` when it is too old to interrupt for. */
export function noticeToast(notice: Notice, now: number): Toast | undefined {
  if (now - notice.createdAt > TOAST_FRESH_MS) return undefined;
  return { id: notice.id, kind: notice.kind, title: notice.title, body: notice.body, missed: notice.missed };
}

/**
 * The toast for a fired Reminder, worded as the Service's notice is: a late
 * firing says when it was due, "Missed at 14:30".
 */
export function reminderToast(reminder: ReminderFired, now: number): Toast | undefined {
  return noticeToast(reminderNotice(reminder), now);
}

/** Adds a toast unless one with the same id is already showing. */
export function addToast(toasts: Toast[], toast: Toast): Toast[] {
  return toasts.some((existing) => existing.id === toast.id) ? toasts : [...toasts, toast];
}

/** The corner stack. Renders nothing when there is nothing to say. */
export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" aria-live="polite" aria-label="Notifications" role="region">
      {toasts.map((toast) => {
        const Icon = toast.kind === "dungeon-ended" ? Timer : BellRing;
        return (
          <div className={`toast${toast.missed ? " toast-missed" : ""}`} key={toast.id} role="status">
            <Icon className="toast-icon" aria-hidden="true" />
            <div className="toast-text">
              <strong>{toast.title}</strong>
              <span>{toast.body}</span>
            </div>
            <button
              className="toast-dismiss"
              type="button"
              aria-label={`Dismiss: ${toast.title}`}
              onClick={() => onDismiss(toast.id)}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
