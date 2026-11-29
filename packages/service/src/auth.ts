import { randomUUID, timingSafeEqual } from "node:crypto";

/**
 * How long a minted handshake token stays spendable. The native host hands it
 * to the extension, which spends it on the socket upgrade a moment later, so
 * half a minute is generous and a token that leaks unspent soon goes stale.
 */
export const HANDSHAKE_TOKEN_TTL_MS = 30_000;

/**
 * How many unspent handshake tokens the Service holds at once. Minting needs
 * the CLI credential, but a bound keeps a misbehaving caller from growing the
 * set without limit; the oldest token is dropped first.
 */
export const MAX_HANDSHAKE_TOKENS = 32;

/**
 * The Service's three credentials, kept apart so each can be revoked or spent
 * without breaking the others (IMPLEMENTATION.md §3, HANDOFF.md T10):
 *
 * - `cliToken` is the long-lived credential for non-browser clients — the CLI
 *   and the native host. It lives in `service.token` beside the lock file and
 *   is presented in `x-ascend-token` on every call, so it must survive reuse.
 * - `sessionSecret` is the value of the `HttpOnly` session cookie. It never
 *   appears in a response body, so script on any page cannot read it.
 * - `handshakeTokens` are one-time tokens, each mapped to the time it expires.
 *   Each is exchanged once and is then gone, so a token that leaks after use
 *   is worthless, and one never spent lapses after `HANDSHAKE_TOKEN_TTL_MS`.
 */
export interface AuthState {
  cliToken: string;
  sessionSecret: string;
  handshakeTokens: Map<string, number>;
}

/** Builds the credentials for one Service lifetime around the CLI's token. */
export function createAuthState(cliToken: string): AuthState {
  return { cliToken, sessionSecret: randomUUID(), handshakeTokens: new Map() };
}

/**
 * Mints a one-time handshake token and remembers it until it is spent or
 * expires. Expired tokens are swept here, and the oldest is dropped when the
 * set is full, so the set stays bounded without a timer.
 */
export function issueHandshakeToken(auth: AuthState, now: number = Date.now()): string {
  for (const [token, expiresAt] of auth.handshakeTokens) {
    if (expiresAt < now) auth.handshakeTokens.delete(token);
  }
  // A Map iterates in insertion order, so the first key is the oldest token.
  while (auth.handshakeTokens.size >= MAX_HANDSHAKE_TOKENS) {
    const oldest = auth.handshakeTokens.keys().next().value;
    if (oldest === undefined) break;
    auth.handshakeTokens.delete(oldest);
  }
  const token = randomUUID();
  auth.handshakeTokens.set(token, now + HANDSHAKE_TOKEN_TTL_MS);
  return token;
}

/**
 * Spends a handshake token. Returns true only the first time a token that this
 * Service issued is presented within its lifetime; every later presentation,
 * and any presentation after it expired, is refused.
 */
export function consumeHandshakeToken(auth: AuthState, token: string, now: number = Date.now()): boolean {
  const expiresAt = auth.handshakeTokens.get(token);
  if (expiresAt === undefined) return false;
  auth.handshakeTokens.delete(token);
  return now <= expiresAt;
}

/**
 * Compares a presented secret in constant time. A plain `===` leaks, through
 * its timing, how many leading characters matched — and any page the user
 * visits can probe the Service and measure that.
 */
export function secretMatches(presented: string | null | undefined, secret: string): boolean {
  if (typeof presented !== "string" || presented.length === 0) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
