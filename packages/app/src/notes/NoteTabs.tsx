import {
  Calendar,
  ChevronDown,
  ChevronRight,
  FileText,
  Inbox,
  Pin,
  Plus,
  Sparkles,
  Target,
  X,
} from "lucide-react";
import type { SaveState } from "../App";

/**
 * The Notes widget's header and status row, which the screenshots make one
 * thing: tabs across the top, then a thin row carrying the note's path on the
 * left and its measurements and view toggle on the right.
 *
 * This is the widget's header rather than something inside it — see `Widget`'s
 * `head` prop in layout.tsx.
 */

export type NoteView = "preview" | "raw";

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

function tabLabel(path: string, title: string): string {
  const file = path.split("/").pop()?.replace(/\.md$/, "") ?? path;
  // A Daily Note is named by its date, so the date leads and the title follows;
  // for anything else the title is the only useful thing in the space available.
  if (path.startsWith("Core/Daily/")) return title && title !== file ? `${file} — ${title}` : file;
  return title || file;
}

function Tab({
  path,
  title,
  active,
  pinned,
  onSelect,
  onClose,
}: {
  path: string;
  title: string;
  active: boolean;
  pinned: boolean;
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
        <span className="note-tab-label">{tabLabel(path, title)}</span>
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
  selectedPath,
  title,
  open,
  onSelect,
  onClose,
  onToggle,
  onNew,
}: {
  tabs: string[];
  pins: string[];
  selectedPath: string | null;
  title: string;
  open: boolean;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  onToggle: () => void;
  onNew: () => void;
}) {
  const unpinned = tabs.filter((path) => !pins.includes(path));
  const labelFor = (path: string) => (path === selectedPath ? title : "");

  return (
    <div className="note-tabbar">
      <div className="note-tabs" role="tablist" aria-label="Open notes">
        {pins.map((pin) => (
          <Tab
            key={`pin-${pin}`}
            path={pin}
            title={labelFor(pin)}
            active={selectedPath === pin}
            pinned
            onSelect={() => onSelect(pin)}
            onClose={undefined}
          />
        ))}
        {unpinned.map((path) => (
          <Tab
            key={path}
            path={path}
            title={labelFor(path)}
            active={selectedPath === path}
            pinned={false}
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
};

export function NoteStatus({
  path,
  content,
  saveState,
  view,
  onView,
  onPin,
  pinned,
}: {
  path: string;
  content: string;
  saveState: SaveState;
  view: NoteView;
  onView: (next: NoteView) => void;
  onPin: () => void;
  pinned: boolean;
}) {
  const { lines, words } = measure(content);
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
        <span className={`note-save ${saveState}`}>{SAVE_LABEL[saveState]}</span>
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
        <div className="view-toggle" role="group" aria-label="View">
          <button
            className={view === "preview" ? "active" : ""}
            aria-pressed={view === "preview"}
            onClick={() => onView("preview")}
            type="button"
          >
            Preview
          </button>
          <button
            className={view === "raw" ? "active" : ""}
            aria-pressed={view === "raw"}
            onClick={() => onView("raw")}
            type="button"
          >
            Raw
          </button>
        </div>
      </div>
    </div>
  );
}
