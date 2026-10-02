import { useMemo, type FormEvent } from "react";
import type { Note as SharedNote, Project as SharedProject, Task as SharedTask } from "@ascend/shared";
import { X } from "lucide-react";
import { NoteEditor } from "./NoteEditor";
import { Properties } from "./notes/Properties";
import type { TaskToggle } from "./decorations";

/**
 * The widgets a Stage 1 Realm page is made of. Each is a plain component: the
 * frame, the span and the collapse live in `layout.tsx`, so a widget only has
 * to render its own contents.
 */

// ---------------------------------------------------------------- the note

function breadcrumb(path: string): string | null {
  const parts = path.split("/");
  if (parts.length < 3) return null;
  return parts.slice(1, -1).map((part) => part.replace(/\.md$/, "")).join(" / ");
}

export function NotesWidget({
  tabs, pins, selectedPath, note, draft, onSelect, onClose, onChange, onAction, emptyAction,
}: {
  tabs: string[];
  pins: string[];
  selectedPath: string | null;
  note: SharedNote;
  draft: string;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  onChange: (value: string) => void;
  onAction: (change: TaskToggle) => void;
  emptyAction: () => void;
}) {
  const crumb = selectedPath ? breadcrumb(selectedPath) : null;
  const unpinned = tabs.filter((path) => !pins.includes(path));

  return (
    <>
      <div className="note-tabs" role="tablist">
        {pins.map((pin) => (
          <button
            key={`pin-${pin}`}
            role="tab"
            aria-selected={selectedPath === pin}
            className={`note-tab pinned ${selectedPath === pin ? "active" : ""}`}
            onClick={() => onSelect(pin)}
            title={`${pin} — pinned`}
            type="button"
          >
            {pin.split("/").pop()?.replace(/\.md$/, "")}
          </button>
        ))}
        {unpinned.map((path) => (
          <span key={path} className={`note-tab ${selectedPath === path ? "active" : ""}`}>
            <button role="tab" aria-selected={selectedPath === path} onClick={() => onSelect(path)} title={path} type="button">
              {path.split("/").pop()?.replace(/\.md$/, "")}
            </button>
            <button className="tab-close" onClick={() => onClose(path)} aria-label={`Close ${path}`} type="button">
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
      </div>

      {selectedPath ? (
        <>
          {crumb && <div className="crumb">{crumb} <strong>{note.title}</strong></div>}
          <Properties content={draft} />
          <NoteEditor content={draft} onChange={onChange} onAction={onAction} />
        </>
      ) : (
        <div className="empty-state">
          <p>Nothing open. Pick a note on the left, or start a new one.</p>
          <button className="primary-button" onClick={emptyAction} type="button">New note</button>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------- the task pool

/** In a Realm the Pool groups by project; in Core it groups by Realm. */
function groupOf(task: SharedTask, realm: string): string {
  const parts = task.path.split("/");
  if (realm === "Core") return parts[0] ?? "Core";
  if (parts[1] === "Projects" && parts[2]) return parts[2];
  return parts[0] ?? realm;
}

export function TaskPoolWidget({ tasks, realm, onCommit, onToggle, onRemove }: {
  tasks: SharedTask[];
  realm: string;
  onCommit: (task: SharedTask) => void;
  onToggle: (task: SharedTask, done: boolean) => void;
  onRemove: (task: SharedTask) => void;
}) {
  const groups = useMemo(() => {
    const byGroup = new Map<string, SharedTask[]>();
    for (const task of tasks) {
      const key = groupOf(task, realm);
      byGroup.set(key, [...(byGroup.get(key) ?? []), task]);
    }
    return [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [tasks, realm]);

  if (tasks.length === 0) return <div className="muted small">No open tasks here yet.</div>;

  return (
    <div className="pool">
      {groups.map(([group, groupTasks]) => (
        <div key={group} className="pool-group">
          <div className="pool-heading">{group}</div>
          <div className="pool-items">
            {groupTasks.map((task) => (
              <div key={`${task.path}:${task.line}`} className={`pool-task ${task.done ? "done" : ""}`}>
                <button
                  className={`check-button ${task.done ? "checked" : ""}`}
                  onClick={() => onToggle(task, !task.done)}
                  aria-label={task.done ? "Reopen" : "Complete"}
                  type="button"
                >
                  {task.done ? "✓" : ""}
                </button>
                <button className="pool-text" onClick={() => onCommit(task)} title="Commit to today" type="button">
                  {task.text}
                </button>
                <button className="pool-remove" onClick={() => onRemove(task)} aria-label="Remove" type="button">×</button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// -------------------------------------------------------------- the projects

export function ProjectsWidget({ projects, onOpen }: {
  projects: SharedProject[];
  onOpen: (project: SharedProject) => void;
}) {
  if (projects.length === 0) return <div className="muted small">No projects in this Realm yet.</div>;
  return (
    <div className="project-list">
      {projects.map((project) => (
        <button key={project.path} className="project-row" onClick={() => onOpen(project)} type="button">
          <span>{project.name}</span>
          <span className="badge">{project.task_count}</span>
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------- yesterday's review

/**
 * Lists yesterday's unfinished work with the four things you can do about it:
 * it is done, carry it into today, you moved on from it, or drop it. The
 * widget leaves the page entirely when nothing is pending — an empty review is
 * worse than no review.
 */
export function YesterdayWidget({ tasks, onComplete, onCarry, onDefer, onRemove }: {
  tasks: SharedTask[];
  onComplete: (task: SharedTask) => void;
  onCarry: (task: SharedTask) => void;
  onDefer: (task: SharedTask) => void;
  onRemove: (task: SharedTask) => void;
}) {
  return (
    <div className="review">
      {tasks.map((task) => (
        <div key={`${task.path}:${task.line}`} className="review-row">
          <span className="review-text">{task.text}</span>
          {task.carried !== undefined && <span className="badge">×{task.carried}</span>}
          <div className="review-actions">
            <button onClick={() => onComplete(task)} title="It is done" aria-label="Complete" type="button">✓</button>
            <button onClick={() => onCarry(task)} title="Carry into today" aria-label="Carry" type="button">↷</button>
            <button onClick={() => onDefer(task)} title="Moved on from it" aria-label="Defer" type="button">›</button>
            <button onClick={() => onRemove(task)} title="Drop it" aria-label="Remove" type="button">×</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------ the new-task widget

export function TaskWidget({ value, onChange, onSubmit, destination }: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  destination: string;
}) {
  return (
    <form className="task-form" onSubmit={onSubmit}>
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder="Capture a task…" aria-label="New task" />
      <button className="primary-button compact" type="submit">Add</button>
      <span className="muted small">→ {destination}</span>
    </form>
  );
}
