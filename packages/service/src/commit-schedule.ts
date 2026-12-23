import { COMMIT_FREQUENCIES, type CommitFrequency, isCommitFrequency } from "@ascend/shared";
import { OperationError } from "./operations.js";

/** The timed choices' periods, in milliseconds. */
const PERIOD_MS = { "5m": 5 * 60_000, "15m": 15 * 60_000, "60m": 60 * 60_000 } as const;

/** How long `on-save` waits after the last write before committing. */
export const DEFAULT_SAVE_DEBOUNCE_MS = 5_000;

/** What {@link createCommitSchedule} needs; every timing is injectable so tests need not wait minutes. */
export interface CommitScheduleOptions {
  /** The frequency to start with. */
  frequency: CommitFrequency;
  /** Runs one auto-save. The git layer's phase guards against overlap, so this may be called freely. */
  save: () => Promise<void>;
  /** Persists a new frequency; called before the timer is rearmed so a crash cannot lose the choice. */
  persist: (frequency: CommitFrequency) => void;
  /** Told after the frequency changed, so the app can refresh without polling. */
  onChanged?: ((frequency: CommitFrequency) => void) | undefined;
  /** Overrides the periods of the `5m`, `15m` and `60m` choices. */
  periodMs?: ((frequency: "5m" | "15m" | "60m") => number) | undefined;
  /** Overrides the `on-save` debounce. */
  debounceMs?: number | undefined;
}

/** A running schedule: one timer, rearmed whenever the frequency changes. */
export interface CommitSchedule {
  /** The frequency in force now. */
  frequency: () => CommitFrequency;
  /** Switches frequency and rearms the timer at once, with no restart. */
  setFrequency: (frequency: CommitFrequency) => void;
  /** Reports that the vault was written. Only `on-save` reacts, by restarting its debounce. */
  noteChange: () => void;
  /** Cancels every timer. */
  stop: () => void;
}

/**
 * Drives auto-commit from one setting. `on-quit` and `manual` arm nothing: the
 * Service's quit path calls `save` itself, and a manual commit is a route.
 * `on-save` is a debounce, not a throttle, so a burst of writes is one commit.
 */
export function createCommitSchedule(options: CommitScheduleOptions): CommitSchedule {
  let current = options.frequency;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const run = (): void => {
    void options.save();
  };
  const disarm = (): void => {
    if (timer !== undefined) {
      // Bun and Node accept either clear call for either kind of timer.
      clearTimeout(timer);
      clearInterval(timer);
      timer = undefined;
    }
  };
  const arm = (): void => {
    disarm();
    if (stopped) return;
    if (current === "5m" || current === "15m" || current === "60m") {
      timer = setInterval(run, options.periodMs?.(current) ?? PERIOD_MS[current]);
    }
  };
  arm();

  return {
    frequency: () => current,
    setFrequency: (frequency) => {
      if (frequency === current) return;
      options.persist(frequency);
      current = frequency;
      arm();
      options.onChanged?.(frequency);
    },
    noteChange: () => {
      if (stopped || current !== "on-save") return;
      disarm();
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, options.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS);
    },
    stop: () => {
      stopped = true;
      disarm();
    },
  };
}

/**
 * The one implementation behind `GET`/`PUT /api/git/settings` and the
 * `git.settings.*` commands. With no `change` it reads; with one it validates
 * server-side, so a client cannot persist a value the scheduler has no rule for.
 */
export function runGitSettings(
  schedule: CommitSchedule,
  change?: Record<string, unknown>,
): { commitFrequency: CommitFrequency } {
  if (change !== undefined) {
    const value = change.commitFrequency;
    if (!isCommitFrequency(value)) {
      throw new OperationError(
        "invalid_payload",
        `"commitFrequency" must be one of ${COMMIT_FREQUENCIES.join(", ")}`,
      );
    }
    schedule.setFrequency(value);
  }
  return { commitFrequency: schedule.frequency() };
}
