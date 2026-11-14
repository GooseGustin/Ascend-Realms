import { useMemo } from "react";
import type {
  Note as SharedNote,
  Project as SharedProject,
  Task as SharedTask,
} from "@ascend/shared";
import { Check, Clock, CornerDownRight, Link as LinkIcon, Trash2 } from "lucide-react";
import { NoteEditor } from "./NoteEditor";
import { Properties } from "./notes/Properties";
import { NoteStatus, type NoteView } from "./notes/NoteTabs";
import { renderMarkdown } from "./panels/markdown";
import type { LinkTarget, TaskToggle } from "./decorations";
import type { SaveState } from "./App";

/**
 * The widgets a Stage 1 Realm page is made of. Each is a plain component: the
 * frame, the span and the collapse live in `layout.tsx`, so a widget only has
 * to render its own contents.
 */

// ---------------------------------------------------------------- the note

export function NotesWidget({
  selectedPath,
  note,
  draft,
  saveState,
  view,
  pinned,
  onChange,
  onAction,
  onFollow,
  highlightLine,
  onView,
  onPin,
  emptyAction,
}: {
  selectedPath: string | null;
  note: SharedNote;
  draft: string;
  saveState: SaveState;
  view: NoteView;
  pinned: boolean;
  onChange: (value: string) => void;
  onAction: (change: TaskToggle) => void;
  onFollow: (link: LinkTarget) => void;
  highlightLine: number | undefined;
  onView: (next: NoteView) => void;
  onPin: () => void;
  emptyAction: () => void;
}) {
  // Preview is a read, so it is rebuilt only when the text or the mode changes.
  const preview = useMemo(() => (view === "preview" ? renderMarkdown(draft) : ""), [draft, view]);

  if (!selectedPath) {
    return (
      <div className="empty-state">
        <p>Nothing open. Pick a note on the left, or start a new one.</p>
        <button className="primary-button" onClick={emptyAction} type="button">
          New note
        </button>
      </div>
    );
  }

  return (
    <>
      <NoteStatus
        path={selectedPath}
        content={draft}
        saveState={saveState}
        view={view}
        onView={onView}
        onPin={onPin}
        pinned={pinned}
      />
      <div className="note-paper">
        {view === "raw" ? (
          <>
            {/* In raw view, the editor shows frontmatter directly; Properties only in preview */}
            <NoteEditor
              content={draft}
              onChange={onChange}
              onAction={onAction}
              onFollow={onFollow}
              highlightLine={highlightLine}
              readOnly={false}
            />
          </>
        ) : (
          // The preview is read-only, and `renderMarkdown` escapes everything
          // before adding any markup — the vault holds captured web content too.
          <>
            <Properties content={draft} />
            <div className="note-preview" dangerouslySetInnerHTML={{ __html: preview }} />
          </>
        )}
      </div>
    </>
  );
}

// -------------------------------------------------------------- the projects

export function ProjectsWidget({
  projects,
  onOpen,
}: {
  projects: SharedProject[];
  onOpen: (project: SharedProject) => void;
}) {
  if (projects.length === 0)
    return <div className="muted small">No projects in this Realm yet.</div>;
  return (
    <div className="project-list">
      {projects.map((project) => (
        <button
          key={project.path}
          className="project-row"
          onClick={() => onOpen(project)}
          type="button"
        >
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
export function YesterdayWidget({
  tasks,
  onComplete,
  onCarry,
  onDefer,
  onRemove,
  onCarryAll,
}: {
  tasks: SharedTask[];
  onComplete: (task: SharedTask) => void;
  onCarry: (task: SharedTask) => void;
  onDefer: (task: SharedTask) => void;
  onRemove: (task: SharedTask) => void;
  onCarryAll: () => void;
}) {
  return (
    <div className="review">
      {/* Most mornings every line is carried, and deciding four times in a row
          is the friction that stops the review being done at all. */}
      {tasks.length > 1 && (
        <div className="review-bulk">
          <button className="ghost-button compact" onClick={onCarryAll} type="button">
            Carry all {tasks.length} into today
          </button>
        </div>
      )}
      {tasks.map((task) => (
        <div key={`${task.path}:${task.line}`} className="review-row">
          <span className="review-text">{task.text}</span>
          {task.carried !== undefined && (
            <span className="badge" title={`Carried ${task.carried}×`}>
              ×{task.carried}
            </span>
          )}
          <div className="review-actions">
            <button
              onClick={() => onComplete(task)}
              title="It is done"
              aria-label="Complete"
              type="button"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onCarry(task)}
              title="Carry into today"
              aria-label="Carry"
              type="button"
            >
              <CornerDownRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onDefer(task)}
              title="Moved on from it"
              aria-label="Defer"
              type="button"
            >
              <Clock className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onRemove(task)}
              title="Drop it"
              aria-label="Remove"
              type="button"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------- the backlinks

/**
 * Backlinks, the Universal widget DESIGN.md §(widgets) promises.
 *
 * A link that addressed a block says which, and shows the line it pointed at.
 * "Three notes link here" is far less useful than seeing what each one cited,
 * and it is the whole reason block ids are worth resolving.
 */
export function BacklinksWidget({
  backlinks,
  onSelect,
}: {
  backlinks: { path: string; title: string; blockId?: string; blockText?: string; raw: string }[];
  onSelect: (path: string) => void;
}) {
  if (backlinks.length === 0) {
    return <div className="muted small">Nothing links here yet.</div>;
  }
  return (
    <div className="backlinks">
      {backlinks.map((link) => (
        <button
          key={`${link.path}:${link.raw}`}
          className="backlink"
          onClick={() => onSelect(link.path)}
          type="button"
        >
          <span className="backlink-head">
            <LinkIcon className="w-3 h-3 shrink-0 text-[var(--text-dim)]" />
            <span className="backlink-title">{link.title}</span>
            {link.blockId && <code className="backlink-block">^{link.blockId}</code>}
          </span>
          {link.blockText && <span className="backlink-quote">{link.blockText}</span>}
          <span className="backlink-path">{link.path}</span>
        </button>
      ))}
    </div>
  );
}
