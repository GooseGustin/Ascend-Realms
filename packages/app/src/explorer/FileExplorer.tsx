import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FilePlus,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Inbox,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  User,
} from "lucide-react";
import { InlineNameInput } from "./InlineNameInput";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RelocateMode } from "./DestinationPicker";

/**
 * The file explorer, ported from the AI Studio prototype (ADR-0027).
 *
 * The prototype carried `isDaily`, `isSession` and `isInbox` flags on every
 * file; here the path is authoritative (ADR-0021), so everything below is
 * derived from it. That is the one structural change — the tree, the
 * collapsible Core groups and the hover actions are its shape.
 *
 * There is no "new folder": in a Markdown vault a folder exists because a note
 * is in it, so creating a note at `Projects/thing/notes.md` is what makes the
 * folder. Nor is there "move" — the Service has no route for it yet, and a menu
 * item that does nothing is worse than its absence.
 */

/**
 * The notes the Steward is given before it is given anything else, in the order
 * it would want them. These are the five Core seeds from `bootstrapVault`; the
 * section only lists the ones that are actually on disk, so a vault that predates
 * one of them simply shows fewer rows.
 */
const STANDING_CONTEXT: Array<{ file: string; icon: React.ReactNode }> = [
  {
    file: "Presets.md",
    icon: <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 text-amber-500" />,
  },
  { file: "Profile.md", icon: <User className="w-3.5 h-3.5 shrink-0 text-sky-400" /> },
  { file: "Schedule.md", icon: <Calendar className="w-3.5 h-3.5 shrink-0 text-yellow-500" /> },
  { file: "Goals.md", icon: <Target className="w-3.5 h-3.5 shrink-0 text-emerald-400" /> },
  { file: "Welcome.md", icon: <Sparkles className="w-3.5 h-3.5 shrink-0 text-violet-400" /> },
];

const STANDING_FILES = new Set(STANDING_CONTEXT.map((entry) => `Core/${entry.file}`));

/**
 * Move and Copy, behind a ⋯. The menu was dropped in P3 because without a move
 * route its only entries duplicated the two buttons beside it; now that the
 * Service has one, it carries what cannot be a button on every row.
 */
function Overflow({
  target,
  onRelocate,
  onDelete,
}: {
  target: string;
  onRelocate: (mode: RelocateMode, source: string) => void;
  onDelete: (source: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => {
      if (!holder.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", dismiss);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", dismiss);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (mode: RelocateMode) => {
    setOpen(false);
    onRelocate(mode, target);
  };

  const handleDelete = () => {
    setOpen(false);
    onDelete(target);
  };

  return (
    <span className="overflow" ref={holder}>
      <button
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        title={`More for ${target.split("/").pop()}`}
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        type="button"
        className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
      >
        <MoreHorizontal className="w-3 h-3" />
      </button>
      {open && (
        <div className="overflow-menu" role="menu">
          <button role="menuitem" onClick={() => choose("move")} type="button">
            <FolderInput className="w-3.5 h-3.5" /> Move to…
          </button>
          <button role="menuitem" onClick={() => choose("copy")} type="button">
            <Copy className="w-3.5 h-3.5" /> Copy to…
          </button>
          <hr className="border-[var(--ink-line)] my-0.5" />
          <button
            role="menuitem"
            onClick={handleDelete}
            type="button"
            className="text-red-500 hover:bg-red-500/10"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        </div>
      )}
    </span>
  );
}

export interface ExplorerNode {
  name: string;
  path: string;
  children: ExplorerNode[];
}

function isDotfile(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

function label(name: string): string {
  return name.replace(/\.md$/, "");
}

/** Builds the folder tree for one Realm, minus anything Core shows separately. */
function buildTree(files: string[], realm: string): ExplorerNode[] {
  const root: ExplorerNode = { name: realm, path: realm, children: [] };

  const own = files
    .filter((file) => file.startsWith(`${realm}/`) && !isDotfile(file))
    .filter((file) => !file.startsWith("Core/Daily/") && !file.startsWith("Core/Sessions/"))
    .filter((file) => file !== "Core/Inbox.md")
    .filter((file) => !STANDING_FILES.has(file))
    .sort();

  for (const file of own) {
    let branch = root;
    const parts = file.slice(realm.length + 1).split("/");
    parts.forEach((part, index) => {
      const isLeaf = index === parts.length - 1;
      const path = isLeaf ? file : `${branch.path}/${part}`;
      let node = branch.children.find((child) => child.name === part);
      if (!node) {
        node = { name: part, path, children: [] };
        branch.children.push(node);
      }
      branch = node;
    });
  }

  // Folders before files, each alphabetical — the order a tree is read in.
  const order = (nodes: ExplorerNode[]): ExplorerNode[] =>
    [...nodes]
      .sort((a, b) => {
        const aFolder = a.children.length > 0;
        const bFolder = b.children.length > 0;
        if (aFolder !== bFolder) return aFolder ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((node) => ({ ...node, children: order(node.children) }));

  return order(root.children);
}

function Row({
  icon,
  text,
  active,
  depth,
  onClick,
  action,
  badge,
  mono,
}: {
  icon: React.ReactNode;
  text: string;
  active?: boolean;
  depth: number;
  onClick: () => void;
  /** Revealed on hover. For buttons. */
  action?: React.ReactNode;
  /** Always visible. For counts. */
  badge?: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div
      style={{ paddingLeft: `${depth * 12}px` }}
      className={`group flex items-center justify-between pr-1 rounded transition-colors ${
        active
          ? "bg-[var(--page-2)] font-semibold text-[var(--ink)]"
          : "text-[var(--ink)] hover:bg-[var(--page-2)]"
      }`}
    >
      <button
        onClick={onClick}
        type="button"
        className={`flex-1 flex items-center gap-1.5 text-left truncate py-1 px-1.5 cursor-pointer ${mono ? "font-mono" : ""}`}
      >
        {icon}
        <span className="truncate">{text}</span>
      </button>
      {badge && <span className="shrink-0">{badge}</span>}
      {action && (
        <span className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0 flex">
          {action}
        </span>
      )}
    </div>
  );
}

function Branch({
  node,
  depth,
  selected,
  onSelect,
  onNewNote,
  onNewFolder,
  onRelocate,
  onDelete,
  creatingNoteIn,
  creatingFolderIn,
  handleNoteCreated,
  handleFolderCreated,
  handleCreateCancelled,
}: {
  node: ExplorerNode;
  depth: number;
  selected: string | null;
  onSelect: (path: string) => void;
  onNewNote: (folder: string, name: string) => void;
  onNewFolder: (folder: string, name: string) => void;
  onRelocate: (mode: RelocateMode, source: string) => void;
  onDelete: (source: string) => void;
  creatingNoteIn: string | null;
  creatingFolderIn: string | null;
  handleNoteCreated: (folder: string, name: string) => void;
  handleFolderCreated: (folder: string, name: string) => void;
  handleCreateCancelled: () => void;
}) {
  const [open, setOpen] = useState(true);
  const isFolder = node.children.length > 0;

  if (!isFolder) {
    return (
      <Row
        depth={depth}
        icon={<FileText className="w-3.5 h-3.5 text-[var(--ink-dim)] shrink-0" />}
        text={label(node.name)}
        active={selected === node.path}
        onClick={() => onSelect(node.path)}
        action={<Overflow target={node.path} onRelocate={onRelocate} onDelete={onDelete} />}
      />
    );
  }

  const handleCreateNote = (folder: string) => {
    onNewNote(folder, "");
  };

  const handleCreateFolder = (folder: string) => {
    onNewFolder(folder, "");
  };

  return (
    <div>
      <Row
        depth={depth}
        mono
        icon={
          <>
            {open ? (
              <ChevronDown className="w-3 h-3 text-[var(--ink-dim)] shrink-0" />
            ) : (
              <ChevronRight className="w-3 h-3 text-[var(--ink-dim)] shrink-0" />
            )}
            {open ? (
              <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            ) : (
              <Folder className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            )}
          </>
        }
        text={`${node.name}/`}
        onClick={() => setOpen((value) => !value)}
        action={
          <>
            <button
              onClick={(event) => {
                event.stopPropagation();
                handleCreateNote(node.path);
              }}
              title={`New note in ${node.name}/`}
              aria-label={`New note in ${node.name}`}
              type="button"
              className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
            >
              <FilePlus className="w-3 h-3" />
            </button>
            <button
              onClick={(event) => {
                event.stopPropagation();
                handleCreateFolder(node.path);
              }}
              title={`New folder in ${node.name}/`}
              aria-label={`New folder in ${node.name}`}
              type="button"
              className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
            <Overflow target={node.path} onRelocate={onRelocate} onDelete={onDelete} />
          </>
        }
      />
      {creatingNoteIn === node.path && (
        <CreatingInput
          folder={node.path}
          mode="note"
          onSubmit={handleNoteCreated}
          onCancel={handleCreateCancelled}
        />
      )}
      {creatingFolderIn === node.path && (
        <CreatingInput
          folder={node.path}
          mode="folder"
          onSubmit={handleFolderCreated}
          onCancel={handleCreateCancelled}
        />
      )}
      {open &&
        node.children.map((child) => (
          <Branch
            key={child.path}
            node={child}
            depth={depth + 1}
            selected={selected}
            onSelect={onSelect}
            onNewNote={onNewNote}
            onNewFolder={onNewFolder}
            onRelocate={onRelocate}
            onDelete={onDelete}
            creatingNoteIn={creatingNoteIn}
            creatingFolderIn={creatingFolderIn}
            handleNoteCreated={handleNoteCreated}
            handleFolderCreated={handleFolderCreated}
            handleCreateCancelled={handleCreateCancelled}
          />
        ))}
    </div>
  );
}

function DatedGroup({
  title,
  icon,
  paths,
  selected,
  onSelect,
  startOpen,
}: {
  title: string;
  icon: React.ReactNode;
  paths: string[];
  selected: string | null;
  onSelect: (path: string) => void;
  startOpen: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  if (paths.length === 0) return null;

  return (
    <div>
      <Row
        depth={0}
        mono
        icon={
          <>
            {open ? (
              <ChevronDown className="w-3 h-3 text-[var(--ink-dim)] shrink-0" />
            ) : (
              <ChevronRight className="w-3 h-3 text-[var(--ink-dim)] shrink-0" />
            )}
            {icon}
          </>
        }
        text={`${title}/`}
        onClick={() => setOpen((value) => !value)}
      />
      {open &&
        paths.map((path) => (
          <Row
            key={path}
            depth={2}
            mono
            icon={null}
            text={label(path.split("/").pop() ?? path)}
            active={selected === path}
            onClick={() => onSelect(path)}
          />
        ))}
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-1.5 pt-3 pb-1 text-[10px] font-semibold tracking-[0.12em] uppercase text-[var(--ink-dim)]">
      {children}
    </div>
  );
}

function CreatingInput({
  folder,
  mode,
  onSubmit,
  onCancel,
}: {
  folder: string;
  mode: "note" | "folder";
  onSubmit: (folder: string, name: string) => void;
  onCancel: () => void;
}) {
  return (
    <InlineNameInput
      placeholder={mode === "note" ? "Note name" : "Folder name"}
      onSubmit={(name) => onSubmit(folder, name)}
      onCancel={onCancel}
      autoFocus
    />
  );
}

/**
 * The workspace header. It names where you are and, beneath it, why: the Realm's
 * `purpose` from `.realm.md`, clamped to two lines. A Realm with no purpose shows
 * none rather than filler — the sentence is the user's to write.
 */
function WorkspaceHeader({ realm, purpose }: { realm: string; purpose: string | undefined }) {
  return (
    <div className="px-3 py-3 border-b border-[var(--ink-line)] shrink-0">
      <div className="flex items-center gap-2">
        <span className="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-[var(--ink)] truncate">{realm} Workspace</h2>
      </div>
      {purpose && (
        <p className="mt-1.5 text-[11px] leading-snug text-[var(--ink-dim)] line-clamp-2">
          {purpose}
        </p>
      )}
    </div>
  );
}

export function FileExplorer({
  realm,
  purpose,
  files,
  selected,
  inboxCount,
  loading,
  onSelect,
  onNewNote,
  onNewFolder,
  onRelocate,
  onDelete,
}: {
  realm: string;
  purpose?: string | undefined;
  files: string[];
  selected: string | null;
  inboxCount?: number;
  loading: boolean;
  onSelect: (path: string) => void;
  onNewNote: (folder: string, name: string) => void;
  onNewFolder: (folder: string, name: string) => void;
  onRelocate: (mode: RelocateMode, source: string) => void;
  onDelete: (source: string) => void;
}) {
  const tree = useMemo(() => buildTree(files, realm), [files, realm]);
  const isCore = realm === "Core";

  // State for inline new note/folder creation
  const [creatingNoteIn, setCreatingNoteIn] = useState<string | null>(null);
  const [creatingFolderIn, setCreatingFolderIn] = useState<string | null>(null);

  const handleCreateNote = (folder: string) => {
    setCreatingNoteIn(folder);
  };

  const handleCreateFolder = (folder: string) => {
    setCreatingFolderIn(folder);
  };

  const handleNoteCreated = async (folder: string, name: string) => {
    setCreatingNoteIn(null);
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "untitled";
    await onNewNote(folder, `${folder}/${slug}.md`);
  };

  const handleFolderCreated = async (folder: string, name: string) => {
    setCreatingFolderIn(null);
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "untitled";
    await onNewFolder(folder, `${folder}/${slug}/index.md`);
  };

  const handleCreateCancelled = () => {
    setCreatingNoteIn(null);
    setCreatingFolderIn(null);
  };

  // Newest first: yesterday's note matters more than one from March.
  const daily = useMemo(
    () =>
      files
        .filter((file) => file.startsWith("Core/Daily/"))
        .sort()
        .reverse(),
    [files],
  );
  const sessions = useMemo(
    () =>
      files
        .filter((file) => file.startsWith("Core/Sessions/"))
        .sort()
        .reverse(),
    [files],
  );
  const inbox = isCore ? files.find((file) => file === "Core/Inbox.md") : undefined;
  const standing = useMemo(
    () => (isCore ? STANDING_CONTEXT.filter((entry) => files.includes(`Core/${entry.file}`)) : []),
    [files, isCore],
  );

  return (
    <aside className="border-r border-[var(--ink-line)] bg-[var(--page)] flex flex-col min-h-0 text-[13px]">
      <WorkspaceHeader realm={realm} purpose={purpose} />

      <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-0.5">
        {/* The Inbox badge counts what is left to triage, so it is absent at
            zero rather than showing a reassuring 0 nobody needs to read. */}
        {inbox && (
          <>
            <Row
              depth={0}
              icon={<Inbox className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
              text="Inbox.md"
              active={selected === inbox}
              onClick={() => onSelect(inbox)}
              badge={
                inboxCount ? (
                  <span className="inbox-count" title={`${inboxCount} untriaged`}>
                    {inboxCount}
                  </span>
                ) : undefined
              }
            />
            <div className="h-px bg-[var(--ink-line)] my-1.5" />
          </>
        )}

        {isCore && (
          <>
            <DatedGroup
              title="Daily"
              icon={<Calendar className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
              paths={daily}
              selected={selected}
              onSelect={onSelect}
              startOpen
            />
            <DatedGroup
              title="Sessions"
              icon={<Clock className="w-3.5 h-3.5 text-[var(--ink-dim)] shrink-0" />}
              paths={sessions}
              selected={selected}
              onSelect={onSelect}
              startOpen={false}
            />
          </>
        )}

        {standing.length > 0 && (
          <>
            <SectionLabel>Standing context</SectionLabel>
            {standing.map((entry) => (
              <Row
                key={entry.file}
                depth={0}
                icon={entry.icon}
                text={entry.file}
                active={selected === `Core/${entry.file}`}
                onClick={() => onSelect(`Core/${entry.file}`)}
              />
            ))}
          </>
        )}

        {loading ? (
          <p className="text-xs text-[var(--ink-dim)] px-2 py-3">Loading…</p>
        ) : (
          tree.map((node) => (
            <Branch
              key={node.path}
              node={node}
              depth={0}
              selected={selected}
              onSelect={onSelect}
              onNewNote={onNewNote}
              onNewFolder={onNewFolder}
              onRelocate={onRelocate}
              onDelete={onDelete}
              creatingNoteIn={creatingNoteIn}
              creatingFolderIn={creatingFolderIn}
              handleNoteCreated={handleNoteCreated}
              handleFolderCreated={handleFolderCreated}
              handleCreateCancelled={handleCreateCancelled}
            />
          ))
        )}
      </div>

      <button
        onClick={() => handleCreateNote(realm)}
        type="button"
        className="m-2 mt-0 px-3 py-2 rounded-lg border border-dashed border-[var(--ink-line)] text-[var(--ink-dim)] hover:text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer flex items-center gap-2 text-xs"
      >
        <Plus className="w-3.5 h-3.5" />
        New note
      </button>
    </aside>
  );
}
