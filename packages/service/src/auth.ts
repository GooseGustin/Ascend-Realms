import { randomUUID, timingSafeEqual } from "node:crypto";

/**
 * The Service's three credentials, kept apart so each can be revoked or spent
 * without breaking the others (IMPLEMENTATION.md §3, HANDOFF.md T10):
 *
 * - `cliToken` is the long-lived credential for non-browser clients — the CLI
 *   and the native host. It lives in `service.token` beside the lock file and
 *   is presented in `x-ascend-token` on every call, so it must survive reuse.
 * - `sessionSecret` is the value of the `HttpOnly` session cookie. It never
 *   appears in a response body, so script on any page cannot read it.
 * - `handshakeTokens` are one-time tokens. Each is exchanged for the session
 *   cookie once and is then gone, so a token that leaks after use is worthless.
 */
export interface AuthState {
  cliToken: string;
  sessionSecret: string;
  handshakeTokens: Set<string>;
}

/** Builds the credentials for one Service lifetime around the CLI's token. */
export function createAuthState(cliToken: string): AuthState {
  return { cliToken, sessionSecret: randomUUID(), handshakeTokens: new Set() };
}

/** Mints a one-time handshake token and remembers it until it is spent. */
export function issueHandshakeToken(auth: AuthState): string {
  const token = randomUUID();
  auth.handshakeTokens.add(token);
  return token;
}

/**
 * Spends a handshake token. Returns true only the first time a token that this
 * Service issued is presented; every later presentation is refused.
 */
export function consumeHandshakeToken(auth: AuthState, token: string): boolean {
  return auth.handshakeTokens.delete(token);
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
