import { BellRing, X } from "lucide-react";
import type { ReminderFired } from "@ascend/shared";

/**
 * Toasts: notices the Service pushes that the user did not ask for, shown in
 * the corner of the app tab. Today that is Reminders. With the tab closed the
 * extension notifies instead (Stage 2, the extension's ticket); this is the
 * in-tab half.
 *
 * A Reminder toast stays until it is dismissed. It exists to interrupt, and
 * one that faded on its own while the user looked at another window would
 * have rung for nobody.
 */

/** One toast as the corner shows it. */
export interface Toast {
  /** Stable for one firing, so a replayed event does not stack a duplicate. */
  id: string;
  title: string;
  body: string;
  missed: boolean;
}

/**
 * How old a fired Reminder may be and still be shown. A tab opened, or a socket
 * replayed, long after the firing would otherwise ring for something the user
 * has already lived through.
 */
export const TOAST_FRESH_MS = 15 * 60 * 1000;

/**
 * The toast for a `reminder.fired` event, or `undefined` when it is too old to
 * be worth interrupting for. A late firing says when it was due: "Missed at
 * 14:30".
 */
export function reminderToast(reminder: ReminderFired, now: number): Toast | undefined {
  if (now - reminder.firedAt > TOAST_FRESH_MS) return undefined;
  return {
    id: `${reminder.path}:${reminder.line}:${reminder.time}:${reminder.firedAt}`,
    title: reminder.missed ? `Missed at ${reminder.time}` : `Reminder · ${reminder.time}`,
    body: reminder.text,
    missed: reminder.missed,
  };
}

/** Adds a toast unless one with the same id is already showing. */
export function addToast(toasts: Toast[], toast: Toast): Toast[] {
  return toasts.some((existing) => existing.id === toast.id) ? toasts : [...toasts, toast];
}

/** The corner stack. Renders nothing when there is nothing to say. */
export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" aria-live="polite" aria-label="Notifications" role="region">
      {toasts.map((toast) => (
        <div className={`toast${toast.missed ? " toast-missed" : ""}`} key={toast.id} role="status">
          <BellRing className="toast-icon" aria-hidden="true" />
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
      ))}
    </div>
  );
}
