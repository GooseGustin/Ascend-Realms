import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, Minus, Pause, Play, Plus, Timer } from "lucide-react";
import type { DungeonOverview, DungeonRun, DungeonState, Preset, Realm, SessionRecord } from "@ascend/shared";
import { focusMillis, formatRemaining, resolveEffectiveRules } from "@ascend/shared";
import { api, ApiError } from "../api";
import { PanelFrame } from "./PanelFrame";

/**
 * The Dungeon panel: launcher, running, and ended summary (Stage 2 spec,
 * stories 1–23 and 58).
 *
 * The Service owns the clock. This panel only draws a countdown from the end
 * time the Service reports, corrected by the Service's own `now`, and asks the
 * Service again every few seconds — so a background tab whose timers the
 * browser throttles shows the right time the moment it is looked at, and a run
 * that ended on its own while the tab was closed is waiting as a summary.
 *
 * Leaving early asks for the Preset's phrase inline. Never a browser dialog:
 * a modal `prompt` blocks the event loop and is untestable (HANDOFF.md §6.4).
 */

/** The slice of the client this panel uses; a seam for tests. */
export interface DungeonClient {
  state: () => Promise<DungeonOverview>;
  start: (input: { realm: string; preset: string | undefined; minutes: number }) => Promise<DungeonState>;
  pause: () => Promise<DungeonState>;
  resume: () => Promise<DungeonState>;
  extend: (minutes: number) => Promise<DungeonState>;
  shorten: (minutes: number, phrase: string | undefined) => Promise<DungeonState>;
  end: (phrase: string | undefined) => Promise<DungeonState>;
  dismiss: () => Promise<DungeonState>;
}

/** How far each stepper and the ±5m buttons move. */
const STEP = 5;
/** What the duration field starts at when the Preset suggests nothing. */
const DEFAULT_MINUTES = 50;
const MAX_MINUTES = 480;
/** How often the panel re-reads the Service while a run is in progress. */
const REFRESH_MS = 5_000;

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * The Presets a Realm surfaces, and the one it selects by default
 * (ADR-0018). A Realm whose `presets:` is empty surfaces every Preset, so a
 * fresh vault — which seeds `presets: []` — still offers its Deep Preset. A
 * default the Realm names but does not list is surfaced anyway, first.
 */
export function launcherChoices(
  realm: Realm | undefined,
  presets: Preset[],
): { surfaced: Preset[]; defaultPreset: string | undefined } {
  const config = realm?.config ?? {};
  const named = stringList(config.presets);
  const wanted = typeof config["default-preset"] === "string" ? config["default-preset"] : undefined;
  const byName = new Map(presets.map((preset) => [preset.name, preset]));
  let surfaced = named.length
    ? named.flatMap((name) => {
        const preset = byName.get(name);
        return preset ? [preset] : [];
      })
    : [...presets];
  const fallback = wanted !== undefined ? byName.get(wanted) : undefined;
  if (fallback && !surfaced.includes(fallback)) surfaced = [fallback, ...surfaced];
  return { surfaced, defaultPreset: fallback?.name ?? surfaced[0]?.name };
}

/** The one countdown formatter lives in `@ascend/shared`, so the side panel reads the same. */
export { formatRemaining };

function clockTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function messageOf(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  return caught instanceof Error ? caught.message : "Something went wrong";
}

function HostList({ title, hosts }: { title: string; hosts: string[] }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">{title}</div>
      {hosts.length ? (
        <ul className="mt-0.5 font-mono text-[11px] text-[var(--ink)]">
          {hosts.map((host) => (
            <li key={host}>{host}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-0.5 text-[11px] text-[var(--ink-dim)]">None</p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ launcher

function Launcher({
  realm,
  realms,
  presets,
  focusRequest,
  chosenPreset,
  busy,
  onOpenFocusSettings,
  onStart,
}: {
  realm: string;
  realms: Realm[];
  presets: Preset[];
  focusRequest: number;
  /** A Preset picked on the Focus settings page; a new object each time, so picking twice still lands. */
  chosenPreset: { name: string } | undefined;
  busy: boolean;
  onOpenFocusSettings: (() => void) | undefined;
  onStart: (input: { realm: string; preset: string | undefined; minutes: number }) => void;
}) {
  const [chosenRealm, setChosenRealm] = useState(realm);
  const realmEntry = realms.find((item) => item.path === chosenRealm);
  const { surfaced, defaultPreset } = useMemo(
    () => launcherChoices(realmEntry, presets),
    [realmEntry, presets],
  );
  const [preset, setPreset] = useState<string | undefined>(defaultPreset);
  const [showAll, setShowAll] = useState(false);
  const [minutes, setMinutes] = useState(DEFAULT_MINUTES);
  const [showRules, setShowRules] = useState(false);
  const startButton = useRef<HTMLButtonElement>(null);

  // The launcher follows the Realm Tab until the user picks otherwise here.
  useEffect(() => setChosenRealm(realm), [realm]);

  // A Realm brings its default Preset, and a Preset its suggested duration.
  useEffect(() => setPreset(defaultPreset), [defaultPreset]);
  // A Preset chosen on the Focus settings page is selected here, surfaced or not.
  useEffect(() => {
    if (chosenPreset) setPreset(chosenPreset.name);
  }, [chosenPreset]);
  const selected = presets.find((item) => item.name === preset);
  useEffect(() => {
    setMinutes(selected?.suggestedMinutes ?? DEFAULT_MINUTES);
  }, [selected]);

  // The keyboard shortcut opens the panel ready to go: focus on Start.
  useEffect(() => {
    startButton.current?.focus();
  }, [focusRequest]);

  const rules = resolveEffectiveRules(stringList(realmEntry?.config.allowlist), selected);
  const blocked = rules.hard.length + rules.soft.length + rules.alwaysBlocked.length;
  // A Preset picked on the Focus settings page shows as a chip even when the
  // Realm does not surface it, so the selection is never invisible.
  const shown = showAll ? presets : surfaced;
  const chips = selected && !shown.includes(selected) ? [...shown, selected] : shown;
  const clamp = (value: number) => Math.min(MAX_MINUTES, Math.max(1, Math.round(value)));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onStart({ realm: chosenRealm, preset, minutes: clamp(minutes) });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label="Start a Dungeon">
      <label className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">
        Realm
        <select
          value={chosenRealm}
          onChange={(event) => setChosenRealm(event.target.value)}
          className="mt-1 w-full rounded border border-[var(--ink-line)] bg-[var(--page-2)] text-[var(--ink)] text-xs px-1.5 py-1 normal-case tracking-normal"
        >
          {realms.map((item) => (
            <option key={item.path} value={item.path}>
              {item.name}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="flex flex-col gap-1">
        <legend className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">Preset</legend>
        <div className="flex flex-wrap gap-1.5 mt-1" role="group" aria-label="Presets">
          {chips.map((item) => (
            <button
              key={item.name}
              type="button"
              aria-pressed={preset === item.name}
              className={`ghost-button compact ${preset === item.name ? "active" : ""}`}
              onClick={() => setPreset(item.name)}
            >
              {item.name}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={preset === undefined}
            className={`ghost-button compact ${preset === undefined ? "active" : ""}`}
            onClick={() => setPreset(undefined)}
            title="Time the run without a Preset's blocking"
          >
            No Preset
          </button>
          {presets.length > surfaced.length && (
            <button
              type="button"
              className="text-[11px] text-[var(--accent)] underline cursor-pointer"
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll ? "Fewer" : "All…"}
            </button>
          )}
          {onOpenFocusSettings && (
            <button
              type="button"
              className="text-[11px] text-[var(--ink-dim)] hover:text-[var(--accent)] underline cursor-pointer"
              onClick={onOpenFocusSettings}
              title="Create and edit Presets on the Focus settings page"
            >
              Edit Presets…
            </button>
          )}
        </div>
      </fieldset>

      <div>
        <span className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]" id="dungeon-minutes">
          Duration
        </span>
        <div className="mt-1 flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Five minutes shorter"
            className="ghost-button compact"
            onClick={() => setMinutes((value) => clamp(value - STEP))}
          >
            <Minus className="w-3 h-3" />
          </button>
          <input
            type="number"
            min={1}
            max={MAX_MINUTES}
            value={minutes}
            aria-labelledby="dungeon-minutes"
            onChange={(event) => setMinutes(Number(event.target.value) || 1)}
            className="w-16 rounded border border-[var(--ink-line)] bg-[var(--page-2)] text-[var(--ink)] text-xs px-1.5 py-1 text-center font-mono"
          />
          <span className="text-xs text-[var(--ink-dim)]">min</span>
          <button
            type="button"
            aria-label="Five minutes longer"
            className="ghost-button compact"
            onClick={() => setMinutes((value) => clamp(value + STEP))}
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="rounded-md border border-[var(--ink-line)] bg-[var(--page-2)] p-2">
        <button
          type="button"
          aria-expanded={showRules}
          onClick={() => setShowRules((value) => !value)}
          className="w-full flex items-center gap-1 text-xs text-[var(--ink)] cursor-pointer"
        >
          {showRules ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          Rules: {rules.allowlist.length} allowed · {blocked} blocked
        </button>
        {showRules && (
          <div className="mt-2 flex flex-col gap-2" aria-label="Effective rules">
            {rules.alwaysBlocked.length > 0 && <HostList title="Always blocked" hosts={rules.alwaysBlocked} />}
            <HostList title="Allowed" hosts={rules.allowlist} />
            <HostList title="Hard blocks" hosts={rules.hard} />
            <HostList title="Soft blocks" hosts={rules.soft} />
            <p className="text-[10px] text-[var(--ink-dim)] leading-relaxed">
              Blocking arrives with the extension. Until then the Dungeon times the run and records
              the Session.
            </p>
          </div>
        )}
      </div>

      <button ref={startButton} type="submit" className="primary-button" disabled={busy}>
        Start
      </button>
    </form>
  );
}

// ------------------------------------------------------------------- running

function Running({
  run,
  offset,
  busy,
  error,
  onPause,
  onResume,
  onExtend,
  onLeave,
}: {
  run: DungeonRun;
  /** Service clock minus this tab's clock. */
  offset: number;
  busy: boolean;
  error: string | undefined;
  onPause: () => void;
  onResume: () => void;
  onExtend: () => void;
  onLeave: (kind: "shorten" | "end", phrase: string | undefined) => Promise<boolean>;
}) {
  const [now, setNow] = useState(() => Date.now() + offset);
  const [leaving, setLeaving] = useState<"shorten" | "end" | undefined>(undefined);
  const [phrase, setPhrase] = useState("");

  useEffect(() => {
    setNow(Date.now() + offset);
    const timer = setInterval(() => setNow(Date.now() + offset), 1_000);
    return () => clearInterval(timer);
  }, [offset]);

  const remaining = run.endsAt - now;
  const focused = Math.floor(focusMillis(run, now) / 60_000);
  const scope = run.preset ? `${run.realm} · ${run.preset}` : run.realm;
  // Filtered on the local clock too, so a pass does not linger for the
  // second before the Service's push arrives.
  const openPasses = run.passes.filter((pass) => pass.until > now);

  // A wrong phrase keeps the form open for another try; success closes it.
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!leaving) return;
    if (await onLeave(leaving, run.needsPhrase ? phrase : undefined)) {
      setLeaving(undefined);
      setPhrase("");
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="text-center py-3">
        <div
          className="font-mono text-4xl font-semibold text-[var(--ink)] tabular-nums"
          role="timer"
          aria-label="Time remaining"
        >
          {formatRemaining(remaining)}
        </div>
        <div className="mt-1 text-xs text-[var(--ink-dim)]">{scope}</div>
        <div className="mt-0.5 text-[10px] font-mono text-[var(--ink-dim)]">
          {run.status === "paused" ? "Paused · " : ""}
          ends {clockTime(run.endsAt)} · {focused} min focused
          {run.interruptions > 0 ? ` · ${run.interruptions} interruption${run.interruptions === 1 ? "" : "s"}` : ""}
          {run.blockedAttempts > 0 ? ` · ${run.blockedAttempts} blocked` : ""}
          {run.overrides > 0 ? ` · ${run.overrides} override${run.overrides === 1 ? "" : "s"}` : ""}
        </div>
        {/* A Soft Block passed in a browser is open everywhere; saying so here
            keeps the pass from being a quiet hole in the run. The Service
            drops a pass at its time, so this list is only ever what is open. */}
        {openPasses.length > 0 && (
          <ul className="mt-1 text-[10px] font-mono text-[var(--ink-dim)]" aria-label="Open Soft Blocks">
            {openPasses.map((pass) => (
              <li key={pass.host}>
                {pass.host} open until {clockTime(pass.until)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 justify-center">
        {run.status === "paused" ? (
          <button type="button" className="ghost-button compact inline-flex items-center gap-1" onClick={onResume} disabled={busy}>
            <Play className="w-3.5 h-3.5" /> Resume
          </button>
        ) : (
          <button type="button" className="ghost-button compact inline-flex items-center gap-1" onClick={onPause} disabled={busy}>
            <Pause className="w-3.5 h-3.5" /> Pause
          </button>
        )}
        <button type="button" className="ghost-button compact" onClick={onExtend} disabled={busy}>
          +5m
        </button>
        <button
          type="button"
          className="ghost-button compact"
          onClick={() => setLeaving("shorten")}
          disabled={busy}
          title="Shortening counts as ending early"
        >
          −5m
        </button>
        <button type="button" className="ghost-button compact" onClick={() => setLeaving("end")} disabled={busy}>
          End early
        </button>
      </div>

      {leaving && (
        <form
          onSubmit={(event) => void confirm(event)}
          className="rounded-md border border-[var(--ink-line)] bg-[var(--page-2)] p-2 flex flex-col gap-1.5"
          aria-label={leaving === "end" ? "End the Dungeon early" : "Shorten the Dungeon"}
        >
          <p className="text-[11px] text-[var(--ink)] leading-relaxed">
            {leaving === "end" ? "Ending early" : "Shortening by five minutes"} counts as an Override.
          </p>
          {run.needsPhrase && (
            <label className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">
              Type the Preset&rsquo;s phrase
              <input
                autoFocus
                value={phrase}
                onChange={(event) => setPhrase(event.target.value)}
                // The phrase is friction: typing it out is the point, so a
                // pasted or dropped copy would undo it. Only the Preset editor
                // in Focus settings, where the phrase is written, accepts paste.
                onPaste={(event) => event.preventDefault()}
                onDrop={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                  // Escape backs out of leaving, not out of the panel.
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setLeaving(undefined);
                  }
                }}
                autoComplete="off"
                spellCheck={false}
                className="mt-1 w-full rounded border border-[var(--ink-line)] bg-[var(--page)] text-[var(--ink)] text-xs px-1.5 py-1 normal-case tracking-normal"
              />
            </label>
          )}
          {error && (
            <p role="alert" className="text-[11px] text-[var(--danger)]">
              {error}
            </p>
          )}
          <div className="flex gap-1.5 justify-end">
            <button type="button" className="ghost-button compact" onClick={() => setLeaving(undefined)} disabled={busy}>
              Keep going
            </button>
            <button type="submit" className="primary-button compact" disabled={busy}>
              {leaving === "end" ? "End now" : "Shorten"}
            </button>
          </div>
        </form>
      )}
      {!leaving && error && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  );
}

// --------------------------------------------------------------------- ended

function Ended({
  record,
  busy,
  onOpenNote,
  onStartAnother,
}: {
  record: SessionRecord;
  busy: boolean;
  onOpenNote: (path: string) => void;
  onStartAnother: () => void;
}) {
  const heading =
    record.reason === "ended-early"
      ? "Ended early"
      : record.reason === "recovered"
        ? "Closed after a restart"
        : "Dungeon complete";
  const scope = record.preset ? `${record.realm} · ${record.preset}` : record.realm;
  return (
    <div className="flex flex-col gap-3" aria-label="Session summary">
      <div>
        <h3 className="text-sm font-semibold text-[var(--ink)]">{heading}</h3>
        <p className="text-[11px] font-mono text-[var(--ink-dim)]">
          {clockTime(record.startedAt)}–{clockTime(record.endedAt)} · {scope}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-[var(--ink-dim)]">Focus minutes</dt>
        <dd className="text-[var(--ink)] font-mono">{record.focusMinutes}</dd>
        <dt className="text-[var(--ink-dim)]">Interruptions</dt>
        <dd className="text-[var(--ink)] font-mono">{record.interruptions}</dd>
        <dt className="text-[var(--ink-dim)]">Overrides</dt>
        <dd className="text-[var(--ink)] font-mono">{record.overrides}</dd>
        <dt className="text-[var(--ink-dim)]">Blocked attempts</dt>
        <dd className="text-[var(--ink)] font-mono">{record.blockedAttempts}</dd>
        {record.cardsReviewed ? (
          <>
            <dt className="text-[var(--ink-dim)]">Cards reviewed</dt>
            <dd className="text-[var(--ink)] font-mono">{record.cardsReviewed}</dd>
            <dt className="text-[var(--ink-dim)]">Passed</dt>
            <dd className="text-[var(--ink)] font-mono">
              {Math.round(((record.cardsPassed ?? 0) / record.cardsReviewed) * 100)}%
            </dd>
          </>
        ) : null}
      </dl>
      <button
        type="button"
        className="text-left text-xs text-[var(--accent)] underline cursor-pointer"
        onClick={() => onOpenNote(record.path)}
      >
        Open the Session note
      </button>
      <button type="button" className="primary-button" onClick={onStartAnother} disabled={busy}>
        Start another
      </button>
    </div>
  );
}

// --------------------------------------------------------------------- panel

/** The Dungeon panel in the rail's Right Panel. */
export function DungeonPanel({
  realm,
  realms,
  focusRequest = 0,
  presetRevision = 0,
  onOpenNote,
  onOpenFocusSettings,
  onClose,
  client = api.dungeon,
}: {
  /** The current Realm Tab, which the launcher defaults to. */
  realm: string;
  realms: Realm[];
  /** Bumped by the keyboard shortcut to move focus to Start. */
  focusRequest?: number;
  /** Moves when the Presets may have changed, so the launcher reads them again. */
  presetRevision?: number;
  onOpenNote: (path: string) => void;
  /**
   * Opens the Focus settings page from "Edit Presets…". It is handed a function that
   * selects a Preset in this launcher, for the page's "Use in the launcher".
   */
  onOpenFocusSettings?: ((choose: (name: string) => void) => void) | undefined;
  onClose: () => void;
  client?: DungeonClient;
}) {
  const [chosenPreset, setChosenPreset] = useState<{ name: string } | undefined>(undefined);
  const [state, setState] = useState<DungeonState | undefined>(undefined);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);

  const accept = useCallback((next: DungeonState) => {
    setState(next);
    setOffset(next.now - Date.now());
  }, []);

  const refresh = useCallback(async () => {
    try {
      const overview = await client.state();
      accept(overview);
      setPresets(overview.presets);
      setLoadError(undefined);
    } catch (caught) {
      setLoadError(messageOf(caught));
    }
  }, [client, accept]);

  useEffect(() => {
    void refresh();
  }, [refresh, presetRevision]);

  // While a run is in progress, keep asking the Service: it is the one that
  // decides the run has ended, and the tab must hear about it.
  const running = state?.run !== undefined;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  /** Runs one action against the Service; resolves to whether it succeeded. */
  const act = async (action: () => Promise<DungeonState>): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      accept(await action());
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const subtitle = state?.run
    ? state.run.status === "paused"
      ? "paused"
      : "running"
    : state?.last
      ? "ended"
      : `${realm} Presets`;

  return (
    <PanelFrame title="Dungeon" subtitle={subtitle} icon={<Timer className="w-3.5 h-3.5" />} onClose={onClose}>
      {loadError && (
        <p role="alert" className="text-xs text-[var(--danger)] mb-2">
          Could not reach the Dungeon: {loadError}
        </p>
      )}
      {!state ? null : state.run ? (
        <Running
          run={state.run}
          offset={offset}
          busy={busy}
          error={error}
          onPause={() => void act(client.pause)}
          onResume={() => void act(client.resume)}
          onExtend={() => void act(() => client.extend(STEP))}
          onLeave={(kind, phrase) =>
            act(() => (kind === "end" ? client.end(phrase) : client.shorten(STEP, phrase)))
          }
        />
      ) : state.last ? (
        <Ended
          record={state.last}
          busy={busy}
          onOpenNote={onOpenNote}
          onStartAnother={() => void act(client.dismiss)}
        />
      ) : (
        <>
          <Launcher
            realm={realm}
            realms={realms}
            presets={presets}
            focusRequest={focusRequest}
            chosenPreset={chosenPreset}
            busy={busy}
            onOpenFocusSettings={
              onOpenFocusSettings
                ? () => onOpenFocusSettings((name) => setChosenPreset({ name }))
                : undefined
            }
            onStart={(input) => {
              // A pick from Focus settings is for this run; the next launcher
              // starts from the Realm's default again.
              setChosenPreset(undefined);
              void act(() => client.start(input));
            }}
          />
          {error && (
            <p role="alert" className="mt-2 text-xs text-[var(--danger)]">
              {error}
            </p>
          )}
        </>
      )}
      <SidePanelHint />
    </PanelFrame>
  );
}

/**
 * What the app does when asked to keep the timer beside other tabs (issue #18).
 * Whether a click in this page may open the extension's side panel is the open
 * spike #8, so for now the link only says where the panel is: the toolbar icon.
 * Nothing here calls the extension.
 *
 * DIRECT OPEN WOULD GO HERE. If #8 answers yes, replace the reveal below with
 * the documented route (a message the extension's worker turns into
 * `chrome.sidePanel.open`), and keep this hint as the fallback for when the
 * extension is not connected or the call is refused.
 */
export const SIDE_PANEL_HINT =
  "Click the Ascend Realms icon in your browser's toolbar to open the timer beside any other tab. If you cannot see it, pin it from the Extensions menu.";

function SidePanelHint() {
  const [shown, setShown] = useState(false);
  return (
    <div className="mt-4 pt-3 border-t border-[var(--realm-hairline)]">
      <button
        type="button"
        className="text-left text-xs text-[var(--accent)] underline cursor-pointer"
        aria-expanded={shown}
        onClick={() => setShown((value) => !value)}
      >
        Keep the timer beside other tabs
      </button>
      {shown && (
        <p role="note" className="mt-1 text-[11px] text-[var(--ink-dim)]">
          {SIDE_PANEL_HINT}
        </p>
      )}
    </div>
  );
}
