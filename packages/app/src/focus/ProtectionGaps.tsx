import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { DYNAMIC_RULES_FAULT, type ProtectionGap } from "@ascend/shared";
import { api } from "../api";

/**
 * The Protection Gaps list on the Focus settings page (issue #22, Stage 2
 * spec story 43): every period the Service could detect when blocking was not
 * in force, so the user cannot fool themselves about when they were
 * unprotected. The Service records them in its cache, never in the vault;
 * this only reads them, and reads again whenever `revision` moves, which the
 * app bumps on each `protection.gap` event.
 */

/** What the gap was, in a line, e.g. "Incognito without extension access · Chrome". */
export function gapTitle(gap: ProtectionGap): string {
  const where = gap.browser ? ` · ${gap.browser}` : "";
  switch (gap.kind) {
    case "no-extension":
      return `No extension heartbeat${where}`;
    case "incognito":
      return `Incognito without extension access${where}`;
    case "fault": {
      const code = gap.code ?? "";
      if (code === DYNAMIC_RULES_FAULT) return `Blocking rules failed to apply${where}`;
      return code.startsWith("ruleset:")
        ? `Ruleset “${code.slice("ruleset:".length)}” failed to enable${where}`
        : `Extension fault “${code}”${where}`;
    }
  }
}

/** Why it matters, in a sentence the user can act on. */
export function gapExplanation(gap: ProtectionGap): string {
  switch (gap.kind) {
    case "no-extension":
      return gap.browser ? `${gap.browser} had no extension connected, so it was not blocking.` : "No browser had the extension connected, so nothing was blocked.";
    case "incognito":
      return `Private windows${gap.browser ? ` in ${gap.browser}` : ""} were not blocked. Turn on “Allow in Incognito” on the browser's extensions page.`;
    case "fault":
      return gap.detail ?? "Part of the extension's blocking did not take effect.";
  }
}

/** A length of time the way the list shows it: "under a minute", "18 min", "2 h 5 min". */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** How long the gap lasted, or has lasted so far when it is still open. */
export function gapDuration(gap: ProtectionGap, now: number): number {
  const end = gap.endedAt ? Date.parse(gap.endedAt) : now;
  return end - Date.parse(gap.startedAt);
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const timeOnly = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/** "Sat 28 Nov, 14:02 – 14:20", or "since Sat 28 Nov, 14:02" while open. */
function gapWhen(gap: ProtectionGap): string {
  const start = new Date(gap.startedAt);
  if (!gap.endedAt) return `since ${dateTime.format(start)}`;
  const end = new Date(gap.endedAt);
  return `${dateTime.format(start)} – ${(sameDay(start, end) ? timeOnly : dateTime).format(end)}`;
}

const loadGaps = (): Promise<{ gaps: ProtectionGap[] }> => api.protectionGaps();

/** The section itself. `load` and `now` are seams for tests. */
export function ProtectionGaps({
  revision = 0,
  load = loadGaps,
  now = Date.now,
}: {
  revision?: number;
  load?: () => Promise<{ gaps: ProtectionGap[] }>;
  now?: () => number;
}) {
  const [gaps, setGaps] = useState<ProtectionGap[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let live = true;
    load().then(
      (result) => {
        if (!live) return;
        setGaps(result.gaps);
        setError(undefined);
      },
      (caught: unknown) => {
        if (live) setError(caught instanceof Error ? caught.message : "Could not read Protection Gaps");
      },
    );
    return () => {
      live = false;
    };
  }, [load, revision]);

  const open = gaps?.filter((gap) => !gap.endedAt).length ?? 0;
  const at = now();

  return (
    <section aria-labelledby="focus-protection-gaps" className="focus-settings-gaps">
      <h3
        id="focus-protection-gaps"
        className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)] inline-flex items-center gap-1"
      >
        <ShieldAlert className="w-3.5 h-3.5" /> Protection Gaps
        {open > 0 && <span className="gap-open-count">{open} open</span>}
      </h3>
      <p className="mt-1 text-[11px] text-[var(--ink-dim)] leading-relaxed">
        Times Ascend could tell blocking was not in force. They stay on this machine and are not
        written to the vault. The extension cannot see another browser, another device, or a browser
        where it is removed; a filtering DNS resolver covers those.
      </p>
      {/* A status, not an alert: a list that could not be read is not
          something the user did wrong, and the page's own alerts stay theirs. */}
      {error && (
        <p role="status" className="mt-2 text-xs text-[var(--danger)]">
          {error}
        </p>
      )}
      {gaps?.length === 0 && (
        <p className="mt-2 text-xs text-[var(--ink-dim)]">No Protection Gaps recorded.</p>
      )}
      {gaps !== undefined && gaps.length > 0 && (
        <ul className="gap-list" aria-label="Protection Gaps">
          {gaps.map((gap) => (
            <li key={gap.id} className={`gap-row ${gap.endedAt ? "" : "open"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-xs text-[var(--ink)]">{gapTitle(gap)}</span>
                <span className="font-mono text-[10px] text-[var(--ink-dim)] shrink-0">
                  {gap.endedAt ? formatDuration(gapDuration(gap, at)) : `ongoing · ${formatDuration(gapDuration(gap, at))}`}
                </span>
              </div>
              <div className="text-[11px] text-[var(--ink-dim)]">{gapWhen(gap)}</div>
              <div className="text-[11px] text-[var(--ink-dim)]">{gapExplanation(gap)}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
