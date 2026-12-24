import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import type { CalendarBlock, CalendarRange, CalendarScope, CalendarSession, CalendarTask, IsoDate } from "@ascend/shared";
import { emptyChoice, localDateString, repeatWrite, type RepeatChoice } from "@ascend/shared";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { api, describeError } from "../api";
import type { Span } from "../layout";
import { RecurrencePicker } from "../tasks/RecurrencePicker";
import { BlockPanel, type BlockClient } from "./BlockPanel";
import {
  ALL_LAYERS,
  CALENDAR_VIEWS,
  DAY_MINUTES,
  addDays,
  blockPayload,
  blockProblem,
  canDrag,
  dayContent,
  dayLabel,
  dropRequest,
  endAfter,
  fromMinutes,
  itemCount,
  longDate,
  needsStartMessage,
  rangeOf,
  rangeTitle,
  stepAnchor,
  taskText,
  timeAtFraction,
  visibleDates,
  type CalendarView,
  type Layers,
  type PlacedEntry,
} from "./model";

/**
 * The calendar widget (#150, spec #145): Day, Week and Month over one
 * `calendar.range` answer. It never reads Markdown; the Service expands Tasks,
 * Sessions and Schedule blocks per date and this draws them. Every write goes
 * to the Service and the widget reads again afterwards, and again whenever the
 * page's `revision` moves (an `index.changed`), so the picture is never built
 * from the widget's own guess of what a write did.
 *
 * Keyboard: the toolbar is plain buttons. Every day has an "Add on <date>"
 * button, a Task's box ticks it with Space or Enter, and with a Task focused
 * Alt+Left and Alt+Right move it a day, the keyboard form of a drag.
 */

/** What the widget asks of the Service; a test passes its own. */
export interface CalendarClient extends BlockClient {
  range: (from: IsoDate, to: IsoDate, scope: CalendarScope) => Promise<CalendarRange>;
  /** Ticks or unticks a Task through the same completion path as the Task Pool. */
  tick: (task: CalendarTask, done: boolean) => Promise<void>;
  /** Appends a Task line to a note, through the same create path as the Task Pool. */
  addTask: (path: string, text: string) => Promise<void>;
  /** `schedule.block.add`. */
  addBlock: (payload: Record<string, string>) => Promise<void>;
  /** Rewrites only the Task's `@YYYY-MM-DD`. */
  plan: (request: { path: string; line: number; blockId?: string; date: IsoDate }) => Promise<void>;
}

/** The Service-backed client. */
export const serviceCalendar: CalendarClient = {
  range: (from, to, scope) => api.calendar(from, to, scope),
  tick: async (task, done) => {
    await api.updateTask({ path: task.path, line: task.line, blockId: task.blockId ?? undefined }, done);
  },
  addTask: async (path, text) => {
    await api.createTask(path, text);
  },
  addBlock: async (payload) => {
    await api.addScheduleBlock(payload);
  },
  plan: async (request) => {
    await api.planTask(request);
  },
  readSchedule: () => api.readSchedule(),
  realmNames: async () => (await api.realms()).realms.map((realm) => realm.name),
  editBlock: async (line, baseVersion, patch) => {
    await api.scheduleCommand("block.edit", { line, baseVersion, ...patch });
  },
  removeBlock: async (line, baseVersion) => {
    await api.scheduleCommand("block.remove", { line, baseVersion });
  },
  stopRepeat: async (line, baseVersion, until) => {
    await api.scheduleCommand("repeat.stop", { line, baseVersion, until });
  },
  reopenRepeat: async (line, baseVersion) => {
    await api.scheduleCommand("repeat.reopen", { line, baseVersion });
  },
};

/** Pixels per hour in the time grid; the grid is 24 of them tall and scrolls. */
const HOUR_PX = 44;
const PX_PER_MINUTE = HOUR_PX / 60;
/** The shortest a marker is drawn, so a 5 minute Task is still something to hit. */
const MIN_MARKER_PX = 18;
/** Realm switches reach the Service through the app's debounced view-state save. */
const REALM_SETTLE_MS = 450;

/** Where a new item is being added. */
interface Composer {
  date: IsoDate;
  time: string;
}

export function CalendarWidget({
  realm,
  defaultView,
  span,
  revision,
  onChanged,
  today = localDateString,
  client = serviceCalendar,
}: {
  /** The Realm in front; new Tasks and blocks are written to it. */
  realm: string;
  /** The Layout's `view:`; the widget opens in it. */
  defaultView: CalendarView;
  span: Span;
  /** Changes whenever the Service says a note changed (`index.changed`), so the widget reads again. */
  revision: number;
  /** Called after the widget wrote something, so the page can refresh what else shows it. */
  onChanged?: () => void;
  /** The current date, injectable for tests. */
  today?: () => IsoDate;
  client?: CalendarClient;
}) {
  const [view, setView] = useState<CalendarView>(defaultView);
  const [anchor, setAnchor] = useState<IsoDate>(() => today());
  const [scope, setScope] = useState<CalendarScope>("realm");
  const [layers, setLayers] = useState<Layers>(ALL_LAYERS);
  const [data, setData] = useState<CalendarRange | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [composer, setComposer] = useState<Composer | undefined>(undefined);
  const [selected, setSelected] = useState<CalendarBlock | undefined>(undefined);
  const [dragging, setDragging] = useState<{ task: CalendarTask; from: IsoDate } | undefined>(undefined);
  const [dropTarget, setDropTarget] = useState<IsoDate | undefined>(undefined);
  const clientRef = useRef(client);
  clientRef.current = client;
  const gridRef = useRef<HTMLDivElement | null>(null);
  const reloadCount = useRef(0);

  // A Layout edit changes the default; the user's own choice of view lasts until then.
  useEffect(() => setView(defaultView), [defaultView]);

  const range = useMemo(() => rangeOf(view, anchor), [view, anchor]);
  const dates = useMemo(() => visibleDates(view, anchor), [view, anchor]);

  // The first read is at once. A Realm switch waits for the app's view state
  // to reach the Service, which is what scope `realm` reads the Realm from.
  const settled = useRef(realm);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    const delay = settled.current === realm ? 0 : REALM_SETTLE_MS;
    const timer = window.setTimeout(() => {
      settled.current = realm;
      clientRef.current
        .range(range.from, range.to, scope)
        .then((next) => {
          if (!current) return;
          setData(next);
          setError(undefined);
        })
        .catch((caught: unknown) => current && setError(describeError(caught, "Unable to read the calendar").message));
    }, delay);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [range.from, range.to, scope, realm, revision, reload]);

  // Day and week views open scrolled to the morning, where the day starts.
  useEffect(() => {
    if (view !== "month" && gridRef.current) gridRef.current.scrollTop = 7 * HOUR_PX;
  }, [view]);

  const fail = useCallback((caught: unknown, what: string) => setError(describeError(caught, what).message), []);
  /** Runs a write, then reads again and tells the page. */
  const write = useCallback(
    async (work: () => Promise<void>, what: string): Promise<boolean> => {
      try {
        await work();
        reloadCount.current += 1;
        setReload(reloadCount.current);
        onChanged?.();
        return true;
      } catch (caught) {
        fail(caught, what);
        return false;
      }
    },
    [fail, onChanged],
  );

  const tick = (task: CalendarTask) => void write(() => client.tick(task, !task.done), "Unable to update the Task");

  const move = (task: CalendarTask, from: IsoDate, to: IsoDate) => {
    const request = dropRequest(task, from, to);
    if (request) void write(() => client.plan(request), "Unable to move the Task");
  };

  const toggleLayer = (layer: keyof Layers) => setLayers((current) => ({ ...current, [layer]: !current[layer] }));

  const openComposer = (date: IsoDate, time = "") => setComposer({ date, time });

  const startDrag = (event: DragEvent, task: CalendarTask, from: IsoDate) => {
    setDragging({ task, from });
    event.dataTransfer?.setData("text/plain", `${task.path}:${String(task.line)}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  };
  const endDrag = () => {
    setDragging(undefined);
    setDropTarget(undefined);
  };
  /** Props that make an element a drop target for a day. */
  const dropProps = (date: IsoDate) => ({
    onDragOver: (event: DragEvent) => {
      if (!dragging || !canDrag(dragging.task)) return;
      event.preventDefault();
      if (dropTarget !== date) setDropTarget(date);
    },
    onDrop: (event: DragEvent) => {
      if (!dragging) return;
      event.preventDefault();
      move(dragging.task, dragging.from, date);
      endDrag();
    },
  });

  const todayDate = today();
  const needsStart = layers.tasks ? (data?.needsStart ?? []) : [];
  const warnings = layers.blocks ? dates.filter((date) => data?.days[date]?.blocks.some((block) => block.warning)) : [];

  const itemProps = { layers, todayDate, dragging, startDrag, endDrag, tick, move, selectBlock: setSelected };

  return (
    <div className="calendar" data-view={view} data-span={span} data-scope={scope}>
      <div className="calendar-toolbar">
        <div className="calendar-nav" role="group" aria-label="Move through time">
          <button type="button" aria-label={`Previous ${view}`} onClick={() => setAnchor(stepAnchor(view, anchor, -1))}>
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setAnchor(todayDate)}>Today</button>
          <button type="button" aria-label={`Next ${view}`} onClick={() => setAnchor(stepAnchor(view, anchor, 1))}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
        <h3 className="calendar-title" aria-live="polite">{rangeTitle(view, anchor)}</h3>
        <div className="calendar-views" role="group" aria-label="View">
          {CALENDAR_VIEWS.map((option) => (
            <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}>
              {option[0]?.toUpperCase()}{option.slice(1)}
            </button>
          ))}
        </div>
        <button type="button" className="calendar-scope" aria-pressed={scope === "all"} onClick={() => setScope(scope === "all" ? "realm" : "all")}>
          {scope === "all" ? "All Realms" : "This Realm"}
        </button>
        <div className="calendar-layers" role="group" aria-label="Layers">
          {(["tasks", "sessions", "blocks"] as const).map((layer) => (
            <button key={layer} type="button" data-layer={layer} aria-pressed={layers[layer]} onClick={() => toggleLayer(layer)}>
              {layer === "tasks" ? "Tasks" : layer === "sessions" ? "Sessions" : "Blocks"}
            </button>
          ))}
        </div>
        <button type="button" className="calendar-add" onClick={() => openComposer(dates.includes(todayDate) ? todayDate : (dates[0] ?? todayDate))}>
          <Plus size={14} aria-hidden="true" /> Add
        </button>
      </div>

      {(needsStart.length > 0 || warnings.length > 0) && (
        <ul className="calendar-chips" aria-label="Things that need attention">
          {needsStart.map((task) => (
            <li key={`${task.path}:${String(task.line)}`} className="calendar-chip" title={needsStartMessage(task)}>
              <AlertTriangle size={12} aria-hidden="true" /> {task.text} needs a start date
            </li>
          ))}
          {warnings.map((date) => (
            <li key={date} className="calendar-chip" title="A Schedule block on this day overlaps another or has a problem. Open Core/Schedule.md to see which.">
              <AlertTriangle size={12} aria-hidden="true" /> Block warning on {longDate(date)}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="calendar-error" role="alert">{error}</p>}

      {composer && (
        <CalendarComposer
          key={`${composer.date}-${composer.time}`}
          initial={composer}
          realm={realm}
          today={todayDate}
          onCancel={() => setComposer(undefined)}
          onSaveTask={(text) =>
            write(() => client.addTask(`${realm}/Tasks.md`, text), "Unable to add the Task").then((ok) => ok && setComposer(undefined))
          }
          onSaveBlock={(payload) =>
            write(() => client.addBlock(payload), "Unable to add the block").then((ok) => ok && setComposer(undefined))
          }
        />
      )}

      {selected && (
        <BlockPanel
          key={`${selected.sourceLine}-${selected.date}`}
          occurrence={selected}
          client={client}
          today={todayDate}
          onClose={() => setSelected(undefined)}
          onChanged={() => {
            reloadCount.current += 1;
            setReload(reloadCount.current);
            onChanged?.();
          }}
        />
      )}

      {view === "month" ? (
        <div className="calendar-month" role="grid" aria-label={rangeTitle(view, anchor)}>
          {dates.slice(0, 7).map((date) => (
            <div key={date} className="calendar-weekday" role="columnheader">{dayLabel(date).split(" ")[0]}</div>
          ))}
          {dates.map((date) => {
            const day = data?.days[date];
            const content = dayContent(day, layers);
            const shown = [...content.allDay.map((task) => ({ key: `a-${task.path}-${String(task.line)}`, task })), ...content.timed.map((entry) => ({ key: entry.key, entry }))];
            const outside = date.slice(0, 7) !== anchor.slice(0, 7);
            return (
              <div
                key={date}
                role="gridcell"
                className="calendar-cell"
                data-date={date}
                data-today={date === todayDate}
                data-outside={outside}
                data-drop={dropTarget === date}
                aria-label={`${longDate(date)}, ${String(itemCount(day, layers))} items`}
                {...dropProps(date)}
              >
                <div className="calendar-cell-head">
                  <button type="button" className="calendar-daynum" onClick={() => { setAnchor(date); setView("day"); }} aria-label={`Open ${longDate(date)}`}>
                    {Number(date.slice(8))}
                  </button>
                  <button type="button" className="calendar-addday" aria-label={`Add on ${longDate(date)}`} onClick={() => openComposer(date)}>
                    <Plus size={12} aria-hidden="true" />
                  </button>
                </div>
                <ul className="calendar-cell-items">
                  {shown.slice(0, 4).map((item) => (
                    <li key={item.key}>
                      {"task" in item ? (
                        <TaskItem task={item.task} date={date} compact {...itemProps} />
                      ) : (
                        <TimedItem entry={item.entry} date={date} compact {...itemProps} />
                      )}
                    </li>
                  ))}
                  {shown.length > 4 && (
                    <li>
                      <button type="button" className="calendar-more" onClick={() => { setAnchor(date); setView("day"); }}>
                        {shown.length - 4} more
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="calendar-time" style={{ ["--calendar-columns" as string]: String(dates.length) }}>
          <div className="calendar-head-row">
            <div className="calendar-gutter" />
            {dates.map((date) => (
              <div key={date} className="calendar-dayhead" data-today={date === todayDate} data-drop={dropTarget === date} {...dropProps(date)}>
                <span>{dayLabel(date)}</span>
                <button type="button" className="calendar-addday" aria-label={`Add on ${longDate(date)}`} onClick={() => openComposer(date)}>
                  <Plus size={12} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
          <div className="calendar-allday-row" aria-label="All-day Tasks">
            <div className="calendar-gutter">all day</div>
            {dates.map((date) => {
              const content = dayContent(data?.days[date], layers);
              return (
                <div key={date} className="calendar-allday" data-date={date} data-drop={dropTarget === date} onClick={(event) => event.target === event.currentTarget && openComposer(date)} {...dropProps(date)}>
                  {content.allDay.map((task) => (
                    <TaskItem key={`${task.path}:${String(task.line)}:${task.kind}`} task={task} date={date} {...itemProps} />
                  ))}
                </div>
              );
            })}
          </div>
          <div className="calendar-scroll" ref={gridRef}>
            <div className="calendar-grid" style={{ height: 24 * HOUR_PX }}>
              <div className="calendar-hours" aria-hidden="true">
                {Array.from({ length: 24 }, (_, hour) => (
                  <span key={hour} style={{ top: hour * HOUR_PX }}>{String(hour).padStart(2, "0")}:00</span>
                ))}
              </div>
              {dates.map((date) => {
                const content = dayContent(data?.days[date], layers);
                return (
                  <div
                    key={date}
                    className="calendar-column"
                    data-date={date}
                    data-today={date === todayDate}
                    data-drop={dropTarget === date}
                    onClick={(event: MouseEvent<HTMLDivElement>) => {
                      if (event.target !== event.currentTarget) return;
                      const box = event.currentTarget.getBoundingClientRect();
                      openComposer(date, timeAtFraction(box.height > 0 ? (event.clientY - box.top) / box.height : 0));
                    }}
                    {...dropProps(date)}
                  >
                    {content.timed.map((entry) => (
                      <TimedItem key={entry.key} entry={entry} date={date} {...itemProps} />
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- items

interface ItemProps {
  date: IsoDate;
  layers: Layers;
  todayDate: IsoDate;
  dragging: { task: CalendarTask; from: IsoDate } | undefined;
  startDrag: (event: DragEvent, task: CalendarTask, from: IsoDate) => void;
  endDrag: () => void;
  tick: (task: CalendarTask) => void;
  move: (task: CalendarTask, from: IsoDate, to: IsoDate) => void;
  /** Opens a Schedule block's panel. */
  selectBlock: (block: CalendarBlock) => void;
  /** Month cells draw items as one-line rows. */
  compact?: boolean;
}

/** A Task: a box that ticks it, its text, and a drag handle's worth of the whole row when it can move. */
function TaskItem({ task, date, compact = false, startDrag, endDrag, tick, move }: ItemProps & { task: CalendarTask }) {
  const draggable = canDrag(task);
  // A repeat occurrence stands for a rule: ticking the source line would
  // retire the rule, so it is ticked by committing it to the day instead.
  const tickable = task.kind !== "repeat";
  const keys = (event: KeyboardEvent) => {
    if (!draggable || !event.altKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      move(task, date, addDays(date, event.key === "ArrowLeft" ? -1 : 1));
    }
  };
  return (
    <div
      className="calendar-task"
      data-kind={task.kind}
      data-done={task.done}
      data-compact={compact}
      draggable={draggable}
      tabIndex={0}
      aria-label={`${task.text}${task.time ? ` at ${task.time}` : ""}${task.done ? ", done" : ""}`}
      onDragStart={(event) => draggable && startDrag(event, task, date)}
      onDragEnd={endDrag}
      onKeyDown={keys}
      title={draggable ? "Drag to another day, or Alt+Left and Alt+Right" : task.kind === "repeat" ? "A repeating Task" : undefined}
    >
      <button
        type="button"
        className="calendar-tick"
        role="checkbox"
        aria-checked={task.done}
        aria-label={`${task.done ? "Untick" : "Tick"} ${task.text}`}
        disabled={!tickable}
        onClick={() => tick(task)}
      >
        {task.done && <Check size={10} aria-hidden="true" />}
      </button>
      <span className="calendar-task-text">{task.text}</span>
      {task.kind === "repeat" && <span className="calendar-repeat" aria-label="repeats">repeat</span>}
    </div>
  );
}

function sessionLabel(session: CalendarSession): string {
  return `${session.preset ?? "Focus"} ${session.start} to ${session.end}${session.reason === "completed" ? "" : `, ${session.reason}`}`;
}

function blockLabel(block: CalendarBlock): string {
  return `${block.title} ${block.start} to ${block.end}${block.overnight ? " (overnight)" : ""}`;
}

/** Something with a start and an end: a timed Task marker, a Session, or a Schedule block. */
function TimedItem({ entry, date, compact = false, ...rest }: ItemProps & { entry: PlacedEntry }) {
  const { source } = entry;
  if (source.kind === "task") {
    const task = source.task;
    if (compact) return <TaskItem task={task} date={date} compact {...rest} />;
    return (
      <div className="calendar-placed" style={place(entry)}>
        <TaskItem task={task} date={date} {...rest} />
      </div>
    );
  }
  const label = source.kind === "session" ? sessionLabel(source.session) : blockLabel(source.block);
  const warning = source.kind === "block" && source.block.warning;
  const block = source.kind === "block" ? source.block : undefined;
  const open = block ? () => rest.selectBlock(block) : undefined;
  const inner = (
    <div
      className="calendar-span"
      data-kind={source.kind}
      data-warning={warning}
      data-compact={compact}
      aria-label={label}
      tabIndex={0}
      role={open ? "button" : undefined}
      onClick={open}
      onKeyDown={open && ((event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open();
      })}
      title={warning ? "This block overlaps another or has a problem" : label}
    >
      {warning && <AlertTriangle size={11} aria-hidden="true" />}
      <span>{source.kind === "session" ? (source.session.preset ?? "Focus") : source.block.title}</span>
      <span className="calendar-span-time">{fromMinutes(entry.start)}</span>
    </div>
  );
  if (compact) return inner;
  return (
    <div className="calendar-placed" style={place(entry)}>
      {inner}
    </div>
  );
}

/** Absolute position of a placed entry in its day column. */
function place(entry: PlacedEntry): CSSProperties {
  return {
    top: entry.start * PX_PER_MINUTE,
    height: Math.max(MIN_MARKER_PX, Math.min(DAY_MINUTES, entry.end - entry.start) * PX_PER_MINUTE),
    left: `${(entry.lane / entry.lanes) * 100}%`,
    width: `${100 / entry.lanes}%`,
  };
}

// ---------------------------------------------------------------- composer

/** The inline form that adds a Task or a Schedule block on a day. */
function CalendarComposer({
  initial,
  realm,
  today,
  onCancel,
  onSaveTask,
  onSaveBlock,
}: {
  initial: Composer;
  realm: string;
  today: IsoDate;
  onCancel: () => void;
  onSaveTask: (text: string) => Promise<unknown>;
  onSaveBlock: (payload: Record<string, string>) => Promise<unknown>;
}) {
  const id = useId();
  const [kind, setKind] = useState<"task" | "block">("task");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [length, setLength] = useState("");
  const [end, setEnd] = useState(initial.time === "" ? "" : endAfter(initial.time));
  const [repeat, setRepeat] = useState<RepeatChoice>(() => emptyChoice());
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => titleRef.current?.focus(), []);

  const submit = async () => {
    setProblem(undefined);
    // The form's own Date is the planned day, or where a repeat starts, so the
    // picker's date field is hidden and its choice takes the form's date.
    const chosen = repeatWrite({ ...repeat, date });
    if (!chosen.ok) return setProblem(chosen.message);
    if (kind === "task") {
      const minutes = length.trim() === "" ? null : Number(length);
      if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
        setProblem("A length is a whole number of minutes, 1 to 1440");
        return;
      }
      const text = taskText({ title, date, time, durationMinutes: time === "" ? null : minutes, repeat: chosen.write });
      if (text === undefined) return setProblem("Give the Task a title");
      setBusy(true);
      await onSaveTask(text);
    } else {
      const draft = { title, date, start: time, end };
      const reason = blockProblem(draft);
      if (reason) return setProblem(reason);
      setBusy(true);
      await onSaveBlock(blockPayload(draft, realm === "Core" ? null : realm, chosen.write));
    }
    setBusy(false);
  };

  return (
    <form
      className="calendar-composer"
      aria-label="Add to the calendar"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
    >
      <div className="calendar-composer-kind" role="group" aria-label="What to add">
        <button type="button" aria-pressed={kind === "task"} onClick={() => setKind("task")}>Task</button>
        <button type="button" aria-pressed={kind === "block"} onClick={() => setKind("block")}>Schedule block</button>
      </div>
      <label htmlFor={`${id}-title`}>Title</label>
      <input id={`${id}-title`} ref={titleRef} value={title} onChange={(event) => setTitle(event.target.value)} />
      <label htmlFor={`${id}-date`}>Date</label>
      <input id={`${id}-date`} type="date" value={date} onChange={(event) => event.target.value && setDate(event.target.value)} />
      <label htmlFor={`${id}-time`}>{kind === "task" ? "Time" : "Start"}</label>
      <input id={`${id}-time`} type="time" value={time} onChange={(event) => setTime(event.target.value)} />
      {kind === "task" ? (
        <>
          <label htmlFor={`${id}-length`}>Minutes</label>
          <input id={`${id}-length`} inputMode="numeric" value={length} placeholder="optional" disabled={time === ""} onChange={(event) => setLength(event.target.value)} />
        </>
      ) : (
        <>
          <label htmlFor={`${id}-end`}>End</label>
          <input id={`${id}-end`} type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
        </>
      )}
      <div className="calendar-recurrence-slot" data-slot="recurrence">
        <RecurrencePicker choice={{ ...repeat, date }} onChange={(next) => setRepeat(next)} today={today} hideDate />
      </div>
      {problem && <p className="calendar-error" role="alert">{problem}</p>}
      <div className="calendar-composer-actions">
        <button type="submit" disabled={busy}>Add</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

