import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { CalendarBlock, IsoDate, RepeatChoice, ScheduleBlock } from "@ascend/shared";
import { emptyChoice, endingWarning, repeatWrite } from "@ascend/shared";
import { ApiError, describeError } from "../api";
import { RecurrencePicker } from "../tasks/RecurrencePicker";
import { blockProblem } from "./model";

/** The timetable as the panel reads it: the blocks, and the version to quote on the next write. */
export interface ScheduleSnapshot {
  version: string;
  blocks: ScheduleBlock[];
}

/** A change to one block, as `schedule.block.edit` takes it; `null` clears a part. */
export type BlockPatch = Record<string, string | null>;

/** What the panel asks of the Service. A test passes its own. */
export interface BlockClient {
  readSchedule: () => Promise<ScheduleSnapshot>;
  realmNames: () => Promise<string[]>;
  editBlock: (line: number, baseVersion: string, patch: BlockPatch) => Promise<void>;
  removeBlock: (line: number, baseVersion: string) => Promise<void>;
  stopRepeat: (line: number, baseVersion: string, until: IsoDate) => Promise<void>;
  reopenRepeat: (line: number, baseVersion: string) => Promise<void>;
}

/** The repeat picker's starting state for a block read from the file. */
export function choiceOfBlock(block: ScheduleBlock): RepeatChoice {
  const rule = block.rule;
  if (!rule) return emptyChoice(block.date ?? "");
  return {
    kind: rule.kind,
    weekdays: [...rule.weekdays],
    interval: rule.interval,
    unit: rule.unit,
    date: block.date ?? rule.anchor ?? "",
    until: block.until ?? rule.until ?? "",
  };
}

type Mode = "edit" | "stop" | "remove";
type Loaded = { snapshot: ScheduleSnapshot; block: ScheduleBlock };

/**
 * The panel a Schedule block opens (#159): edit its time, title, Realm and
 * repeat, "Stop repeating after…", "Reopen" and "Remove block", all through
 * the Service's `schedule.*` commands. Each write quotes the `baseVersion` the
 * panel read the file at, so a hand edit that raced it comes back as a 409.
 * That is shown as a "changed elsewhere" choice, never overwritten silently.
 * A block with a problem shows the warning and its raw line and can only be
 * removed: the panel never rewrites a line it could not fully read.
 */
export function BlockPanel({
  occurrence,
  client,
  today,
  onClose,
  onChanged,
}: {
  occurrence: CalendarBlock;
  client: BlockClient;
  today: IsoDate;
  onClose: () => void;
  /** Called after a write, so the calendar reads again. */
  onChanged: () => void;
}) {
  const id = useId();
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  const [realms, setRealms] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>("edit");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [stale, setStale] = useState(false);
  const [conflict, setConflict] = useState<((version: string) => Promise<void>) | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [realm, setRealm] = useState("");
  const [choice, setChoice] = useState<RepeatChoice>(() => emptyChoice());
  const [stopDate, setStopDate] = useState<IsoDate>(today);
  const keepRef = useRef<HTMLButtonElement | null>(null);

  /** Reads the file again and fills the form from the block on the occurrence's line. */
  const load = async () => {
    setProblem(undefined);
    setConflict(undefined);
    setMode("edit");
    try {
      const [snapshot, names] = await Promise.all([client.readSchedule(), client.realmNames()]);
      setRealms(names);
      const block = snapshot.blocks.find((candidate) => candidate.line === occurrence.sourceLine);
      // The line may hold another block now, if the file was edited by hand.
      if (!block || block.title !== occurrence.title || block.start !== occurrence.start || block.end !== occurrence.end) {
        setStale(true);
        setLoaded(undefined);
        return;
      }
      setStale(false);
      setLoaded({ snapshot, block });
      setTitle(block.title);
      setStart(block.start);
      setEnd(block.end);
      setRealm(block.realm ?? "");
      setChoice(choiceOfBlock(block));
      setStopDate(today);
    } catch (caught) {
      setProblem(describeError(caught, "Unable to read the schedule").message);
    }
  };
  useEffect(() => {
    void load();
    // The panel reads once per block it is opened on.
  }, [occurrence.sourceLine]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode === "remove") keepRef.current?.focus();
  }, [mode]);

  /** Runs one write at the version the form was read at; a 409 offers the choice instead of failing. */
  const run = async (act: (version: string) => Promise<void>) => {
    if (!loaded) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await act(loaded.snapshot.version);
      onChanged();
      onClose();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) setConflict(() => act);
      else setProblem(describeError(caught, "Unable to change the block").message);
    } finally {
      setBusy(false);
    }
  };

  /** "Keep my change": only when the block's own line is untouched, so the change cannot land on another block. */
  const keepMine = async () => {
    const act = conflict;
    if (!act || !loaded) return;
    try {
      const snapshot = await client.readSchedule();
      const now = snapshot.blocks.find((candidate) => candidate.line === loaded.block.line);
      if (!now || now.raw !== loaded.block.raw) {
        setConflict(undefined);
        setProblem("This block was edited elsewhere, so your change was not applied. Reload to see the current block.");
        setStale(true);
        return;
      }
      setBusy(true);
      await act(snapshot.version);
      onChanged();
      onClose();
    } catch (caught) {
      setConflict(undefined);
      setProblem(describeError(caught, "Unable to change the block").message);
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!loaded) return;
    const reason = blockProblem({ title, date: "", start, end });
    if (reason) return setProblem(reason);
    const chosen = repeatWrite(choice);
    if (!chosen.ok) return setProblem(chosen.message);
    if (chosen.write.rule === null && chosen.write.date === null) return setProblem("Pick a day, or a repeat");
    const { line } = loaded.block;
    const patch: BlockPatch = {
      start,
      end,
      title: title.trim(),
      realm: realm === "" ? null : realm,
      repeat: chosen.write.rule,
      date: chosen.write.date,
      until: chosen.write.until,
    };
    void run((version) => client.editBlock(line, version, patch));
  };

  const block = loaded?.block;
  const ended = block?.rule !== undefined && block.until !== undefined && block.until < today;
  const realmOptions = [...new Set([...realms, ...(block?.realm ? [block.realm] : [])])];
  const removeBlock = block ? () => void run((version) => client.removeBlock(block.line, version)) : () => undefined;

  return (
    <div
      className="block-panel"
      role="dialog"
      aria-label="Schedule block"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (mode === "edit") onClose();
        else setMode("edit");
      }}
    >
      <h4 className="block-panel-title">{occurrence.title}</h4>

      {conflict && (
        <div className="block-conflict" role="alertdialog" aria-label="Changed elsewhere">
          <p>Core/Schedule.md changed elsewhere since this panel opened. Nothing was written.</p>
          <div className="repeat-actions">
            <button type="button" className="primary-button compact" onClick={() => void load()}>Reload the block</button>
            <button type="button" className="ghost-button compact" disabled={busy} onClick={() => void keepMine()}>Keep my change</button>
          </div>
        </div>
      )}

      {stale && !conflict && (
        <div className="block-conflict" role="alertdialog" aria-label="Changed elsewhere">
          <p>This block changed elsewhere, or is gone. Reload to see what is in the file now.</p>
          <div className="repeat-actions">
            <button type="button" className="primary-button compact" onClick={() => { onChanged(); onClose(); }}>Reload the calendar</button>
          </div>
        </div>
      )}

      {problem && <p className="recurrence-warning" role="alert">{problem}</p>}

      {block && !conflict && block.warning && (
        <div className="block-warning">
          <p role="status">{block.warning.message}</p>
          <pre className="block-raw" aria-label="Raw line">{block.raw}</pre>
          <p className="repeat-note">This line is left as it is. You can remove it.</p>
          <BlockRemove busy={busy} mode={mode} setMode={setMode} keepRef={keepRef} onRemove={removeBlock} onClose={onClose} />
        </div>
      )}

      {block && !conflict && !block.warning && mode === "edit" && (
        <form
          className="block-form"
          aria-label="Edit block"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label htmlFor={`${id}-title`}>Title</label>
          <input id={`${id}-title`} value={title} onChange={(event) => setTitle(event.target.value)} />
          <label htmlFor={`${id}-start`}>Start</label>
          <input id={`${id}-start`} type="time" value={start} onChange={(event) => setStart(event.target.value)} />
          <label htmlFor={`${id}-end`}>End</label>
          <input id={`${id}-end`} type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
          <label htmlFor={`${id}-realm`}>Realm</label>
          <select id={`${id}-realm`} value={realm} onChange={(event) => setRealm(event.target.value)}>
            <option value="">Every Realm</option>
            {realmOptions.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          <RecurrencePicker choice={choice} onChange={setChoice} today={today} />
          {ended && (
            <p className="repeat-ended" role="status">
              This repeat ended after {block.until}.
              <button type="button" className="ghost-button compact" disabled={busy} onClick={() => void run((version) => client.reopenRepeat(block.line, version))}>
                Reopen
              </button>
            </p>
          )}
          <div className="repeat-actions">
            <button type="submit" className="primary-button compact" disabled={busy}>Save block</button>
            <button type="button" className="ghost-button compact" onClick={onClose}>Cancel</button>
            {block.rule && !ended && (
              <button type="button" className="ghost-button compact" onClick={() => { setProblem(undefined); setMode("stop"); }}>
                Stop repeating after…
              </button>
            )}
            <button type="button" className="ghost-button compact" onClick={() => { setProblem(undefined); setMode("remove"); }}>
              Remove block…
            </button>
          </div>
        </form>
      )}

      {block && !conflict && !block.warning && mode === "stop" && (
        <div className="repeat-stop">
          <label htmlFor={`${id}-stop`}>Stop repeating after</label>
          <input id={`${id}-stop`} type="date" value={stopDate} onChange={(event) => event.target.value && setStopDate(event.target.value)} autoFocus />
          <p className="repeat-note">The last occurrence is on this day. Earlier days stay on the calendar.</p>
          {endingWarning(stopDate, today) && <p className="recurrence-warning" role="status">{endingWarning(stopDate, today)}</p>}
          <div className="repeat-actions">
            <button
              type="button"
              className="primary-button compact"
              disabled={busy}
              onClick={() => {
                if (block.date !== undefined && stopDate < block.date) return setProblem("The end date is before the start date");
                void run((version) => client.stopRepeat(block.line, version, stopDate));
              }}
            >
              Stop repeating
            </button>
            <button type="button" className="ghost-button compact" onClick={() => { setProblem(undefined); setMode("edit"); }}>Back</button>
          </div>
        </div>
      )}

      {block && !conflict && !block.warning && mode === "remove" && (
        <BlockRemove busy={busy} mode={mode} setMode={setMode} keepRef={keepRef} onRemove={removeBlock} onClose={onClose} />
      )}
    </div>
  );
}

/** "Remove block" with its in-app confirmation; never `window.confirm`. */
function BlockRemove({
  busy,
  mode,
  setMode,
  keepRef,
  onRemove,
  onClose,
}: {
  busy: boolean;
  mode: Mode;
  setMode: (mode: Mode) => void;
  keepRef: RefObject<HTMLButtonElement | null>;
  onRemove: () => void;
  onClose: () => void;
}) {
  if (mode !== "remove") {
    return (
      <div className="repeat-actions">
        <button type="button" className="ghost-button compact" onClick={() => setMode("remove")}>Remove block…</button>
        <button type="button" className="ghost-button compact" onClick={onClose}>Close</button>
      </div>
    );
  }
  return (
    <div className="repeat-confirm" role="alertdialog" aria-label="Remove block">
      <p>This deletes the block's line from Core/Schedule.md, for every day it repeats on. Nothing else changes.</p>
      <div className="repeat-actions">
        <button type="button" className="primary-button compact" disabled={busy} onClick={onRemove}>Remove block</button>
        <button type="button" className="ghost-button compact" ref={keepRef} onClick={() => setMode("edit")}>Keep block</button>
      </div>
    </div>
  );
}
