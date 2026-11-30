import { BLOCKING_MESSAGES, type BlockingRules, parseBlockingRules } from "@ascend/shared";
import { compileRules, type DnrRule, newlyShut, nextChange, sameRules } from "./rules.js";

/**
 * Keeps the browser enforcing what the Service last said (issue #12).
 *
 * An MV3 service worker is suspended whenever it is quiet and loses every
 * variable when it is, so nothing here lives in memory between calls: the
 * last rules and the blocked attempts not yet reported are kept in extension
 * storage, and Chrome's dynamic rules persist on their own. Every wake — an
 * alarm, a browser start, a reconnect, a new message — calls `reconcile`,
 * which recompiles from storage and puts right whatever the browser holds.
 *
 * That is what "fail closed" rests on. If the Service goes away mid-run, the
 * stored rules stay in force until the run's end time, which the compiler
 * enforces; an alarm at that time wakes the worker to clear them.
 *
 * Chrome is reached only through `EnforcerDeps`, so this runs under
 * `bun test` with fakes; `background.ts` supplies the real thing.
 */

/** What the enforcer keeps in extension storage. */
export interface EnforcerStore {
  rules: BlockingRules | undefined;
  /** Blocked page loads not yet acknowledged by the Service, by run id. */
  pending: Record<string, number>;
}

/** Everything the enforcer needs from the browser and the connection. */
export interface EnforcerDeps {
  load(): Promise<EnforcerStore>;
  save(store: EnforcerStore): Promise<void>;
  /** The dynamic rules the browser holds now. */
  getRules(): Promise<DnrRule[]>;
  /** Replaces them in one update: Chrome applies it whole or not at all. */
  updateRules(removeIds: number[], add: DnrRule[]): Promise<void>;
  /**
   * Wakes the worker at `at` to let the run's rules go, or a Soft Block pass
   * close, whichever is due first; `undefined` cancels that wake.
   */
  scheduleExpiry(at: number | undefined): void;
  /**
   * The rules just changed. Every tab for which `shut(url)` is true was open
   * and is now blocked or challenged, and is reloaded so the new rules meet
   * it: DNR acts only on new page loads. That covers a run starting with the
   * tab already open (issue #49), a site newly blocked mid-run, and a Soft
   * Block pass closing while its challenge stays (issue #13).
   */
  reloadShut?: (shut: (url: string | undefined) => boolean) => void;
  /** Sends a command to the Service; rejects when there is no connection. */
  request(type: string, payload: Record<string, unknown>): Promise<unknown>;
  now(): number;
  /** Told about failures the user should be able to find in the worker's console. */
  onError?: (message: string) => void;
  /**
   * Told whether the browser is enforcing what it should: `reportFault` with
   * Chrome's reason when it refuses the dynamic rules, `clearFault` once the
   * rules it holds are right. `background.ts` passes these on to the
   * connection, which carries the fault in every heartbeat, so the Service
   * keeps a Protection Gap open until it clears (issue #22).
   */
  reportFault?: (detail: string) => void;
  clearFault?: () => void;
}

/** The handle `background.ts` holds. */
export interface Enforcer {
  /** Recompiles from storage and applies the result if it differs. */
  reconcile(): Promise<void>;
  /** A `blocking.rules` payload arrived; malformed ones are ignored. */
  receive(payload: unknown): Promise<void>;
  /** The socket opened: ask for the rules in force, then report what is pending. */
  connected(): Promise<void>;
  /** The blocked page loaded once; counts it against the current run. */
  blocked(): Promise<void>;
  /** Reports pending blocked attempts. Safe to call when offline. */
  flush(): Promise<void>;
}

/** An empty store, for a fresh install or unreadable storage. */
export function emptyStore(): EnforcerStore {
  return { rules: undefined, pending: {} };
}

/** The largest count one report may carry; the Service refuses more. */
const MAX_REPORT = 1_000;

/** Creates the enforcer. It does nothing until one of its methods is called. */
export function createEnforcer(deps: EnforcerDeps): Enforcer {
  // One operation at a time. Each reads storage, changes it and writes it
  // back, so two interleaved would lose a blocked attempt or apply stale rules.
  let queue: Promise<void> = Promise.resolve();
  const serial = (work: () => Promise<void>): Promise<void> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  const report = (message: string): void => deps.onError?.(message);

  const apply = async (store: EnforcerStore): Promise<void> => {
    const now = deps.now();
    const desired = compileRules(store.rules, now);
    deps.scheduleExpiry(nextChange(store.rules, now));
    const existing = await deps.getRules();
    if (sameRules(existing, desired)) {
      deps.clearFault?.();
      return;
    }
    try {
      await deps.updateRules(
        existing.map((rule) => rule.id),
        desired,
      );
      deps.clearFault?.();
      deps.reloadShut?.((url) => newlyShut(existing, desired, url));
    } catch (caught) {
      // Chrome changed nothing, so the browser is enforcing the old rules or
      // none while the user believes the run is protected. Say so, loudly:
      // the fault rides every heartbeat, which keeps a Protection Gap open,
      // and survives a reconnect that a one-off message would not.
      const message = caught instanceof Error ? caught.message : String(caught);
      report(`could not apply blocking rules: ${message}`);
      deps.reportFault?.(message);
    }
  };

  const flushPending = async (): Promise<void> => {
    const store = await deps.load();
    for (const [runId, count] of Object.entries(store.pending)) {
      const sent = Math.min(count, MAX_REPORT);
      let reply: unknown;
      try {
        reply = await deps.request(BLOCKING_MESSAGES.attempts, { runId, count: sent });
      } catch {
        // Offline, or the Service refused; the count waits for the next connection.
        return;
      }
      const latest = await deps.load();
      const left = (latest.pending[runId] ?? 0) - sent;
      const counted = typeof reply === "object" && reply !== null && (reply as { counted?: unknown }).counted;
      const pending = { ...latest.pending };
      // A count the Service did not take belongs to a run that has ended;
      // there is nowhere left to put it.
      if (left > 0 && counted) pending[runId] = left;
      else delete pending[runId];
      await deps.save({ ...latest, pending });
    }
  };

  const receive = (payload: unknown): Promise<void> =>
    serial(async () => {
      const rules = parseBlockingRules(payload);
      if (!rules) {
        report("ignored a malformed blocking.rules message");
        return;
      }
      const store = await deps.load();
      const next = { ...store, rules };
      await deps.save(next);
      await apply(next);
    });

  return {
    reconcile: () => serial(async () => apply(await deps.load())),

    receive,

    connected: async () => {
      try {
        await receive(await deps.request(BLOCKING_MESSAGES.rules, {}));
      } catch (caught) {
        report(`could not fetch blocking rules: ${caught instanceof Error ? caught.message : String(caught)}`);
      }
      await serial(flushPending);
    },

    blocked: async () => {
      await serial(async () => {
        const store = await deps.load();
        const dungeon = store.rules?.dungeon;
        // Outside a run there is no Session to count into.
        if (!dungeon || deps.now() >= dungeon.endsAt) return;
        const pending = { ...store.pending, [dungeon.runId]: (store.pending[dungeon.runId] ?? 0) + 1 };
        await deps.save({ ...store, pending });
      });
      await serial(flushPending);
    },

    flush: () => serial(flushPending),
  };
}
