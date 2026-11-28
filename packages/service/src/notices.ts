import type { Database } from "bun:sqlite";
import {
  isNotice,
  NOTICE_ACK_TIMEOUT_MS,
  NOTICE_FRESH_MS,
  NOTICE_SHOW,
  type Notice,
  type ProtocolEnvelope,
} from "@ascend/shared";
import { type ExtensionRegistry, noticeRecipients } from "./extensions.js";

/**
 * Single-recipient delivery of notices (issue #21, Stage 2 spec story 64).
 *
 * A notice has two surfaces. Every app tab gets it as a toast, through the
 * ordinary event broadcast. The browser notification is different: with
 * Chrome and Edge both connected, a broadcast would ring twice, so the
 * notification goes to one extension only — the browser the user was in most
 * recently — and waits for that extension to say it showed it. A browser that
 * does not answer within the timeout, or whose socket closes first, is passed
 * over and the next one is asked. When nobody is left the notice waits for
 * the next extension to connect, for as long as it is fresh.
 *
 * Delivery is remembered in SQLite (`006_notices.sql`). A delivered notice is
 * never offered again, which is what keeps a reconnect or a Service restart
 * from ringing twice; an undelivered one survives a restart and is offered
 * again. The one case this cannot close is an extension that shows a notice
 * and loses its socket before the acknowledgement lands: the Service then
 * offers it again, and the extension's own record of what it showed (see
 * `packages/extension/src/notices.ts`) keeps that browser from ringing twice.
 *
 * When the user is looking at an app tab, its toast is already in front of
 * them, and a notification from the same browser on top would be the double
 * the issue rules out. An app tab therefore reports whether it is visible and
 * focused (`app.presence`), and while one is, the toast counts as delivery.
 */

/** The clock and timer delivery runs on; injected so tests can drive time. */
export interface NoticeClock {
  now: () => number;
  setTimer: (callback: () => void, delayMs: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/** Everything delivery needs, passed in explicitly by `server.ts`. */
export interface NoticeContext {
  database: Database;
  clock: NoticeClock;
  /** The connected extensions; delivery reads their order from here. */
  extensions: ExtensionRegistry;
  /** Sends one envelope to one socket. Returns false when that socket is gone. */
  send: (connectionId: string, envelope: ProtocolEnvelope) => boolean;
  /** Pushes a new notice to every socket, which is how the app tabs toast it. */
  broadcast: (notice: Notice) => void;
  /** Defaults to {@link NOTICE_ACK_TIMEOUT_MS}. */
  ackTimeoutMs?: number | undefined;
}

interface InFlight {
  connectionId: string;
  timer: unknown;
}

/** The running delivery state: its context and what is waiting on whom. */
export interface NoticeDispatcher {
  context: NoticeContext;
  /** App sockets, by id, and whether the user is looking at that tab. */
  presence: Map<string, boolean>;
  /** Notices offered to a browser and not yet acknowledged, by notice id. */
  inFlight: Map<string, InFlight>;
  /** The sockets each pending notice has already been offered to, by notice id. */
  passedOver: Map<string, Set<string>>;
  stopped: boolean;
}

/** Creates a dispatcher and prunes delivery records too old to matter. */
export function createNoticeDispatcher(context: NoticeContext): NoticeDispatcher {
  const dayAgo = context.clock.now() - 24 * 60 * 60 * 1000;
  context.database.run("DELETE FROM notices WHERE created_at < ?", [dayAgo]);
  return { context, presence: new Map(), inFlight: new Map(), passedOver: new Map(), stopped: false };
}

interface NoticeRow {
  notice_json: string;
  delivered_at: number | null;
}

function readNotice(dispatcher: NoticeDispatcher, id: string): { notice: Notice; delivered: boolean } | undefined {
  const row = dispatcher.context.database
    .query("SELECT notice_json, delivered_at FROM notices WHERE id = ?")
    .get(id) as NoticeRow | null;
  if (!row) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.notice_json);
  } catch {
    return undefined;
  }
  return isNotice(parsed) ? { notice: parsed, delivered: row.delivered_at !== null } : undefined;
}

function markDelivered(dispatcher: NoticeDispatcher, id: string, to: string): void {
  const { database, clock } = dispatcher.context;
  database.run("UPDATE notices SET delivered_at = ?, delivered_to = ? WHERE id = ? AND delivered_at IS NULL", [
    clock.now(),
    to,
    id,
  ]);
  settle(dispatcher, id);
}

/** Forgets the in-memory state of a notice that needs no more offering. */
function settle(dispatcher: NoticeDispatcher, id: string): void {
  const flight = dispatcher.inFlight.get(id);
  if (flight) dispatcher.context.clock.clearTimer(flight.timer);
  dispatcher.inFlight.delete(id);
  dispatcher.passedOver.delete(id);
}

function userIsLooking(dispatcher: NoticeDispatcher): boolean {
  return [...dispatcher.presence.values()].some(Boolean);
}

/**
 * Raises a notice: records it, toasts it in every app tab, and offers it to
 * one browser. A notice already raised is ignored, so a source that fires the
 * same thing twice cannot ring twice. Returns whether it was new.
 */
export function raiseNotice(dispatcher: NoticeDispatcher, notice: Notice): boolean {
  if (dispatcher.stopped) return false;
  const inserted = dispatcher.context.database.run(
    "INSERT OR IGNORE INTO notices(id, notice_json, created_at) VALUES (?, ?, ?)",
    [notice.id, JSON.stringify(notice), notice.createdAt],
  );
  if (inserted.changes === 0) return false;
  dispatcher.context.broadcast(notice);
  deliver(dispatcher, notice.id);
  return true;
}

/**
 * Offers one notice to the best browser not yet passed over, unless it is
 * delivered, already waiting on a browser, or stale. With no browser left it
 * stays pending for the next connection.
 */
function deliver(dispatcher: NoticeDispatcher, id: string): void {
  if (dispatcher.stopped || dispatcher.inFlight.has(id)) return;
  const found = readNotice(dispatcher, id);
  if (!found || found.delivered) {
    settle(dispatcher, id);
    return;
  }
  const { context } = dispatcher;
  const now = context.clock.now();
  if (now - found.notice.createdAt > NOTICE_FRESH_MS) {
    // Too late to interrupt anyone for. The row stays undelivered, which only
    // means no browser showed it; it is not offered again.
    settle(dispatcher, id);
    return;
  }
  if (userIsLooking(dispatcher)) {
    markDelivered(dispatcher, id, "app");
    return;
  }
  const passed = dispatcher.passedOver.get(id) ?? new Set<string>();
  dispatcher.passedOver.set(id, passed);
  for (const connectionId of noticeRecipients(context.extensions, now)) {
    if (passed.has(connectionId)) continue;
    passed.add(connectionId);
    const envelope: ProtocolEnvelope = { v: 1, id, kind: "event", type: NOTICE_SHOW, payload: found.notice };
    if (!context.send(connectionId, envelope)) continue;
    const timer = context.clock.setTimer(() => {
      // The browser said nothing in time: pass it over and ask the next one.
      if (dispatcher.inFlight.get(id)?.connectionId !== connectionId) return;
      dispatcher.inFlight.delete(id);
      deliver(dispatcher, id);
    }, context.ackTimeoutMs ?? NOTICE_ACK_TIMEOUT_MS);
    dispatcher.inFlight.set(id, { connectionId, timer });
    return;
  }
}

/** Offers every fresh, undelivered notice. Call it when a browser connects or a restart begins. */
export function deliverPending(dispatcher: NoticeDispatcher): void {
  const since = dispatcher.context.clock.now() - NOTICE_FRESH_MS;
  const rows = dispatcher.context.database
    .query("SELECT id FROM notices WHERE delivered_at IS NULL AND created_at >= ? ORDER BY created_at")
    .all(since) as Array<{ id: string }>;
  for (const row of rows) deliver(dispatcher, row.id);
}

/**
 * An extension's acknowledgement that it showed `id`. Any extension's answer
 * counts, including a late one from a browser already passed over: it did
 * show the notice, so offering it further would ring a second time.
 * Returns whether this was news.
 */
export function acknowledgeNotice(dispatcher: NoticeDispatcher, id: string, browser: string): boolean {
  const found = readNotice(dispatcher, id);
  if (!found) return false;
  if (found.delivered) {
    settle(dispatcher, id);
    return false;
  }
  markDelivered(dispatcher, id, browser);
  return true;
}

/**
 * An app tab saying whether the user is looking at it. While one is, notices
 * are delivered by its toast alone; becoming visible also settles anything
 * still pending, because the replayed toast is now in front of the user.
 */
export function reportPresence(dispatcher: NoticeDispatcher, connectionId: string, looking: boolean): void {
  dispatcher.presence.set(connectionId, looking);
  if (looking) deliverPending(dispatcher);
}

/**
 * A socket closed. An app tab stops counting as watched; a notice waiting on
 * that browser is offered to the next one at once rather than after the
 * timeout.
 */
export function connectionClosed(dispatcher: NoticeDispatcher, connectionId: string): void {
  dispatcher.presence.delete(connectionId);
  for (const [id, flight] of [...dispatcher.inFlight]) {
    if (flight.connectionId !== connectionId) continue;
    dispatcher.context.clock.clearTimer(flight.timer);
    dispatcher.inFlight.delete(id);
    deliver(dispatcher, id);
  }
}

/** Stops delivery for good, on Service shutdown. Pending notices stay in SQLite. */
export function stopNotices(dispatcher: NoticeDispatcher): void {
  dispatcher.stopped = true;
  for (const flight of dispatcher.inFlight.values()) dispatcher.context.clock.clearTimer(flight.timer);
  dispatcher.inFlight.clear();
  dispatcher.passedOver.clear();
}
