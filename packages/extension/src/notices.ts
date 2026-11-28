import { NOTICE_FRESH_MS, type Notice } from "@ascend/shared";

/**
 * Showing notices as browser notifications (issue #21).
 *
 * The Service sends a notice to one browser and waits for that browser's
 * acknowledgement. If the acknowledgement is lost, because the socket closed
 * between the notification appearing and the answer arriving, the Service
 * offers the same notice again, possibly to this same browser once it has
 * reconnected. The extension therefore remembers which notices it has shown
 * and acknowledges a repeat without showing it twice. The memory is kept in
 * extension storage rather than a variable, because an MV3 service worker is
 * suspended and restarted between messages and would forget.
 *
 * Chrome is reached only through `NoticeDeps`, so this runs under `bun test`.
 */

/** What showing a notice needs from the browser. */
export interface NoticeDeps {
  /** Shows the notification. Its id is the notice's, so a repeat replaces rather than stacks. */
  show(notice: Notice): Promise<void>;
  /** Reads the shown-notice record: notice id to when it was shown, in epoch ms. */
  load(): Promise<Record<string, number>>;
  save(record: Record<string, number>): Promise<void>;
  now(): number;
}

/**
 * How long a shown notice is remembered. The Service stops offering a notice
 * once it is no longer fresh, so twice that is comfortably long enough.
 */
export const SHOWN_MEMORY_MS = 2 * NOTICE_FRESH_MS;

/**
 * Shows `notice` unless it was shown already, and records it. Resolves once
 * the notice is on screen or known to have been, which is when the caller
 * acknowledges it. A failure to read or write the record does not stop the
 * notification: ringing twice is better than not ringing.
 */
export async function showNotice(deps: NoticeDeps, notice: Notice): Promise<"shown" | "repeat"> {
  const now = deps.now();
  let record: Record<string, number> = {};
  try {
    record = await deps.load();
  } catch {
    record = {};
  }
  if (record[notice.id] !== undefined) return "repeat";
  await deps.show(notice);
  const kept: Record<string, number> = {};
  for (const [id, at] of Object.entries(record)) {
    if (now - at <= SHOWN_MEMORY_MS) kept[id] = at;
  }
  kept[notice.id] = now;
  try {
    await deps.save(kept);
  } catch {
    // The notification is up; the record only guards against a repeat.
  }
  return "shown";
}
