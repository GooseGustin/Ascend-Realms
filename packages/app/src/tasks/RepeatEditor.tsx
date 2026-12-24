import { useEffect, useId, useRef, useState } from "react";
import {
  REMOVE_REPEAT_WARNING,
  choiceOf,
  endingWarning,
  hasEnded,
  repeatWrite,
  type IsoDate,
  type RepeatWrite,
  type Task,
} from "@ascend/shared";
import { RecurrencePicker } from "./RecurrencePicker";

/**
 * A change to a Task's repeat, as `task.repeat.set` takes it: a key left out
 * keeps that part of the line, `null` removes it.
 */
export type RepeatChange = Partial<RepeatWrite>;

/**
 * The panel under a Task Pool row (#151): the recurrence picker with Save,
 * "Stop repeating after…" (default today, writes `@until`) and "Remove
 * repeat…" behind an in-app confirmation. It never uses `window.confirm`.
 */
export function RepeatEditor({
  task,
  today,
  onChange,
  onClose,
}: {
  task: Pick<Task, "text" | "schedule">;
  today: IsoDate;
  onChange: (change: RepeatChange) => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState(() => choiceOf(task.schedule));
  const [mode, setMode] = useState<"edit" | "stop" | "remove">("edit");
  const [stopDate, setStopDate] = useState<IsoDate>(today);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const id = useId();
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const rule = task.schedule?.rule;
  const ended = hasEnded(task.schedule, today);

  // The confirmation takes focus so Enter or Escape answers it at once.
  useEffect(() => {
    if (mode === "remove") keepRef.current?.focus();
  }, [mode]);

  const save = () => {
    const result = repeatWrite(choice);
    if (!result.ok) return setProblem(result.message);
    onChange(result.write);
    onClose();
  };

  const stop = () => {
    if (rule?.anchor !== undefined && stopDate < rule.anchor) {
      return setProblem("The end date is before the start date");
    }
    onChange({ until: stopDate });
    onClose();
  };

  const stopWarning = endingWarning(stopDate, today);

  return (
    <div
      className="repeat-editor"
      role="group"
      aria-label={`Repeat for ${task.text}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (mode === "edit") onClose();
        else setMode("edit");
      }}
    >
      {mode === "edit" && (
        <>
          {ended && (
            <p className="repeat-ended" role="status">
              This repeat ended after {rule?.until}. Change or clear the end date to run it again.
              <button
                type="button"
                className="ghost-button compact"
                onClick={() => {
                  onChange({ until: null });
                  onClose();
                }}
              >
                Reopen
              </button>
            </p>
          )}
          <RecurrencePicker choice={choice} onChange={setChoice} today={today} />
          {problem && <p className="recurrence-warning" role="alert">{problem}</p>}
          <div className="repeat-actions">
            <button type="button" className="primary-button compact" onClick={save}>Save repeat</button>
            <button type="button" className="ghost-button compact" onClick={onClose}>Cancel</button>
            {rule && (
              <>
                <button type="button" className="ghost-button compact" onClick={() => { setProblem(undefined); setMode("stop"); }}>
                  Stop repeating after…
                </button>
                <button type="button" className="ghost-button compact" onClick={() => { setProblem(undefined); setMode("remove"); }}>
                  Remove repeat…
                </button>
              </>
            )}
          </div>
        </>
      )}

      {mode === "stop" && (
        <div className="repeat-stop">
          <label htmlFor={`${id}-stop`}>Stop repeating after</label>
          <input id={`${id}-stop`} type="date" value={stopDate} onChange={(event) => event.target.value && setStopDate(event.target.value)} autoFocus />
          <p className="repeat-note">The last occurrence is on this day. Earlier days stay on the calendar.</p>
          {stopWarning && <p className="recurrence-warning" role="status">{stopWarning}</p>}
          {problem && <p className="recurrence-warning" role="alert">{problem}</p>}
          <div className="repeat-actions">
            <button type="button" className="primary-button compact" onClick={stop}>Stop repeating</button>
            <button type="button" className="ghost-button compact" onClick={() => { setProblem(undefined); setMode("edit"); }}>Back</button>
          </div>
        </div>
      )}

      {mode === "remove" && (
        <div className="repeat-confirm" role="alertdialog" aria-label="Remove repeat" aria-describedby={`${id}-warn`}>
          <p id={`${id}-warn`}>{REMOVE_REPEAT_WARNING}</p>
          <div className="repeat-actions">
            <button
              type="button"
              className="primary-button compact"
              onClick={() => {
                onChange({ rule: null, until: null });
                onClose();
              }}
            >
              Remove repeat
            </button>
            <button type="button" className="ghost-button compact" ref={keepRef} onClick={() => setMode("edit")}>Keep repeating</button>
          </div>
        </div>
      )}
    </div>
  );
}
