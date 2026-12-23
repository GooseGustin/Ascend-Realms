import { CAPTURE_COMMAND, OUTBOX_LIMIT, type Capture } from "@ascend/shared";

/**
 * Sending captures to the Service, and holding them while it is away
 * (issue #112).
 *
 * With the Service reachable a capture goes straight over the socket. With it
 * away, the capture waits in `chrome.storage.local`, at most `OUTBOX_LIMIT` of
 * them, and is sent when the connection opens again. The outbox is a
 * short-lived buffer and not app state: the vault is the only place a capture
 * lives for good, so nothing here grows past the limit or outlasts a send.
 *
 * Captures leave in the order they were made. A new one therefore waits behind
 * any that are queued, rather than overtaking them on a reconnect.
 */

/** One queued capture. The `id` is also the command id, which makes a resend safe. */
export interface QueuedCapture {
  id: string;
  capture: Capture;
  queuedAt: number;
}

/** Everything the outbox needs from the browser and the connection. */
export interface OutboxDeps {
  load(): Promise<QueuedCapture[]>;
  save(queue: QueuedCapture[]): Promise<void>;
  /** Sends one command; rejects with the Service's error code or a connection reason. */
  request(type: string, payload: Record<string, unknown>, id: string): Promise<unknown>;
  /** Shows a short browser notification. */
  notify(message: string): void;
  newId(): string;
  now(): number;
}

/** What became of a capture. */
export type CaptureOutcome = "saved" | "queued" | "full" | "refused";

/** The handle `background.ts` holds. */
export interface Outbox {
  /** Saves a capture now, or queues it, or refuses it, and notifies about which. */
  capture(capture: Capture, options?: { silent?: boolean }): Promise<CaptureOutcome>;
  /** The captures waiting to be sent, oldest first. */
  pending(): Promise<QueuedCapture[]>;
  /** Sends what is queued. Called when the connection opens. Returns how many were saved. */
  flush(): Promise<number>;
}

/** The notification texts, fixed by the issue. */
export const MESSAGES = {
  saved: "Saved to Inbox",
  queued: "Ascend is not running, queued",
  full: `Ascend is not running and ${OUTBOX_LIMIT} captures are already queued, so this one was not saved`,
} as const;

/**
 * Failures that mean "the Service is not there right now" and so are worth
 * waiting out. Any other error is the Service refusing the capture, and
 * sending it again would be refused again.
 */
const TRANSIENT = new Set(["not_connected", "closed", "timeout"]);

/** Narrows what storage returned to a well-formed queue, dropping anything else. */
export function parseQueue(value: unknown): QueuedCapture[] {
  if (!Array.isArray(value)) return [];
  const queue: QueuedCapture[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { id, capture, queuedAt } = item as Record<string, unknown>;
    if (typeof id !== "string" || typeof capture !== "object" || capture === null) continue;
    const kind = (capture as { kind?: unknown }).kind;
    if (kind !== "text" && kind !== "link" && kind !== "image") continue;
    queue.push({ id, capture: capture as Capture, queuedAt: typeof queuedAt === "number" ? queuedAt : 0 });
  }
  return queue.slice(0, OUTBOX_LIMIT);
}

/** Creates the outbox. It does nothing until a capture or a flush arrives. */
export function createOutbox(deps: OutboxDeps): Outbox {
  // One operation at a time, so a flush and a new capture cannot both read the
  // queue, and then each save a copy that forgets the other's change.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => undefined);
    return next;
  };

  const send = (item: QueuedCapture): Promise<unknown> =>
    deps.request(CAPTURE_COMMAND, { ...item.capture }, item.id);

  /** Sends the queue in order; stops at the first capture the Service is unreachable for. */
  const drain = async (queue: QueuedCapture[]): Promise<{ saved: string[]; refused: string[] }> => {
    const saved: string[] = [];
    const refused: string[] = [];
    while (queue[0]) {
      const head = queue[0];
      try {
        await send(head);
        saved.push(head.id);
      } catch (caught) {
        const reason = caught instanceof Error ? caught.message : "error";
        if (TRANSIENT.has(reason)) break;
        // The Service said no. Keeping it would block everything behind it.
        refused.push(head.id);
      }
      queue.shift();
      await deps.save(queue);
    }
    return { saved, refused };
  };

  return {
    flush: () =>
      serial(async () => {
        const queue = await deps.load();
        if (queue.length === 0) return 0;
        const { saved, refused } = await drain(queue);
        if (saved.length > 0) {
          deps.notify(saved.length === 1 ? MESSAGES.saved : `${MESSAGES.saved} (${saved.length} queued captures)`);
        }
        if (refused.length > 0) {
          deps.notify(`${refused.length} queued capture${refused.length === 1 ? " was" : "s were"} refused by Ascend`);
        }
        return saved.length;
      }),

    pending: () => serial(() => deps.load()),

    capture: (capture, options) =>
      serial(async () => {
        // The panel shows its own result line, so it asks for no notification.
        const say = (message: string): void => {
          if (!options?.silent) deps.notify(message);
        };
        const queue = await deps.load();
        const item: QueuedCapture = { id: deps.newId(), capture, queuedAt: deps.now() };
        // Behind anything already queued: order is kept, and if the Service
        // is back, the drain below sends the older captures first.
        if (queue.length >= OUTBOX_LIMIT) {
          // A full queue may only be stale: try to empty it before refusing.
          const { saved } = await drain(queue);
          if (saved.length > 0) say(MESSAGES.saved);
          if (queue.length >= OUTBOX_LIMIT) {
            say(MESSAGES.full);
            return "full";
          }
        }
        queue.push(item);
        await deps.save(queue);
        const { saved } = await drain(queue);
        if (queue.some((queued) => queued.id === item.id)) {
          say(MESSAGES.queued);
          return "queued";
        }
        // The new capture is gone from the queue: it was saved or refused.
        if (saved.includes(item.id)) {
          say(MESSAGES.saved);
          return "saved";
        }
        say("Ascend did not accept that capture");
        return "refused";
      }),
  };
}
