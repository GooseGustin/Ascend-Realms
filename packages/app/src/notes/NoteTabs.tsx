import {
  Calendar,
  ChevronDown,
  ChevronRight,
  FileText,
  Inbox,
  Lock,
  LockOpen,
  Pin,
  Plus,
  Sparkles,
  Target,
  X,
} from "lucide-react";
import type { SaveState } from "./noteSession";

/**
 * The Notes widget's header and status row, which the screenshots make one
 * thing: tabs across the top, then a thin row carrying the note's path on the
 * left and its measurements and pin on the right. There is no view toggle:
 * every note opens in the editor, whose live preview is the only rendering.
 *
 * This is the widget's header rather than something inside it — see `Widget`'s
 * `head` prop in layout.tsx.
 */

const ICON = "w-3.5 h-3.5 shrink-0";

/**
 * A tab's icon says what kind of note it is before its truncated title can.
 * The kind comes from the path, which is authoritative (ADR-0021).
 */
function iconFor(path: string) {
  if (path.startsWith("Core/Daily/")) return <Calendar className={`${ICON} text-amber-500`} />;
  if (path === "Core/Inbox.md") return <Inbox className={`${ICON} text-amber-500`} />;
  if (path === "Core/Welcome.md") return <Sparkles className={`${ICON} text-violet-400`} />;
  if (path === "Core/Goals.md") return <Target className={`${ICON} text-emerald-400`} />;
  if (path.endsWith("/index.md")) return <FileText className={`${ICON} text-sky-400`} />;
  return <FileText className={`${ICON} text-[var(--text-dim)]`} />;
}

/**
 * A tab is named by its file, not by the note's first heading: the heading
 * changes as the user types and only the open note would carry one, so tabs
 * would be labelled inconsistently. The full path is the tooltip.
 */
function tabLabel(path: string): string {
  return path.split("/").pop()?.replace(/\.md$/, "") ?? path;
}

function Tab({
  path,
  active,
  pinned,
  locked,
  onSelect,
  onClose,
}: {
  path: string;
  active: boolean;
  pinned: boolean;
  locked: boolean;
  onSelect: () => void;
  onClose: (() => void) | undefined;
}) {
  return (
    <span className={`note-tab ${active ? "active" : ""} ${pinned ? "pinned" : ""}`}>
      <button
        role="tab"
        aria-selected={active}
        onClick={onSelect}
        title={path}
        type="button"
        className="note-tab-main"
      >
        {iconFor(path)}
        <span className="note-tab-label">{tabLabel(path)}</span>
        {locked && <Lock className="w-3 h-3 shrink-0 note-lock-mark" aria-label="Locked" role="img" />}
      </button>
      {pinned ? (
        <Pin className="w-3 h-3 shrink-0 text-[var(--accent)]" aria-label="Pinned" />
      ) : (
        onClose && (
          <button
            className="tab-close"
            onClick={onClose}
            aria-label={`Close ${path}`}
            type="button"
          >
            <X className="w-3 h-3" />
          </button>
        )
      )}
    </span>
  );
}

export function NoteTabs({
  tabs,
  pins,
  locked = {},
  selectedPath,
  open,
  onSelect,
  onClose,
  onToggle,
  onNew,
}: {
  tabs: string[];
  pins: string[];
  /** The notes locked read-only, which a tab marks with a small lock. */
  locked?: Record<string, true>;
  selectedPath: string | null;
  open: boolean;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  onToggle: () => void;
  onNew: () => void;
}) {
  const unpinned = tabs.filter((path) => !pins.includes(path));

  return (
    <div className="note-tabbar">
      <div className="note-tabs" role="tablist" aria-label="Open notes">
        {pins.map((pin) => (
          <Tab
            key={`pin-${pin}`}
            path={pin}
            active={selectedPath === pin}
            pinned
            locked={locked[pin] === true}
            onSelect={() => onSelect(pin)}
            onClose={undefined}
          />
        ))}
        {unpinned.map((path) => (
          <Tab
            key={path}
            path={path}
            active={selectedPath === path}
            pinned={false}
            locked={locked[path] === true}
            onSelect={() => onSelect(path)}
            onClose={() => onClose(path)}
          />
        ))}
        <button
          className="note-tab-add"
          onClick={onNew}
          title="New note"
          aria-label="New note"
          type="button"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
      <button
        className="collapse"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={open ? "Collapse notes" : "Expand notes"}
        title={open ? "Collapse" : "Expand"}
        type="button"
      >
        {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
      </button>
    </div>
  );
}

/** Lines and words as the status row counts them: the note as the user sees it. */
export function measure(content: string): { lines: number; words: number } {
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, "");
  return {
    lines: body === "" ? 0 : body.split(/\r?\n/).length,
    words: body.split(/\s+/).filter(Boolean).length,
  };
}

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Saved",
  saving: "Saving…",
  unsaved: "Unsaved",
  conflict: "Changed on disk",
};

export function NoteStatus({
  path,
  content,
  saveState,
  onPin,
  pinned,
  locked = false,
  onToggleLock,
}: {
  path: string;
  content: string;
  saveState: SaveState;
  onPin: () => void;
  pinned: boolean;
  /** Whether this note is locked read-only in the editor. */
  locked?: boolean;
  /** Locks or unlocks this note; the button is left out without it. */
  onToggleLock?: (() => void) | undefined;
}) {
  const { lines, words } = measure(content);
  // A locked note that is settled says "Locked". One with something to say
  // (unsaved, saving, changed on disk) still says that: a lock must never
  // hide a save problem.
  const status = locked && saveState === "saved" ? "Locked" : SAVE_LABEL[saveState];
  return (
    <div className="note-status">
      {/* The full vault path, not the filename: it is what makes a note called
          `index` or `file-1` legible at a glance. */}
      <span className="note-path" title={path}>
        {path}
      </span>
      <div className="note-status-right">
        <span className="note-count">{lines} lines</span>
        <span className="note-count">{words} words</span>
        <span className={`note-save ${locked && saveState === "saved" ? "locked" : saveState}`}>{status}</span>
        {onToggleLock && (
          <button
            className={`text-button ${locked ? "on" : ""}`}
            onClick={onToggleLock}
            type="button"
            title={
              locked
                ? "Unlock this note"
                : "Lock this note (read-only). Only the editor is guarded: tasks, capture and Flashcards can still write to it."
            }
            aria-label={locked ? "Unlock this note" : "Lock this note (read-only)"}
            aria-pressed={locked}
          >
            {locked ? <Lock className="w-3 h-3" /> : <LockOpen className="w-3 h-3" />}
          </button>
        )}
        <button
          className={`text-button ${pinned ? "on" : ""}`}
          onClick={onPin}
          type="button"
          title={pinned ? "Unpin this note" : "Pin this note"}
          aria-label="Pin this note"
          aria-pressed={pinned}
        >
          <Pin className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}
