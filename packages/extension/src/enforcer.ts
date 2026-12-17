import { BLOCKING_MESSAGES, type BlockingRules, parseBlockingRules } from "@ascend/shared";
import { bundledRulesets, rulesetChanges, wantedRulesets } from "./categories.js";
import { closedPasses, compileRules, type DnrRule, nextChange, sameRules } from "./rules.js";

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
 * The categories of the Always-Blocked List (issue #17) are static rulesets
 * Chrome holds already, so for them the enforcer only decides which are
 * switched on: the ones the stored `alwaysBlocked.categories` names. Like
 * the list's sites they have no end time, so a browser with no Service keeps
 * them on, and only the Service dropping a category, which it does 24 hours
 * after a passphrase-authorised removal, switches one off.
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
   * A Soft Block pass on these hosts just closed. Tabs already on them are
   * reloaded, so the challenge meets them (issue #13).
   */
  passesClosed?: (hosts: string[]) => void;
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
  /** The ids of the static rulesets switched on now. */
  getEnabledRulesets(): Promise<string[]>;
  /** Switches static rulesets on and off in one update: Chrome applies it whole or not at all. */
  updateEnabledRulesets(enable: string[], disable: string[]): Promise<void>;
  /**
   * Told whether each category ruleset is in force: `reportRulesetFault`
   * with Chrome's reason when it refuses to switch one on (the static rule
   * limit, ADR-0033), `clearRulesetFault` once it is on as it should be.
   * `background.ts` carries these as the `ruleset:<id>` fault, which the
   * Service records as a Protection Gap.
   */
  reportRulesetFault?: (id: string, detail: string) => void;
  clearRulesetFault?: (id: string) => void;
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

  // The category rulesets. A failure is reported per ruleset to switch on:
  // Chrome refusing one is the browser not blocking a whole category. A
  // failed switch-off is only logged, since it leaves the browser stricter
  // than the Service asked, never looser; the next wake tries again.
  const applyRulesets = async (store: EnforcerStore): Promise<void> => {
    const wanted = wantedRulesets(store.rules?.alwaysBlocked.categories ?? []);
    let enabled: string[];
    try {
      enabled = await deps.getEnabledRulesets();
    } catch (caught) {
      report(`could not read the enabled rulesets: ${caught instanceof Error ? caught.message : String(caught)}`);
      return;
    }
    const { enable, disable } = rulesetChanges(wanted, enabled);
    if (enable.length === 0 && disable.length === 0) {
      for (const id of bundledRulesets()) deps.clearRulesetFault?.(id);
      return;
    }
    try {
      await deps.updateEnabledRulesets(enable, disable);
      for (const id of bundledRulesets()) deps.clearRulesetFault?.(id);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      report(`could not switch category rulesets: ${message}`);
      for (const id of enable) deps.reportRulesetFault?.(id, message);
    }
  };

  const apply = async (store: EnforcerStore): Promise<void> => {
    await applyRulesets(store);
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
      const closed = closedPasses(existing, desired);
      if (closed.length > 0) deps.passesClosed?.(closed);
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
