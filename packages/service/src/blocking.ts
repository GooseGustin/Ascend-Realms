import { BLOCKING_MESSAGES, type BlockingRules, blockingRulesFor } from "@ascend/shared";
import { type DungeonContext, dungeonState, passSoftBlock, recordBlockedAttempts } from "./dungeon.js";
import { OperationError } from "./operations.js";

/**
 * The Service's side of blocking (issue #12): what every extension is told to
 * enforce, and what it reports back.
 *
 * The Service never blocks anything itself. It holds the rules the Dungeon
 * fixed at start and hands them to whichever browser asks; the extension
 * compiles them into Chrome's own blocking rules. A browser asks on every
 * connection, so one that was offline, suspended or restarted catches up
 * without needing the event it missed, and every connected browser hears the
 * same `blocking.rules` event when they change.
 *
 * Soft Block passes (issue #13) are held here too, on the run, and not in any
 * browser: a pass typed in Chrome opens the site in Edge as well, and it ends
 * on the Service clock (`tickDungeon`), which pushes the rules again.
 *
 * The Always-Blocked List (issue #15) joins `currentBlockingRules` as a
 * second source; nothing else here needs to change for it.
 */

/** The socket commands this module answers. */
export const BLOCKING_COMMANDS = [
  BLOCKING_MESSAGES.rules,
  BLOCKING_MESSAGES.attempts,
  BLOCKING_MESSAGES.pass,
] as const;

/** Whether a command type belongs to this module. */
export function isBlockingCommand(type: string): boolean {
  return (BLOCKING_COMMANDS as readonly string[]).includes(type);
}

/** Who sent a command: the client kind the upgrade decided, and the browser it reported. */
export interface BlockingCaller {
  client: "app" | "extension" | undefined;
  /** The browser from the caller's last heartbeat, when it has sent one. */
  browser: string | undefined;
}

/** The rules every browser should be enforcing right now. */
export function currentBlockingRules(context: DungeonContext): BlockingRules {
  return blockingRulesFor(dungeonState(context).run);
}

type Payload = Record<string, unknown>;

function invalid(message: string): OperationError {
  return new OperationError("invalid_payload", message);
}

function requireExtension(caller: BlockingCaller, what: string): void {
  // Only the extension sees page loads and applies rules. The app reporting
  // either would let a page script inflate a Session.
  if (caller.client !== "extension") {
    throw new OperationError("forbidden", `Only the extension reports ${what}`);
  }
}

/**
 * Runs one `blocking.*` command. `blocking.rules` is open to any client, since
 * the rules are what the launcher already shows; reporting blocked attempts
 * and passing a Soft Block are the extension's alone.
 */
export function runBlockingCommand(
  context: DungeonContext,
  type: string,
  payload: Payload,
  caller: BlockingCaller,
): unknown {
  switch (type) {
    case BLOCKING_MESSAGES.rules:
      return currentBlockingRules(context);
    case BLOCKING_MESSAGES.attempts: {
      requireExtension(caller, "blocked attempts");
      const { runId, count } = payload;
      if (typeof runId !== "string" || runId.length === 0) throw invalid('"runId" must be a non-empty string');
      if (typeof count !== "number") throw invalid('"count" must be a number');
      return { counted: recordBlockedAttempts(context, { runId, count }) };
    }
    // A browser refusing its rules is not a command here: the extension
    // carries it as the `dnr:dynamic` fault in every heartbeat, and the
    // Protection Gap monitor records it (issue #22).
    case BLOCKING_MESSAGES.pass: {
      // The challenge page lives in the extension. The app has the phrase
      // field for ending early; letting it pass Soft Blocks too would open a
      // second way past the challenge that no browser shows.
      requireExtension(caller, "Soft Block passes");
      const { host, phrase } = payload;
      if (typeof host !== "string" || host.length === 0) throw invalid('"host" must be a non-empty string');
      if (phrase !== undefined && typeof phrase !== "string") throw invalid('"phrase" must be a string');
      return passSoftBlock(context, { host, phrase });
    }
    default:
      throw new OperationError("unknown_command", `Unknown command "${type}"`);
  }
}
