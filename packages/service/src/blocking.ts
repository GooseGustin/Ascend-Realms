import {
  ALWAYS_BLOCKED_MESSAGES,
  type AlwaysBlockedList,
  BLOCKING_MESSAGES,
  type BlockingRules,
  blockingRulesFor,
} from "@ascend/shared";
import {
  addAlwaysBlocked,
  alwaysBlockedList,
  applyDueRemovals,
  cancelPendingRemoval,
  enforcedCategories,
  enforcedSites,
  removeAlwaysBlocked,
  syncAlwaysBlocked,
} from "./always-blocked.js";
import { type DungeonContext, dungeonState, passSoftBlock, recordBlockedAttempts } from "./dungeon.js";
import { OperationError } from "./operations.js";
import { finishRecovery, setPassphrase, startRecovery } from "./passphrase.js";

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
 * The Always-Blocked List (issue #15) is the second source in
 * `currentBlockingRules`. Its sites are blocked with no end time, so they are
 * pushed whether or not a Dungeon runs, and every change to the list, from
 * Focus settings or from a rescan of `Core/Blocklist.md`, pushes the rules
 * again.
 *
 * Loosening that list (issue #16) is slow on purpose: a removal needs the
 * Lock Passphrase and becomes a Pending Removal, which `tickAlwaysBlocked`
 * applies on the Service clock 24 hours later. Only then do the rules change.
 *
 * Categories (issue #17) ride the same rules as `alwaysBlocked.categories`.
 * The Service never sees their hostnames: each name switches on a static
 * ruleset bundled in the extension.
 */

/** The socket commands this module answers. */
export const BLOCKING_COMMANDS = [
  BLOCKING_MESSAGES.rules,
  BLOCKING_MESSAGES.attempts,
  BLOCKING_MESSAGES.pass,
  ALWAYS_BLOCKED_MESSAGES.list,
  ALWAYS_BLOCKED_MESSAGES.add,
  ALWAYS_BLOCKED_MESSAGES.remove,
  ALWAYS_BLOCKED_MESSAGES.cancel,
  ALWAYS_BLOCKED_MESSAGES.setPassphrase,
  ALWAYS_BLOCKED_MESSAGES.recoverPassphrase,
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
  return blockingRulesFor(
    dungeonState(context).run,
    enforcedSites(context.database),
    enforcedCategories(context.database),
  );
}

function announceRules(context: DungeonContext): void {
  context.publish?.(BLOCKING_MESSAGES.rules, currentBlockingRules(context));
}

/**
 * Brings the Always-Blocked List up to date with `Core/Blocklist.md`, as the
 * index now has it, and pushes the rules to every browser when that blocked
 * anything new. The Service calls it after every rescan and every write, so
 * a site typed into the file in Obsidian is blocked as soon as it is seen,
 * and a line deleted there shows up as a Pending Removal.
 * Returns the sites newly enforced.
 */
export function refreshAlwaysBlocked(context: DungeonContext): string[] {
  const added = syncAlwaysBlocked(context);
  if (added.length > 0) announceRules(context);
  return added;
}

/**
 * Adds a site or category to the Always-Blocked List and, if it was not
 * blocked already, tells every browser.
 */
async function addEntry(context: DungeonContext, payload: Payload): Promise<AlwaysBlockedList> {
  const added = await addAlwaysBlocked(context, payload);
  if (added.length > 0) announceRules(context);
  return alwaysBlockedList(context);
}

/** What one beat of the Service clock changed on the Always-Blocked List. */
export interface AlwaysBlockedTick {
  /** Sites and categories whose Pending Removal came due and are no longer blocked. */
  removed: string[];
  /** Whether a recovery's 7 days passed and the Lock Passphrase was cleared. */
  recovered: boolean;
}

/**
 * One beat of the Service clock: applies every Pending Removal whose 24
 * hours have passed, telling every browser, and clears a forgotten Lock
 * Passphrase whose 7-day recovery is over. The Service runs it every second,
 * so a removal lands on time whether or not any tab is open.
 */
export async function tickAlwaysBlocked(context: DungeonContext): Promise<AlwaysBlockedTick> {
  const removed = applyDueRemovals(context);
  if (removed.length > 0) announceRules(context);
  return { removed, recovered: await finishRecovery(context) };
}

type Payload = Record<string, unknown>;

function invalid(message: string): OperationError {
  return new OperationError("invalid_payload", message);
}

function requireApp(caller: BlockingCaller, what: string): void {
  // The Lock Passphrase is typed in Focus settings and nowhere else. The
  // extension never needs to loosen the list, so it is never allowed to.
  if (caller.client === "extension") {
    throw new OperationError("forbidden", `Only the app ${what}`);
  }
}

function requireExtension(caller: BlockingCaller, what: string): void {
  // Only the extension sees page loads and applies rules. The app reporting
  // either would let a page script inflate a Session.
  if (caller.client !== "extension") {
    throw new OperationError("forbidden", `Only the extension reports ${what}`);
  }
}

/**
 * Runs one `blocking.*`, `blocklist.*` or `passphrase.*` command.
 * `blocking.rules` is open to any client, since the rules are what the
 * launcher already shows; reporting blocked attempts and passing a Soft
 * Block are the extension's alone. Adding to the Always-Blocked List is open
 * to any client too: it only ever tightens, which is safe to apply at once
 * whoever asks, and so is cancelling a Pending Removal. Loosening the list
 * and the Lock Passphrase are the app's alone.
 */
export async function runBlockingCommand(
  context: DungeonContext,
  type: string,
  payload: Payload,
  caller: BlockingCaller,
): Promise<unknown> {
  switch (type) {
    case BLOCKING_MESSAGES.rules:
      return currentBlockingRules(context);
    case ALWAYS_BLOCKED_MESSAGES.list:
      return alwaysBlockedList(context);
    case ALWAYS_BLOCKED_MESSAGES.add:
      return addEntry(context, payload);
    case ALWAYS_BLOCKED_MESSAGES.remove:
      requireApp(caller, "removes from the Always-Blocked List");
      await removeAlwaysBlocked(context, payload);
      return alwaysBlockedList(context);
    case ALWAYS_BLOCKED_MESSAGES.cancel:
      await cancelPendingRemoval(context, payload);
      return alwaysBlockedList(context);
    case ALWAYS_BLOCKED_MESSAGES.setPassphrase:
      requireApp(caller, "sets the Lock Passphrase");
      await setPassphrase(context, payload.passphrase, payload.holder);
      return alwaysBlockedList(context);
    case ALWAYS_BLOCKED_MESSAGES.recoverPassphrase:
      requireApp(caller, "recovers the Lock Passphrase");
      await startRecovery(context);
      return alwaysBlockedList(context);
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
