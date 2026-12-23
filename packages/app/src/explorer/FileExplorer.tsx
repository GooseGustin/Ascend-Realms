import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Pencil,
  FilePlus,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  History,
  Inbox,
  Lock,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  User,
  X,
} from "lucide-react";
import { isPrivatePath } from "./privatePaths";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { RelocateMode } from "./DestinationPicker";
import { folderIsOpen, foldersToReveal, type FolderChoices } from "./folderState";
import { treeKeyMove } from "./treeKeys";

/**
 * The file explorer, ported from the AI Studio prototype (ADR-0027).
 *
 * The prototype carried `isDaily`, `isSession` and `isInbox` flags on every
 * file; here the path is authoritative (ADR-0021), so everything below is
 * derived from it. That is the one structural change — the tree, the
 * collapsible Core groups and the hover actions are its shape.
 *
 * In a Markdown vault a folder exists because a note is in it, so "New folder"
 * asks for the folder's first note as well (see `NewItemDialog`); the explorer
 * only says *where*, and App.tsx opens the dialog.
 *
 * The tree is an ARIA tree with one tab stop: Tab lands on the open note's row
 * (or the first row), and the arrow keys move from there — see `treeKeys.ts`.
 * Each row's hover actions are reachable by Tab from that row only, so tabbing
 * past the explorer is one keystroke, not one per note.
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
 * Rename, Move and Copy, behind a ⋯. The menu was dropped in P3 because without a move
 * route its only entries duplicated the two buttons beside it; now that the
 * Service has one, it carries what cannot be a button on every row.
 */
function Overflow({
  target,
  onRename,
  onRelocate,
  onDelete,
}: {
  target: string;
  onRename: (source: string) => void;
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
        aria-label={`More actions for ${target.split("/").pop()}`}
        aria-haspopup="menu"
        aria-expanded={open}
        type="button"
        className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
      >
        <MoreHorizontal className="w-3 h-3" />
      </button>
      {open && (
        <div className="overflow-menu" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onRename(target);
            }}
            type="button"
          >
            <Pencil className="w-3.5 h-3.5" /> Rename…
          </button>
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
    .filter(
      (file) =>
        !file.startsWith("Core/Daily/") && !file.startsWith("Core/Sessions/") && !file.startsWith("Core/Reviews/"),
    )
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

/** The small lock that marks a Private entry: kept out of git and away from the Steward. */
function LockBadge({ what }: { what: string }) {
  return (
    <span
      className="private-lock grid place-items-center text-[var(--ink-dim)]"
      role="img"
      aria-label={`${what} is private`}
      title="Private: not committed to git, hidden from the Steward"
    >
      <Lock className="w-3 h-3" aria-hidden="true" />
    </span>
  );
}

function Row({
  icon,
  text,
  active,
  depth,
  level,
  expanded,
  label: accessibleName,
  onClick,
  action,
  badge,
  mono,
}: {
  icon: React.ReactNode;
  text: string;
  active?: boolean;
  depth: number;
  /** The row's depth in the tree, 1-based, for `aria-level`. */
  level: number;
  /** Set for a folder: whether its children are showing. */
  expanded?: boolean;
  /** An accessible name, when the visible text alone would mislead. */
  label?: string;
  onClick: () => void;
  /** Revealed on hover. For buttons. */
  action?: React.ReactNode;
  /** Always visible. For counts. */
  badge?: React.ReactNode;
  mono?: boolean;
}) {
  const name = useRef<HTMLSpanElement>(null);
  /** Where the full name floats, while a truncated name is hovered. */
  const [floating, setFloating] = useState<{ left: number; top: number; height: number } | null>(null);
  // Only a name the sidebar cut short gets the floating label: over a name
  // already shown whole it would be a flicker that says nothing new.
  const showFull = () => {
    const span = name.current;
    if (!span || span.scrollWidth <= span.clientWidth) return;
    const rect = span.getBoundingClientRect();
    setFloating({ left: rect.left, top: rect.top, height: rect.height });
  };
  const hideFull = () => setFloating(null);
  return (
    <div
      data-tree-row
      // 22px a level: at 12px a folder's contents barely stepped in from
      // the folder, so the tree's shape was hard to read.
      style={{ paddingLeft: `${depth * 22}px` }}
      className={`group flex items-center justify-between pr-1 rounded text-[var(--ink)] ${
        active ? "tree-row-active font-semibold" : ""
      }`}
    >
      <button
        onClick={() => {
          hideFull();
          onClick();
        }}
        onMouseEnter={showFull}
        onMouseLeave={hideFull}
        type="button"
        role="treeitem"
        aria-level={level}
        aria-selected={active ?? false}
        {...(expanded === undefined ? {} : { "aria-expanded": expanded })}
        {...(accessibleName ? { "aria-label": accessibleName } : {})}
        className={`flex-1 flex items-center gap-1.5 text-left truncate py-1 px-1.5 cursor-pointer ${mono ? "font-mono" : ""}`}
      >
        {icon}
        <span ref={name} className="truncate">
          {text}
        </span>
      </button>
      {floating && (
        // Fixed, so the sidebar's own scrolling and clipping cannot cut the
        // label short; it sits exactly over the truncated name and lets the
        // pointer through to the row beneath.
        <span
          className={`tree-full-name ${mono ? "font-mono" : ""}`}
          aria-hidden="true"
          style={{ left: floating.left, top: floating.top, minHeight: floating.height }}
        >
          {text}
        </span>
      )}
      {badge && <span className="shrink-0">{badge}</span>}
      {action && (
        <span
          data-tree-actions
          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity shrink-0 flex"
        >
          {action}
        </span>
      )}
    </div>
  );
}

/** The tree's rows in visible order. */
function treeItems(tree: HTMLElement): HTMLElement[] {
  return Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'));
}

/**
 * Makes `current` the tree's single tab stop, and lets Tab reach only that
 * row's actions. Everything else is reached with the arrow keys.
 */
function setRovingFocus(items: HTMLElement[], current: HTMLElement | undefined): void {
  for (const item of items) {
    const index = item === current ? 0 : -1;
    item.tabIndex = index;
    const row = item.closest("[data-tree-row]");
    row
      ?.querySelectorAll<HTMLElement>("[data-tree-actions] button")
      .forEach((button) => (button.tabIndex = index));
  }
}

function Branch({
  node,
  depth,
  selected,
  onSelect,
  onNewNote,
  onNewFolder,
  onRename,
  onRelocate,
  onDelete,
  folders,
  revealed,
  onToggleFolder,
  privatePaths,
}: {
  node: ExplorerNode;
  depth: number;
  selected: string | null;
  onSelect: (path: string) => void;
  onNewNote: (folder: string) => void;
  onNewFolder: (folder: string) => void;
  onRename: (source: string) => void;
  onRelocate: (mode: RelocateMode, source: string) => void;
  onDelete: (source: string) => void;
  /** What the user chose for each folder they toggled. */
  folders: FolderChoices;
  /** The folders holding an open note, which show open unless the user chose otherwise. */
  revealed: ReadonlySet<string>;
  onToggleFolder: (folder: string, open: boolean) => void;
  /** Vault paths marked Private; a path under one of them is private too. */
  privatePaths: readonly string[];
}) {
  const open = folderIsOpen(folders, node.path, revealed);
  const isFolder = node.children.length > 0;

  if (!isFolder) {
    return (
      <Row
        depth={depth}
        level={depth + 1}
        icon={<FileText className="w-3.5 h-3.5 text-[var(--ink-dim)] shrink-0" />}
        text={label(node.name)}
        badge={isPrivatePath(privatePaths, node.path) ? <LockBadge what={label(node.name)} /> : undefined}
        active={selected === node.path}
        onClick={() => onSelect(node.path)}
        action={
          <Overflow
            target={node.path}
            onRename={onRename}
            onRelocate={onRelocate}
            onDelete={onDelete}
          />
        }
      />
    );
  }

  return (
    <div>
      <Row
        depth={depth}
        level={depth + 1}
        expanded={open}
        label={node.name}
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
        badge={isPrivatePath(privatePaths, node.path) ? <LockBadge what={`${node.name}/`} /> : undefined}
        onClick={() => onToggleFolder(node.path, !open)}
        action={
          <>
            <button
              onClick={(event) => {
                event.stopPropagation();
                onNewNote(node.path);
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
                onNewFolder(node.path);
              }}
              title={`New folder in ${node.name}/`}
              aria-label={`New folder in ${node.name}`}
              type="button"
              className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
            <Overflow
              target={node.path}
              onRename={onRename}
              onRelocate={onRelocate}
              onDelete={onDelete}
            />
          </>
        }
      />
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
            onRename={onRename}
            onRelocate={onRelocate}
            onDelete={onDelete}
            folders={folders}
            revealed={revealed}
            onToggleFolder={onToggleFolder}
            privatePaths={privatePaths}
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
        level={1}
        expanded={open}
        label={title}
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
            level={2}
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

/**
 * The workspace header. It names where you are and, beneath it, why: the Realm's
 * `purpose` from `.realm.md`, clamped to two lines. A Realm with no purpose shows
 * none rather than filler — the sentence is the user's to write.
 */
function WorkspaceHeader({
  realm,
  purpose,
  onCollapse,
  isPrivate,
}: {
  realm: string;
  isPrivate: boolean;
  purpose: string | undefined;
  onCollapse: () => void;
}) {
  return (
    <div className="px-3 py-3 border-b border-[var(--realm-hairline)] shrink-0">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold text-[var(--realm-accent-text)] truncate">{realm} Realm</h2>
        {isPrivate && <LockBadge what={`${realm} Realm`} />}
        <button
          type="button"
          onClick={onCollapse}
          className="ml-auto -mr-1 shrink-0 p-1 rounded text-[var(--ink-dim)] hover:text-[var(--ink)] hover:bg-[var(--realm-wash)]"
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
        >
          <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      {purpose && (
        <p className="mt-1.5 text-[11px] leading-snug text-[var(--ink-dim)] line-clamp-2">
          {purpose}
        </p>
      )}
    </div>
  );
}

/**
 * What stays of the sidebar once it is collapsed: a thin strip along the left
 * edge that brings it back when the pointer rests there. The short delay is
 * the point — a cursor sweeping past on its way to the browser's own edge
 * should not throw the explorer open. The strip is also a real button, so a
 * keyboard user who collapsed the sidebar has a way back that hover cannot give.
 */
export function SidebarEdge({ onExpand }: { onExpand: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
  };
  useEffect(() => cancel, []);

  return (
    <button
      type="button"
      className="sidebar-edge"
      aria-label="Expand sidebar"
      title="Expand sidebar"
      onMouseEnter={() => {
        cancel();
        timer.current = setTimeout(onExpand, 180);
      }}
      onMouseLeave={cancel}
      onClick={() => {
        cancel();
        onExpand();
      }}
    >
      <PanelLeftOpen className="sidebar-edge-icon" aria-hidden="true" />
    </button>
  );
}

export function FileExplorer({
  realm,
  purpose,
  onCollapse,
  files,
  selected,
  inboxCount,
  loading,
  onSelect,
  onNewNote,
  onNewFolder,
  onRename,
  onRelocate,
  onDelete,
  folders,
  openNotes,
  onToggleFolder,
  privatePaths = [],
}: {
  realm: string;
  /** Vault paths marked Private (files, folders, Realms); they show a lock. */
  privatePaths?: readonly string[] | undefined;
  /** The user's open/closed choice per folder they toggled; see `folderState.ts`. */
  folders: FolderChoices;
  /** The notes open as tabs, and the selected one: their folders show open by default. */
  openNotes: readonly (string | null)[];
  onToggleFolder: (folder: string, open: boolean) => void;
  purpose?: string | undefined;
  /** Hides the sidebar; `SidebarEdge` brings it back. */
  onCollapse: () => void;
  files: string[];
  selected: string | null;
  inboxCount?: number;
  loading: boolean;
  onSelect: (path: string) => void;
  /** Called when user wants to create a new note in a folder */
  onNewNote: (folder: string) => void;
  /** Called when user wants to create a new folder in a folder */
  onNewFolder: (folder: string) => void;
  /** Called with the vault path of the note or folder the user wants to rename. */
  onRename: (source: string) => void;
  onRelocate: (mode: RelocateMode, source: string) => void;
  onDelete: (source: string) => void;
}) {
  const tree = useMemo(() => buildTree(files, realm), [files, realm]);
  const isCore = realm === "Core";
  const revealed = useMemo(() => foldersToReveal(openNotes), [openNotes]);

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
  // The Review Log (ADR-0034) is a dated log like Sessions, so it is grouped
  // the same way rather than listed among the notes it reviews.
  const reviews = useMemo(
    () =>
      files
        .filter((file) => file.startsWith("Core/Reviews/"))
        .sort()
        .reverse(),
    [files],
  );
  const inbox = isCore ? files.find((file) => file === "Core/Inbox.md") : undefined;
  const standing = useMemo(
    () => (isCore ? STANDING_CONTEXT.filter((entry) => files.includes(`Core/${entry.file}`)) : []),
    [files, isCore],
  );

  const treeRef = useRef<HTMLDivElement>(null);

  // After every render, re-elect the tab stop: rows come and go as folders
  // open and files load, and a row React has just mounted is tabbable by
  // default. The row that has focus keeps it; otherwise the open note's row.
  useEffect(() => {
    const element = treeRef.current;
    if (!element) return;
    const items = treeItems(element);
    const current =
      items.find((item) => item === document.activeElement) ??
      items.find((item) => item.getAttribute("aria-selected") === "true") ??
      items[0];
    setRovingFocus(items, current);
  });

  const onTreeFocus = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.getAttribute("role") !== "treeitem" || !treeRef.current) return;
    setRovingFocus(treeItems(treeRef.current), target);
  };

  const onTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // Keys pressed on a row's action buttons or in its menu are theirs.
    if (target.getAttribute("role") !== "treeitem" || !treeRef.current) return;
    const items = treeItems(treeRef.current);
    const rows = items.map((item) => {
      const expanded = item.getAttribute("aria-expanded");
      return {
        level: Number(item.getAttribute("aria-level") ?? "1"),
        expanded: expanded === null ? undefined : expanded === "true",
      };
    });
    const move = treeKeyMove(rows, items.indexOf(target), event.key);
    if (!move) return;
    event.preventDefault();
    if ("focus" in move) items[move.focus]?.focus();
    else items[move.toggle]?.click();
  };

  return (
    <aside
      className="border-r border-[var(--ink-line)] bg-[var(--page)] flex flex-col min-h-0 text-[13px]"
      aria-label={`${realm} files`}
    >
      <WorkspaceHeader
        realm={realm}
        purpose={purpose}
        onCollapse={onCollapse}
        isPrivate={isPrivatePath(privatePaths, realm)}
      />

      <div
        ref={treeRef}
        role="tree"
        aria-label={`${realm} notes`}
        onKeyDown={onTreeKeyDown}
        onFocus={onTreeFocus}
        className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-0.5"
      >
        {/* The Inbox badge counts what is left to triage, so it is absent at
            zero rather than showing a reassuring 0 nobody needs to read. */}
        {inbox && (
          <>
            <Row
              depth={0}
              level={1}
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
            <div className="h-px bg-[var(--ink-line)] my-1.5" role="separator" />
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
              // Collapsed like Sessions: today's note opens on load anyway, so
              // the list of older days is archive, not something to scroll past.
              startOpen={false}
            />
            <DatedGroup
              title="Sessions"
              icon={<Clock className="w-3.5 h-3.5 text-[var(--ink-dim)] shrink-0" />}
              paths={sessions}
              selected={selected}
              onSelect={onSelect}
              startOpen={false}
            />
            <DatedGroup
              title="Reviews"
              icon={<History className="w-3.5 h-3.5 text-[var(--ink-dim)] shrink-0" />}
              paths={reviews}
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
                level={1}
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
              onRename={onRename}
              onRelocate={onRelocate}
              onDelete={onDelete}
              folders={folders}
              revealed={revealed}
              onToggleFolder={onToggleFolder}
              privatePaths={privatePaths}
            />
          ))
        )}
      </div>

      {/* The Realm's own root has no folder row to carry these actions, so
          they sit at the foot of the tree. */}
      <div className="p-2 flex gap-1.5">
        <button
          onClick={() => onNewNote(realm)}
          type="button"
          className="flex-1 px-3 py-2 rounded-lg text-[var(--ink-dim)] hover:text-[var(--realm-accent-text)] hover:bg-[var(--realm-wash)] cursor-pointer flex items-center gap-2 text-xs"
        >
          <Plus className="w-3.5 h-3.5" />
          New note
        </button>
        <button
          onClick={() => onNewFolder(realm)}
          type="button"
          title={`New folder in ${realm}/`}
          aria-label={`New folder in ${realm}`}
          className="px-3 py-2 rounded-lg text-[var(--ink-dim)] hover:text-[var(--realm-accent-text)] hover:bg-[var(--realm-wash)] cursor-pointer grid place-items-center"
        >
          <FolderPlus className="w-3.5 h-3.5" />
        </button>
      </div>
    </aside>
  );
}