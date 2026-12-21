import { useEffect, useRef, useState } from "react";
import type {
  Note as SharedNote,
  Project as SharedProject,
  Task as SharedTask,
} from "@ascend/shared";
import { dailyNotePath, localDateString } from "@ascend/shared";
import { Check, Clock, CornerDownRight, Link as LinkIcon, Trash2 } from "lucide-react";
import { NoteEditor, type PositionReport } from "./NoteEditor";
import type { ReadingPosition } from "./api";
import { relativeLink } from "./media";
import { TagsField, formatProperty, splitNote } from "./notes/Properties";
import { NoteStatus } from "./notes/NoteTabs";
import { NoteProgress } from "./notes/taskProgress";
import type { LinkTarget, TaskToggle } from "./decorations";
import type { Extension } from "@codemirror/state";
import type { SaveState } from "./notes/noteSession";

/**
 * Hook to calculate the available height for the note editor.
 * Measures the viewport and subtracts the space used by topbar, widget header,
 * status row, and other fixed elements.
 */
function useNoteEditorHeight() {
  const [maxHeight, setMaxHeight] = useState(640);
  const editorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const updateHeight = () => {
      if (!editorRef.current) return;
      
      // Get the editor's position relative to viewport
      const rect = editorRef.current.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      
      // Available space from editor top to bottom of viewport
      // Subtract some padding for the bottom of the page
      const available = viewportHeight - rect.top - 32; // 32px bottom padding
      
      // Clamp to reasonable bounds: at least 300px, at most 90vh
      const clamped = Math.max(300, Math.min(available, viewportHeight * 0.9));
      setMaxHeight(Math.floor(clamped));
    };

    // Initial calculation
    updateHeight();
    
    // Recalculate on resize
    window.addEventListener("resize", updateHeight);
    
    // Also recalculate after a short delay to catch layout shifts
    const timer = setTimeout(updateHeight, 100);
    
    return () => {
      window.removeEventListener("resize", updateHeight);
      clearTimeout(timer);
    };
  }, []);

  return { editorRef, maxHeight };
}

/**
 * The widgets a Stage 1 Realm page is made of. Each is a plain component: the
 * frame, the span and the collapse live in `layout.tsx`, so a widget only has
 * to render its own contents.
 */

// ---------------------------------------------------------------- helpers

/**
 * Keys the properties row leaves out: `id` is Ascend's bookkeeping, `tags`
 * has its own field, and `created` is shown under the note.
 */
const HIDDEN_PROPERTIES = new Set(["id", "tags", "created"]);

/** Format ISO date string for display (e.g., "Nov 12, 2026") */
function formatCreatedDate(isoString: string): string {
  try {
    const date = new Date(isoString);
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return isoString;
  }
}

// ---------------------------------------------------------------- the note

export function NotesWidget({
  selectedPath,
  note,
  draft,
  saveState,
  conflict,
  onResolve,
  pinned,
  onChange,
  onTags,
  onAction,
  onFollow,
  highlightLine,
  editorExtensions,
  onStoreImage,
  onPin,
  emptyAction,
  readingPosition,
  locked = false,
  onToggleLock,
  onReadingPosition,
}: {
  /** Whether the open note is locked read-only; the lock is the editor's guard only. */
  locked?: boolean;
  /** Locks or unlocks the open note (the button and Ctrl+Alt+L). */
  onToggleLock?: (() => void) | undefined;
  /** Where the reader left the open note, restored when its editor is built. */
  readingPosition?: ReadingPosition | undefined;
  /** Reports the reader's place in a note, with why (see `NoteEditor`). */
  onReadingPosition?: ((path: string, position: ReadingPosition, why: PositionReport) => void) | undefined;
  selectedPath: string | null;
  note: SharedNote;
  draft: string;
  saveState: SaveState;
  /**
   * The file as it now is, when it changed on disk under typing that could
   * not be merged with it. The editor keeps the typing; the bar above it
   * asks which version to keep.
   */
  conflict?: SharedNote | null | undefined;
  onResolve?: ((choice: "mine" | "theirs") => void) | undefined;
  pinned: boolean;
  onChange: (value: string) => void;
  /** Sets the open note's tags; the Service rewrites its frontmatter. */
  onTags: (tags: string[]) => void;
  onAction: (change: TaskToggle) => void;
  onFollow: (link: LinkTarget) => void;
  highlightLine: number | undefined;
  /** Extensions for the editor, such as the Outline panel's tracker. Read once per editor. */
  editorExtensions?: Extension[] | undefined;
  /** Stores an image (any type) for the open note; returns the stored file's vault path. */
  onStoreImage?: ((notePath: string, image: Blob) => Promise<string>) | undefined;
  onPin: () => void;
  emptyAction: () => void;
}) {
  // Only today's Daily Note schedules Reminders, so only there is a leading
  // time highlighted. Read on every render, so it moves at midnight with the
  // next one rather than needing a timer of its own.
  const reminders = selectedPath === dailyNotePath(localDateString());

  // Calculate available height for the note editor
  const { editorRef, maxHeight } = useNoteEditorHeight();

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

  // Properties and tags come from the Service's parse of the note, never from
  // the draft: the editor never holds the frontmatter, so the two agree.
  const noteProperties = note.properties ?? {};
  // Matched whatever its case, as the row below hides it: a `Created:` key
  // read only as `created` was hidden there and shown nowhere.
  const createdKey = Object.keys(noteProperties).find((key) => key.toLowerCase() === "created");
  const created = createdKey === undefined ? undefined : noteProperties[createdKey];
  const createdDate = typeof created === "string" && created !== "" ? created : undefined;

  // The editor holds the body only; the frontmatter block stays out here and
  // is joined back on every change, so select-all in the note copies the
  // note's text and never its tags or properties. Line numbers cross the
  // boundary in both directions: a ticked line reports an editor line, and
  // the Service counts file lines.
  const { head, body, headLines } = splitNote(draft);
  const properties = Object.entries(noteProperties).filter(
    ([key]) => !HIDDEN_PROPERTIES.has(key.toLowerCase()),
  );
  const editorLine = highlightLine === undefined ? undefined : Math.max(1, highlightLine - headLines);

  return (
    <>
      <NoteStatus
        path={selectedPath}
        content={draft}
        saveState={saveState}
        onPin={onPin}
        pinned={pinned}
        locked={locked}
        onToggleLock={onToggleLock}
      />
      <NoteProgress body={body} head={head} />
      {conflict && onResolve && (
        <div className="note-conflict" role="alert">
          <span>
            This note changed on disk while you were typing, in the same place. Your text is
            still here and has not been saved.
          </span>
          <div className="note-conflict-actions">
            <button className="primary-button" type="button" onClick={() => onResolve("mine")}>
              Keep mine
            </button>
            <button className="ghost-button" type="button" onClick={() => onResolve("theirs")}>
              Use the file on disk
            </button>
          </div>
        </div>
      )}
      <div className="note-paper">
        {/* Every note, Daily included, opens in the editor (#53). Its live
            preview is the only rendering, so there is no second Markdown
            renderer to keep in step with it. */}
        {/* Outside the editor, so select-all in the note never takes the tags.
            Keyed per note, with a key of its own: it is a sibling of the
            editor below, and two siblings sharing a key make React keep stale
            copies of both, leaving the old note on screen. */}
        <TagsField key={`tags:${selectedPath}`} tags={note.tags ?? []} onCommit={onTags} />
        {/* The rest of the frontmatter, read-only and outside the editor.
            Keys of one map are unique, so they key the row safely. */}
        {properties.length > 0 && (
          <div className="note-properties">
            {properties.map(([key, value]) => (
              <span key={key}>
                <span className="note-property-key">{key}</span> {formatProperty(value)}
              </span>
            ))}
          </div>
        )}
        {/* Keyed by path: each note gets its own editor state, so undo can
            never reach back into the note open before it (#39). */}
        <NoteEditor
          key={selectedPath}
          content={body}
          onChange={(next) => onChange(head + next)}
          onAction={(change) =>
            onAction({ ...change, content: head + change.content, line: change.line + headLines })
          }
          onFollow={onFollow}
          highlightLine={editorLine}
          {...(editorExtensions ? { decorations: editorExtensions } : {})}
          locked={locked}
          onToggleLock={onToggleLock}
          maxHeight={maxHeight}
          containerRef={editorRef}
          reminders={reminders}
          notePath={selectedPath}
          restore={readingPosition}
          onPosition={
            onReadingPosition ? (position, why) => onReadingPosition(selectedPath, position, why) : undefined
          }
          onUploadImage={
            onStoreImage
              ? async (file) => {
                  // Linked relative to the note, so Obsidian finds it too.
                  const stored = await onStoreImage(selectedPath, file);
                  return `![](${relativeLink(selectedPath, stored)})`;
                }
              : undefined
          }
        />
      </div>
      {/* Created date at bottom of note widget, outside the note area border */}
      {createdDate && (
        <div className="note-created-date">
          Created {formatCreatedDate(createdDate)}
        </div>
      )}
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
