import { useId } from "react";
import {
  WEEKDAYS,
  chooseKind,
  choiceNeedsDate,
  endingWarning,
  type IntervalUnit,
  type IsoDate,
  type RepeatChoice,
  type Weekday,
} from "@ascend/shared";

/**
 * The recurrence picker (#151, spec #145): one control for the pool row, the
 * calendar's Task form and its block form. It holds no rule logic of its own.
 * What it edits is a {@link RepeatChoice}, and `repeatWrite` in the shared
 * package decides what that writes, so every place that shows it writes the
 * same tokens.
 */

const KIND_LABELS: Record<RepeatChoice["kind"], string> = {
  none: "Does not repeat",
  daily: "Every day",
  weekdays: "On certain weekdays",
  weekly: "Every week",
  monthly: "Every month",
  interval: "Every N days, weeks or months",
};

const DAY_LABELS: Record<Weekday, string> = {
  mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun",
};

export function RecurrencePicker({
  choice,
  onChange,
  today,
  hideDate = false,
}: {
  choice: RepeatChoice;
  onChange: (next: RepeatChoice) => void;
  today: IsoDate;
  /** True when the form already has its own date field, which then serves as the planned day or start. */
  hideDate?: boolean;
}) {
  const id = useId();
  const repeats = choice.kind !== "none";
  const warning = choice.until === "" ? undefined : endingWarning(choice.until, today);

  const toggleDay = (day: Weekday) =>
    onChange({
      ...choice,
      weekdays: choice.weekdays.includes(day) ? choice.weekdays.filter((d) => d !== day) : [...choice.weekdays, day],
    });

  return (
    <fieldset className="recurrence" aria-label="Recurrence">
      <div className="recurrence-row">
        <label htmlFor={`${id}-kind`}>Repeat</label>
        <select
          id={`${id}-kind`}
          value={choice.kind}
          onChange={(event) => onChange(chooseKind(choice, event.target.value as RepeatChoice["kind"], today))}
        >
          {(Object.keys(KIND_LABELS) as RepeatChoice["kind"][]).map((kind) => (
            <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
          ))}
        </select>
      </div>

      {choice.kind === "weekdays" && (
        <div className="recurrence-days" role="group" aria-label="Weekdays">
          {WEEKDAYS.map((day) => (
            <button
              key={day}
              type="button"
              className="recurrence-chip"
              aria-pressed={choice.weekdays.includes(day)}
              onClick={() => toggleDay(day)}
            >
              {DAY_LABELS[day]}
            </button>
          ))}
        </div>
      )}

      {choice.kind === "interval" && (
        <div className="recurrence-row">
          <label htmlFor={`${id}-every`}>Every</label>
          <input
            id={`${id}-every`}
            type="number"
            min={1}
            max={999}
            value={Number.isFinite(choice.interval) ? choice.interval : ""}
            onChange={(event) => onChange({ ...choice, interval: Number(event.target.value) })}
          />
          <select
            aria-label="Unit"
            value={choice.unit}
            onChange={(event) => onChange({ ...choice, unit: event.target.value as IntervalUnit })}
          >
            <option value="days">days</option>
            <option value="weeks">weeks</option>
            <option value="months">months</option>
          </select>
        </div>
      )}

      {!hideDate && (
        <div className="recurrence-row">
          <label htmlFor={`${id}-date`}>{repeats ? (choiceNeedsDate(choice.kind) ? "Starts" : "Starts (optional)") : "Planned day"}</label>
          <input
            id={`${id}-date`}
            type="date"
            value={choice.date}
            onChange={(event) => onChange({ ...choice, date: event.target.value })}
          />
        </div>
      )}

      {repeats && (
        <div className="recurrence-row">
          <label htmlFor={`${id}-until`}>Stops after (optional)</label>
          <input
            id={`${id}-until`}
            type="date"
            value={choice.until}
            onChange={(event) => onChange({ ...choice, until: event.target.value })}
          />
          {choice.until !== "" && (
            <button type="button" className="recurrence-clear" onClick={() => onChange({ ...choice, until: "" })}>
              Clear end
            </button>
          )}
        </div>
      )}
      {warning && <p className="recurrence-warning" role="status">{warning}</p>}
    </fieldset>
  );
}
