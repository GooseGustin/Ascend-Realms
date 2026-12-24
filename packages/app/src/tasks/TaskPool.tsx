import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Task as SharedTask } from "@ascend/shared";
import { ChevronDown, ChevronRight, ListChecks, Plus, Repeat, Trash2 } from "lucide-react";
import { hasEnded, isRepeating, localDateString, nextOccurrence, weekdayOf } from "@ascend/shared";
import { api } from "../api";
import { RepeatEditor, type RepeatChange } from "./RepeatEditor";

/**
 * The pool's schedule badge for a Task: "planned today" for an `@date` equal
 * to today, "needs a start date" for a repeat with no anchor, "ended" once
 * `@until` has passed, and "next: wed" for a repeat that skips today.
 */
function scheduleLabel(task: SharedTask, today: string): string | undefined {
  const schedule = task.schedule;
  if (!schedule) return undefined;
  if (schedule.plannedDate === today) return "planned today";
  const rule = schedule.rule;
  if (!rule) return undefined;
  if (hasEnded(schedule, today)) return `ended ${rule.until}`;
  if (schedule.needsStart) return "needs a start date";
  const next = nextOccurrence(rule, today);
  if (next === undefined) return "ended";
  return next === today ? undefined : `next: ${weekdayOf(next)}`;
}

/**
 * The Task Pool: every open checklist line in the Realm, grouped by where it
 * lives, with the one action that matters — committing a line to today's Daily
 * Note (ADR-0008).
 *
 * There is no Task table. These rows are Markdown lines the indexer found, so
 * everything here is derived from `path` and `indent` rather than stored.
 */

/**
 * A Realm's own `Tasks.md` is the Realm's master list and is named as such;
 * anything under `Projects/` is named by its project.
 */
function groupOf(task: SharedTask, realm: string): string {
  const parts = task.path.split("/");
  if (parts[1] === "Projects" && parts[2]) return parts[2];
  if (parts[1] === "Tasks.md") return "Realm master tasks";
  return parts.slice(1).join("/").replace(/\.md$/, "") || realm;
}

function PoolTask({
  task,
  committedToday,
  onCommit,
  onToggle,
  onRemove,
  onRepeat,
}: {
  task: SharedTask;
  /** A copy with this block id is in today's Daily Note. */
  committedToday: boolean;
  onCommit: (task: SharedTask) => void;
  onToggle: (task: SharedTask, done: boolean) => void;
  onRemove: (task: SharedTask) => void;
  onRepeat?: ((task: SharedTask, change: RepeatChange) => void) | undefined;
}) {
  const [committed, setCommitted] = useState(false);
  const [editing, setEditing] = useState(false);

  // The commit is a write to another file, so the row says so for a moment
  // rather than appearing to do nothing.
  useEffect(() => {
    if (!committed) return;
    const timer = window.setTimeout(() => setCommitted(false), 1500);
    return () => window.clearTimeout(timer);
  }, [committed]);

  return (
    <>
    <div
      className={`pool-task ${task.done ? "done" : ""}`}
      style={task.indent > 0 ? { marginLeft: `${task.indent * 9}px` } : undefined}
    >
      <button
        className={`check-button ${task.done ? "checked" : ""}`}
        onClick={() => onToggle(task, !task.done)}
        aria-label={task.done ? "Reopen" : "Complete"}
        type="button"
      />
      <span className="pool-text">{task.text}</span>
      {scheduleLabel(task, localDateString()) && (
        <span className="badge">{scheduleLabel(task, localDateString())}</span>
      )}
      {task.carried !== undefined && (
        <span className="badge" title={`Carried ${task.carried}×`}>
          ×{task.carried}
        </span>
      )}
      {/* A committed line is badged, never hidden: a repeating task stays
          committable (a second session is a second Daily line), and an
          ordinary one is still the place to tick it from. */}
      {committedToday && (
        <span
          className="badge"
          title={
            isRepeating(task.text)
              ? "Repeating: already in today's Daily Note, and can be committed again"
              : "Already in today's Daily Note"
          }
        >
          {isRepeating(task.text) && <Repeat className="w-3 h-3 inline -mt-px mr-0.5" />}
          committed today
        </span>
      )}
      <div className="pool-actions">
        <button
          className={`commit-button ${committed ? "flashed" : ""}`}
          onClick={() => {
            onCommit(task);
            setCommitted(true);
          }}
          title="Commit to today's Daily Note"
          type="button"
        >
          {committed ? "Committed" : "→ Commit"}
        </button>
        {onRepeat && (
          <button
            className="pool-repeat"
            onClick={() => setEditing((value) => !value)}
            aria-expanded={editing}
            aria-label={`Repeat and planned day for ${task.text}`}
            title="Repeat and planned day"
            type="button"
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          className="pool-remove"
          onClick={() => onRemove(task)}
          aria-label="Delete this line"
          title="Delete this line"
          type="button"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
    {editing && onRepeat && (
      <RepeatEditor
        task={task}
        today={localDateString()}
        onChange={(change) => onRepeat(task, change)}
        onClose={() => setEditing(false)}
      />
    )}
    </>
  );
}

export function PoolHead({
  realm,
  count,
  open,
  flat,
  value,
  endedCount = 0,
  showEnded = false,
  problem,
  onToggleOpen,
  onToggleFlat,
  onToggleEnded,
  onChange,
  onSubmit,
}: {
  realm: string;
  count: number;
  open: boolean;
  flat: boolean;
  value: string;
  /** Tasks whose repeat has ended; the "Ended" filter appears when there are any. */
  endedCount?: number;
  /** The "Ended" filter is on: the pool lists only ended repeats. */
  showEnded?: boolean;
  /** Why the add field refused its input, in a plain sentence. */
  problem?: string | undefined;
  onToggleOpen: () => void;
  onToggleFlat: () => void;
  onToggleEnded?: (() => void) | undefined;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <div className="pool-head">
      <div className="pool-title">
        <ListChecks className="w-4 h-4 text-[var(--accent)] shrink-0" />
        {/* The Realm is already named by the tabs and the sidebar, so the
            title does not repeat it. Like every widget title, it collapses. */}
        <h2>
          <button
            className="widget-title"
            onClick={onToggleOpen}
            aria-expanded={open}
            type="button"
          >
            Task Pool
          </button>
        </h2>
        <span className="pool-count">{count} open</span>
      </div>
      <div className="pool-head-actions">
        {/* DESIGN.md §5: the Pool shows top-level lines by default. The index
            stores the level, so the flat view is a filter, not a second query. */}
        <button
          className={`ghost-button compact ${flat ? "active" : ""}`}
          onClick={onToggleFlat}
          type="button"
          title={flat ? "Hide subtasks" : "Show subtasks"}
          aria-label={flat ? "Hide subtasks" : "Show subtasks"}
        >
          Subtasks
        </button>
        {onToggleEnded && (endedCount > 0 || showEnded) && (
          <button
            className={`ghost-button compact ${showEnded ? "active" : ""}`}
            onClick={onToggleEnded}
            type="button"
            aria-pressed={showEnded}
            title="Repeats that have passed their end date"
          >
            Ended ({endedCount})
          </button>
        )}
        <form className="task-form" onSubmit={onSubmit}>
          <input
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={`Capture a task… (tomorrow, every other tuesday) → ${realm}/Tasks.md`}
            aria-label="New task"
            aria-invalid={problem !== undefined}
          />
          <button className="primary-button compact" type="submit">
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </form>
        <button
          className="collapse"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-label={open ? "Collapse Task Pool" : "Expand Task Pool"}
          title={open ? "Collapse" : "Expand"}
          type="button"
        >
          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
      </div>
      {problem && <p className="pool-problem" role="alert">{problem}</p>}
    </div>
  );
}

export function TaskPoolWidget({
  tasks: allTasks,
  realm,
  flat,
  showEnded = false,
  onCommit,
  onToggle,
  onRemove,
  onRepeat,
  onError,
}: {
  tasks: SharedTask[];
  realm: string;
  flat: boolean;
  /** The "Ended" filter: list only repeats past their `@until`. Off, they are left out. */
  showEnded?: boolean;
  onCommit: (task: SharedTask) => void;
  onToggle: (task: SharedTask, done: boolean) => void;
  onRemove: (task: SharedTask) => void;
  /** Changes a Task's repeat. Without it the pool shows no repeat button. */
  onRepeat?: ((task: SharedTask, change: RepeatChange) => void) | undefined;
  /** Reports a failed read of what was committed today, which would otherwise go quietly blank. */
  onError?: ((caught: unknown) => void) | undefined;
}) {
  // Read through a ref, so an inline callback does not refetch on every render.
  const reportError = useRef(onError);
  reportError.current = onError;
  // An ended repeat leaves the pool and is listed only under "Ended". The line
  // itself is untouched in the vault; editing or deleting its `@until` brings it back.
  const tasks = useMemo(() => {
    const today = localDateString();
    return allTasks.filter((task) => hasEnded(task.schedule, today) === showEnded);
  }, [allTasks, showEnded]);
  const visible = useMemo(
    () => (flat ? tasks : tasks.filter((task) => task.indent === 0)),
    [tasks, flat],
  );

  // "Committed today" is derived from today's Daily Note (ADR-0028), so it is
  // asked for whenever the pool's tasks are reloaded — which every commit does.
  const [committed, setCommitted] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    api
      .committedToday()
      .then((result) => {
        if (live) setCommitted(new Set(result.blockIds));
      })
      .catch((caught: unknown) => {
        if (live) reportError.current?.(caught);
      });
    return () => {
      live = false;
    };
  }, [tasks]);

  // The Realm's own lines come first. In Core the list also carries every
  // other Realm's pool (see `poolTasks` in App.tsx), and each of those becomes
  // a section below, in the order the Realms were fetched.
  const { own, others } = useMemo(() => {
    const byRealm = new Map<string, SharedTask[]>();
    for (const task of visible) {
      const key = task.path.split("/")[0] ?? realm;
      byRealm.set(key, [...(byRealm.get(key) ?? []), task]);
    }
    const ownTasks = byRealm.get(realm) ?? [];
    byRealm.delete(realm);
    return { own: ownTasks, others: [...byRealm.entries()] };
  }, [visible, realm]);

  if (tasks.length === 0) {
    return (
      <div className="muted small">
        {showEnded ? "No repeats have ended." : "No open tasks here yet."}
      </div>
    );
  }
  if (visible.length === 0) {
    return (
      <div className="muted small">
        Only subtasks are open here. Turn on Subtasks to see them.
      </div>
    );
  }

  const groups = (forRealm: string, list: SharedTask[]) => (
    <PoolGroups
      tasks={list}
      realm={forRealm}
      committed={committed}
      onCommit={onCommit}
      onToggle={onToggle}
      onRemove={onRemove}
      onRepeat={onRepeat}
    />
  );

  return (
    <div className="pool">
      {own.length > 0 ? (
        groups(realm, own)
      ) : (
        <div className="muted small">No open tasks in {realm}.</div>
      )}
      {others.map(([other, list]) => (
        <RealmSection key={other} realm={other} count={list.length}>
          {groups(other, list)}
        </RealmSection>
      ))}
    </div>
  );
}

/** One Realm's lines, grouped by the note they live in. */
function PoolGroups({
  tasks,
  realm,
  committed,
  onCommit,
  onToggle,
  onRemove,
  onRepeat,
}: {
  tasks: SharedTask[];
  realm: string;
  committed: ReadonlySet<string>;
  onCommit: (task: SharedTask) => void;
  onToggle: (task: SharedTask, done: boolean) => void;
  onRemove: (task: SharedTask) => void;
  onRepeat?: ((task: SharedTask, change: RepeatChange) => void) | undefined;
}) {
  const groups = useMemo(() => {
    const byGroup = new Map<string, SharedTask[]>();
    for (const task of tasks) {
      const key = groupOf(task, realm);
      byGroup.set(key, [...(byGroup.get(key) ?? []), task]);
    }
    return [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [tasks, realm]);

  return (
    <>
      {groups.map(([group, groupTasks]) => (
        <div key={group} className="pool-group">
          <div className="pool-heading">
            {group} <span className="pool-heading-count">({groupTasks.length})</span>
          </div>
          <div className="pool-items">
            {groupTasks.map((task) => (
              <PoolTask
                key={`${task.path}:${task.line}`}
                task={task}
                committedToday={task.blockId !== undefined && committed.has(task.blockId)}
                onCommit={onCommit}
                onToggle={onToggle}
                onRemove={onRemove}
                onRepeat={onRepeat}
              />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

/**
 * Another Realm's pool, shown under Core's. It collapses on its own so a busy
 * Realm can be folded away without leaving Core.
 */
function RealmSection({
  realm,
  count,
  children,
}: {
  realm: string;
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="pool-realm" aria-label={`${realm} tasks`}>
      <button
        className="pool-realm-heading"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        type="button"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        {realm}
        <span className="pool-heading-count">{count} open</span>
      </button>
      {open && <div className="pool">{children}</div>}
    </section>
  );
}
