import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { Task as SharedTask } from "@ascend/shared";
import { ChevronDown, ChevronRight, ListChecks, Plus, Repeat, Trash2 } from "lucide-react";
import { api } from "../api";

/** Mirrors the Service's rule: `#daily` or `#weekly` in the line itself. */
function isRepeating(text: string): boolean {
  return /(^|\s)#(daily|weekly)(\s|$)/.test(text);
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
 * anything under `Projects/` is named by its project. In Core the Pool spans
 * every Realm, so there the Realm is the grouping.
 */
function groupOf(task: SharedTask, realm: string): string {
  const parts = task.path.split("/");
  if (realm === "Core") return parts[0] ?? "Core";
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
}: {
  task: SharedTask;
  /** A copy with this block id is in today's Daily Note. */
  committedToday: boolean;
  onCommit: (task: SharedTask) => void;
  onToggle: (task: SharedTask, done: boolean) => void;
  onRemove: (task: SharedTask) => void;
}) {
  const [committed, setCommitted] = useState(false);

  // The commit is a write to another file, so the row says so for a moment
  // rather than appearing to do nothing.
  useEffect(() => {
    if (!committed) return;
    const timer = window.setTimeout(() => setCommitted(false), 1500);
    return () => window.clearTimeout(timer);
  }, [committed]);

  return (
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
  );
}

export function PoolHead({
  realm,
  count,
  open,
  flat,
  value,
  onToggleOpen,
  onToggleFlat,
  onChange,
  onSubmit,
}: {
  realm: string;
  count: number;
  open: boolean;
  flat: boolean;
  value: string;
  onToggleOpen: () => void;
  onToggleFlat: () => void;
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
          title={flat ? "Show top-level lines only" : "Show subtasks too"}
        >
          {flat ? "All levels" : "Top level"}
        </button>
        <form className="task-form" onSubmit={onSubmit}>
          <input
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={`Capture a task… → ${realm}/Tasks.md`}
            aria-label="New task"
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
    </div>
  );
}

export function TaskPoolWidget({
  tasks,
  realm,
  flat,
  onCommit,
  onToggle,
  onRemove,
}: {
  tasks: SharedTask[];
  realm: string;
  flat: boolean;
  onCommit: (task: SharedTask) => void;
  onToggle: (task: SharedTask, done: boolean) => void;
  onRemove: (task: SharedTask) => void;
}) {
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
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tasks]);

  const groups = useMemo(() => {
    const byGroup = new Map<string, SharedTask[]>();
    for (const task of visible) {
      const key = groupOf(task, realm);
      byGroup.set(key, [...(byGroup.get(key) ?? []), task]);
    }
    return [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [visible, realm]);

  if (tasks.length === 0) return <div className="muted small">No open tasks here yet.</div>;
  if (visible.length === 0) {
    return (
      <div className="muted small">
        Only subtasks are open here. Switch to All levels to see them.
      </div>
    );
  }

  return (
    <div className="pool">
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
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
