import { BLOCKING_MESSAGES, type BlockingFailure, type BlockingRules, blockingRulesFor } from "@ascend/shared";
import { type DungeonContext, dungeonState, recordBlockedAttempts } from "./dungeon.js";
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
 * The Always-Blocked List (issue #15) joins `currentBlockingRules` as a
 * second source; nothing else here needs to change for it.
 */

/** The socket commands this module answers. */
export const BLOCKING_COMMANDS = [
  BLOCKING_MESSAGES.rules,
  BLOCKING_MESSAGES.attempts,
  BLOCKING_MESSAGES.failed,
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
  // either would let a page script inflate a Session or fake a failure.
  if (caller.client !== "extension") {
    throw new OperationError("forbidden", `Only the extension reports ${what}`);
  }
}

/**
 * Runs one `blocking.*` command. `blocking.rules` is open to any client, since
 * the rules are what the launcher already shows; the two reports are the
 * extension's alone.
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
    case BLOCKING_MESSAGES.failed: {
      requireExtension(caller, "blocking failures");
      const { error } = payload;
      if (typeof error !== "string" || error.length === 0) throw invalid('"error" must be a non-empty string');
      // A browser that cannot enforce is unprotected while it believes it is
      // protected. It is pushed to the app rather than only logged, so the
      // Protection Gap work has a signal to record.
      const failure: BlockingFailure = {
        browser: caller.browser ?? "Chromium",
        error: error.slice(0, 500),
        at: (context.now ?? Date.now)(),
      };
      context.publish?.(BLOCKING_MESSAGES.failedEvent, failure);
      return { ok: true };
    }
    default:
      throw new OperationError("unknown_command", `Unknown command "${type}"`);
  }
}
