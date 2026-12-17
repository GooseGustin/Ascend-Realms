import { BLOCKING_MESSAGES, type BlockingRules, normaliseHost } from "@ascend/shared";

/**
 * The worker's side of a Soft Block's challenge page (issue #13): what the
 * page shows, and taking a typed phrase to the Service.
 *
 * The extension never decides a pass itself. It does not hold the phrase —
 * the Service keeps that to itself — and a pass granted in one browser has to
 * open the site in every browser and end on the Service clock. So a pass
 * needs the Service: with no connection the challenge stays shut, which is
 * the closed side, and the page says why.
 *
 * Chrome is not touched here. `background.ts` hands in storage and the
 * connection, and this runs under `bun test` with fakes.
 */

/** What the challenge page shows for a Soft Block it was sent to. */
export interface Challenge {
  kind: "challenge";
  host: string;
  /** The Dungeon, named as the panel names it: its Realm and its Preset. */
  realm: string;
  preset: string | undefined;
  /** Whether the page asks for the phrase. A Preset may set none. */
  needsPhrase: boolean;
  /** When the run ends, so the page can say how long the site stays shut. */
  endsAt: number;
}

/**
 * The host is not challenged right now: the run ended, it was passed already,
 * or it was never a Soft Block. The page offers a link instead of a form.
 */
export interface NotChallenged {
  kind: "open";
  host: string;
}

/** What happened to a typed phrase. */
export type PassOutcome =
  | { ok: true; until: number }
  | {
      ok: false;
      /**
       * `wrong_phrase`: not the Preset's phrase. `offline`: no Service to ask.
       * `refused`: the Service said no for another reason, given in `code`.
       */
      reason: "wrong_phrase" | "offline" | "refused";
      code?: string;
    };

/** What a pass needs from the worker. */
export interface PassDeps {
  /** Sends a command to the Service; rejects with the error code, or `not_connected`. */
  request(type: string, payload: Record<string, unknown>): Promise<unknown>;
  /** Stores and applies rules, as a `blocking.rules` event would. */
  apply(rules: unknown): Promise<void>;
}

/**
 * What the challenge page for `host` should show, from the stored rules.
 * Pure, so the page and the compiler cannot disagree about which hosts are
 * challenged: Hard and always-blocked hosts never are, whatever the query
 * string says.
 */
export function challengeFor(
  blocking: BlockingRules | undefined,
  rawHost: string,
  now: number,
): Challenge | NotChallenged {
  const host = normaliseHost(rawHost) ?? rawHost;
  const dungeon = blocking?.dungeon;
  if (!dungeon || now >= dungeon.endsAt) return { kind: "open", host };
  const listed = (hosts: readonly string[]) => hosts.some((item) => normaliseHost(item) === host);
  if (
    !listed(dungeon.rules.soft) ||
    listed(dungeon.rules.hard) ||
    listed(dungeon.rules.alwaysBlocked) ||
    listed(blocking?.alwaysBlocked.sites ?? [])
  ) {
    return { kind: "open", host };
  }
  if (dungeon.passes.some((pass) => pass.host === host && pass.until > now)) return { kind: "open", host };
  return {
    kind: "challenge",
    host,
    realm: dungeon.realm,
    preset: dungeon.preset,
    needsPhrase: dungeon.needsPhrase,
    endsAt: dungeon.endsAt,
  };
}

/**
 * Whether a tab at `url` is on one of `hosts` or a subdomain of one, matching
 * the way a DNR `requestDomains` rule does, so the tabs reloaded when a pass
 * closes are exactly the ones the challenge will now meet.
 */
export function onHosts(url: string | undefined, hosts: readonly string[]): boolean {
  if (url === undefined) return false;
  let hostname: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    hostname = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Takes a typed phrase to the Service. On a grant, the rules that came back
 * with it are applied before this resolves, so the page can open the site at
 * once without meeting its own redirect again.
 */
export async function requestPass(
  deps: PassDeps,
  host: string,
  phrase: string | undefined,
): Promise<PassOutcome> {
  let reply: unknown;
  try {
    reply = await deps.request(BLOCKING_MESSAGES.pass, { host, ...(phrase === undefined ? {} : { phrase }) });
  } catch (caught) {
    const code = caught instanceof Error ? caught.message : String(caught);
    if (code === "wrong_phrase") return { ok: false, reason: "wrong_phrase" };
    if (code === "not_connected" || code === "timeout") return { ok: false, reason: "offline" };
    return { ok: false, reason: "refused", code };
  }
  if (!isRecord(reply) || !isRecord(reply.pass) || typeof reply.pass.until !== "number") {
    return { ok: false, reason: "refused", code: "malformed_reply" };
  }
  await deps.apply(reply.rules);
  return { ok: true, until: reply.pass.until };
}
