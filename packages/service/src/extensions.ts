import { EXTENSION_ORIGIN, type ExtensionConnection } from "@ascend/shared";
import { consumeHandshakeToken, type AuthState } from "./auth.js";
import { isAllowedHost, isAuthorized } from "./api.js";

/**
 * Which browsers have a connected extension (issue #10, ADR-0019).
 *
 * The Service learns about an extension in two steps. The WebSocket upgrade
 * decides whether the socket belongs to the app or to the extension; then the
 * extension's `extension.heartbeat` commands, every 20 seconds, say which
 * browser it runs in and keep it counted as connected. A socket that goes quiet
 * for longer than `staleAfterMs` stops counting even before its close arrives,
 * because a suspended service worker can leave a half-open socket behind.
 */

/** Who is on the other end of a socket, decided once at the upgrade. */
export type SocketClient = "app" | "extension";

/** Per-socket data the server keeps; the protocol sees only this. */
export interface SocketConnection {
  /** Unique for the Service's lifetime, so the registry can key by it. */
  id: string;
  client: SocketClient;
}

interface Entry {
  browser: string;
  version: string;
  connectedAt: number;
  lastHeartbeatAt: number;
  /**
   * The last moment this browser reported a focused window, or its connection
   * time if it has not reported one. It decides which browser a notice goes to.
   */
  lastActiveAt: number;
}

/** The connected extensions, keyed by socket id. */
export interface ExtensionRegistry {
  connections: Map<string, Entry>;
  /** A connection with no heartbeat for this long no longer counts. */
  staleAfterMs: number;
}

/**
 * Creates an empty registry. Three missed 20-second heartbeats is the default
 * limit, so one late beat on a busy machine does not flicker the indicator.
 */
export function createExtensionRegistry(staleAfterMs = 60_000): ExtensionRegistry {
  return { connections: new Map(), staleAfterMs };
}

/** The browser names a heartbeat may report; anything else is shown as Chromium. */
const KNOWN_BROWSERS = new Set(["Chrome", "Edge", "Brave", "Opera", "Chromium"]);

/**
 * Records a heartbeat from the extension on `connectionId` and returns whether
 * that socket had not been counted before, so the caller can tell the app.
 * The browser name is reported by the extension and only displayed, never
 * trusted for a decision, so an unknown one is folded into "Chromium" rather
 * than refused.
 *
 * `focused` says whether one of the browser's windows had the OS focus when it
 * sent the beat. The extension also sends an extra beat the moment a window
 * gains focus, so switching browsers moves notices at once rather than at the
 * next 20-second beat.
 */
export function recordHeartbeat(
  registry: ExtensionRegistry,
  connectionId: string,
  report: { browser: string; version: string; focused?: boolean | undefined },
  now: number,
): boolean {
  const browser = KNOWN_BROWSERS.has(report.browser) ? report.browser : "Chromium";
  const version = report.version.slice(0, 32);
  const existing = registry.connections.get(connectionId);
  const fresh = existing === undefined || now - existing.lastHeartbeatAt > registry.staleAfterMs;
  const connectedAt = existing && !fresh ? existing.connectedAt : now;
  const lastActiveAt = existing && !fresh ? existing.lastActiveAt : connectedAt;
  registry.connections.set(connectionId, {
    browser,
    version,
    connectedAt,
    lastHeartbeatAt: now,
    lastActiveAt: report.focused === true ? now : lastActiveAt,
  });
  return fresh;
}

/**
 * The extension sockets a notice may go to, best first: the browser the user
 * was in most recently, then the rest by the same measure (Stage 2 spec,
 * story 64). Only connections with a recent heartbeat count. A tie goes to
 * the one heard from last, which is the likelier to be awake.
 */
export function noticeRecipients(registry: ExtensionRegistry, now: number): string[] {
  return [...registry.connections.entries()]
    .filter(([, entry]) => now - entry.lastHeartbeatAt <= registry.staleAfterMs)
    .sort(([, a], [, b]) => b.lastActiveAt - a.lastActiveAt || b.lastHeartbeatAt - a.lastHeartbeatAt)
    .map(([id]) => id);
}

/** Drops a closed socket. Returns whether it was counted as connected. */
export function forgetConnection(registry: ExtensionRegistry, connectionId: string, now: number): boolean {
  const entry = registry.connections.get(connectionId);
  registry.connections.delete(connectionId);
  return entry !== undefined && now - entry.lastHeartbeatAt <= registry.staleAfterMs;
}

/**
 * The extensions connected right now: one entry per socket with a recent
 * heartbeat, Chrome before Edge before the rest, oldest connection first.
 */
export function connectedExtensions(registry: ExtensionRegistry, now: number): ExtensionConnection[] {
  return [...registry.connections.values()]
    .filter((entry) => now - entry.lastHeartbeatAt <= registry.staleAfterMs)
    .sort((a, b) => a.browser.localeCompare(b.browser) || a.connectedAt - b.connectedAt)
    .map((entry) => ({
      browser: entry.browser,
      version: entry.version,
      connectedAt: new Date(entry.connectedAt).toISOString(),
      lastHeartbeatAt: new Date(entry.lastHeartbeatAt).toISOString(),
    }));
}

/**
 * Decides who may open the WebSocket, and as what. Returns `undefined` to
 * refuse the upgrade.
 *
 * The extension's origin is the one fixed `chrome-extension://` ID; any other
 * extension origin fails the allowlist like any hostile page. On top of the
 * origin, the extension must present the one-time token the native host minted
 * for it (`?token=`, since a browser WebSocket cannot set headers). The token
 * is what proves the client reached the Service through OS-mediated native
 * messaging rather than by guessing the port, and it is spent here, so each
 * connection needs a fresh discovery. Every other client goes through the same
 * check as the HTTP routes: an allowed or absent `Origin` and a credential. A
 * `Host` that does not name this Service is refused before either.
 */
export function authorizeUpgrade(
  request: Request,
  url: URL,
  auth: AuthState,
  port: number,
): SocketClient | undefined {
  if (!isAllowedHost(request, url, port)) return undefined;
  if (request.headers.get("origin") === EXTENSION_ORIGIN) {
    const token = url.searchParams.get("token");
    return token !== null && consumeHandshakeToken(auth, token) ? "extension" : undefined;
  }
  return isAuthorized(request, url, auth, port) ? "app" : undefined;
}
