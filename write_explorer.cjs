const fs = require('fs');

const content = `import {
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
  User,
} from "lucide-react";
import { InlineNameInput } from "./InlineNameInput";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RelocateMode } from "./DestinationPicker";

export type ExplorerNode = {
  name: string;
  path: string;
  children: ExplorerNode[];
};

function isDotfile(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

const STANDING_CONTEXT = [
function Overflow({ target, onRelocate }) {
  const [open, setOpen] = useState(false);
  const holder = useRef(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event) => {
      if (!holder.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", dismiss);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", dismiss);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const choose = (mode) => {
    setOpen(false);
    onRelocate(mode, target);
  };
  return (
    <span className="overflow" ref={holder}>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={"More for " + target.split("/").pop()}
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
        </div>
      )}
    </span>
  );
function WorkspaceHeader({ realm, purpose }) {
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

function Branch({
  node,
  depth,
  selected,
  onSelect,
  onNewNote,
  onNewFolder,
  onRelocate,
  creatingNoteIn,
  creatingFolderIn,
  handleNoteCreated,
  handleFolderCreated,
  handleCreateCancelled,
}) {
  const [open, setOpen] = useState(true);
  const isFolder = node.children.length > 0;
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
}) {
  const tree = useMemo(() => buildTree(files, realm), [files, realm]);
  const isCore = realm === "Core";
  const [creatingNoteIn, setCreatingNoteIn] = useState(null);
  const [creatingFolderIn, setCreatingFolderIn] = useState(null);

  const handleCreateNote = (f) => setCreatingNoteIn(f);
  const handleCreateFolder = (f) => setCreatingFolderIn(f);

  const handleNoteCreated = async (f, n) => {
    setCreatingNoteIn(null);
    const s = n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
    await onNewNote(f, f + "/" + s + ".md");
  };

  const handleFolderCreated = async (f, n) => {
    setCreatingFolderIn(null);
    const s = n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
    await onNewFolder(f, f + "/" + s + "/index.md");
  };

  const handleCreateCancelled = () => {
    setCreatingNoteIn(null);
    setCreatingFolderIn(null);
  };

  const daily = useMemo(
    () => files.filter((f) => f.startsWith("Core/Daily/")).sort().reverse(),
    [files]
  );
  const sessions = useMemo(
    () => files.filter((f) => f.startsWith("Core/Sessions/")).sort().reverse(),
    [files]
  );
  const inbox = isCore ? files.find((f) => f === "Core/Inbox.md") : undefined;
  const standing = useMemo(
    () => (isCore ? STANDING_CONTEXT.filter((e) => files.includes("Core/" + e.file)) : []),
    [files, isCore]
  );

  return (
    <aside className="border-r border-[var(--ink-line)] bg-[var(--page)] flex flex-col min-h-0 text-[13px]">
      <WorkspaceHeader realm={realm} purpose={purpose} />
      <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-0.5">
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
                  <span className="inbox-count" title={inboxCount + " untriaged"}>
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
            {standing.map((e) => (
              <Row
                key={e.file}
                depth={0}
                icon={e.icon}
                text={e.file}
                active={selected === "Core/" + e.file}
                onClick={() => onSelect("Core/" + e.file)}
              />
            ))}
          </>
        )}

        {loading ? (
          <p className="text-xs text-[var(--ink-dim)] px-2 py-3">Loading…</p>
        ) : (
          tree.map((n) => (
            <Branch
              key={n.path}
              node={n}
              depth={0}
              selected={selected}
              onSelect={onSelect}
              onNewNote={onNewNote}
              onNewFolder={onNewFolder}
              onRelocate={onRelocate}
              creatingNoteIn={creatingNoteIn}
              creatingFolderIn={creatingFolderIn}
              handleNoteCreated={handleNoteCreated}
              handleFolderCreated={handleFolderCreated}
              handleCreateCancelled={handleCreateCancelled}
            />
          ))
        )}

        <button
          onClick={() => handleCreateNote(realm)}
          type="button"
          className="m-2 mt-0 px-3 py-2 rounded-lg border border-dashed border-[var(--ink-line)] text-[var(--ink-dim)] hover:text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer flex items-center gap-2 text-xs"
        >
          <Plus className="w-3.5 h-3.5" />
          New note
        </button>
      </div>
    </aside>
  );
}
`;

fs.writeFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/explorer/FileExplorer.tsx', content);
console.log('Done:', content.length);

  if (!isFolder) {
    return (
      <Row
        depth={depth}
        icon={<FileText className="w-3.5 h-3.5 text-[var(--ink-dim)] shrink-0" />}
        text={label(node.name)}
        active={selected === node.path}
        onClick={() => onSelect(node.path)}
        action={<Overflow target={node.path} onRelocate={onRelocate} />}
      />
    );
  }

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
        text={node.name + "/"}
        onClick={() => setOpen((v) => !v)}
        action={
          <>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleCreateNote(node.path);
              }}
              title="New note in " + node.name + "/"
              aria-label="New note in " + node.name
              type="button"
              className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
            >
              <FilePlus className="w-3 h-3" />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleCreateFolder(node.path);
              }}
              title="New folder in " + node.name + "/"
              aria-label="New folder in " + node.name
              type="button"
              className="p-1 rounded text-[var(--ink-dim)] hover:text-[var(--accent)] cursor-pointer"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
            <Overflow target={node.path} onRelocate={onRelocate} />
          </>
        }
      />
      {creatingNoteIn === node.path && (
        <CreatingInput folder={node.path} mode="note" onSubmit={handleNoteCreated} onCancel={handleCreateCancelled} />
      )}
      {creatingFolderIn === node.path && (
        <CreatingInput folder={node.path} mode="folder" onSubmit={handleFolderCreated} onCancel={handleCreateCancelled} />
      )}

      {open &&
        node.children.map((c) => (
          <Branch
            key={c.path}
            node={c}
            depth={depth + 1}
            selected={selected}
            onSelect={onSelect}
            onNewNote={onNewNote}
            onNewFolder={onNewFolder}
            onRelocate={onRelocate}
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
function DatedGroup({ title, icon, paths, selected, onSelect, startOpen }) {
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
        text={title + "/"}
        onClick={() => setOpen((v) => !v)}
      />
      {open &&
        paths.map((p) => (
          <Row
            key={p}
            depth={2}
            mono
            icon={null}
            text={label(p.split("/").pop() ?? p)}
            active={selected === p}
            onClick={() => onSelect(p)}
          />
        ))}
    </div>
  );
}

function SectionLabel({ children }) {
  return (
    <div className="px-1.5 pt-3 pb-1 text-[10px] font-semibold tracking-[0.12em] uppercase text-[var(--ink-dim)]">
      {children}
    </div>
  );
}
}

export function isDotfileNote(path) {
  return path.split("/").some((s) => s.startsWith("."));
}

function label(name) {
  return name.replace(/\\.md$/, "");
}

function buildTree(files, realm) {
  const root = { name: realm, path: realm, children: [] };
  const own = files
    .filter((f) => f.startsWith(realm + "/") && !isDotfileNote(f))
    .filter((f) => !f.startsWith("Core/Daily/") && !f.startsWith("Core/Sessions/"))
    .filter((f) => f !== "Core/Inbox.md")
    .filter((f) => !STANDING_FILES.has(f))
    .sort();
  for (const file of own) {
    let branch = root;
    const parts = file.slice(realm.length + 1).split("/");
    parts.forEach((part, i) => {
      const isLeaf = i === parts.length - 1;
      const path = isLeaf ? file : branch.path + "/" + part;
      let node = branch.children.find((c) => c.name === part);
      if (!node) {
        node = { name: part, path, children: [] };
        branch.children.push(node);
      }
      branch = node;
    });
  }
  const order = (nodes) =>
    [...nodes]
      .sort((a, b) => {
        const af = a.children.length > 0;
        const bf = b.children.length > 0;
        if (af !== bf) return af ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((n) => ({ ...n, children: order(n.children) }));
  return order(root.children);
}

function Row({ icon, text, active, depth, onClick, action, badge, mono }) {
  return (
    <div
      style={{ paddingLeft: depth * 12 + "px" }}
      className={
        "group flex items-center justify-between pr-1 rounded transition-colors " +
        (active ? "bg-[var(--page-2)] font-semibold text-[var(--ink)]" : "text-[var(--ink)] hover:bg-[var(--page-2)]") +
        (mono ? " font-mono" : "")
      }
    >
      <button
        onClick={onClick}
        type="button"
        className="flex-1 flex items-center gap-1.5 text-left truncate py-1 px-1.5 cursor-pointer"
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

function CreatingInput({ folder, mode, onSubmit, onCancel }) {
  return (
    <InlineNameInput
      placeholder={mode === "note" ? "Note name" : "Folder name"}
      onSubmit={(n) => onSubmit(folder, n)}
      onCancel={onCancel}
      autoFocus
    />
  );
}
  { file: "Presets.md", icon: <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 text-amber-500" /> },
  { file: "Profile.md", icon: <User className="w-3.5 h-3.5 shrink-0 text-sky-400" /> },
  { file: "Schedule.md", icon: <Calendar className="w-3.5 h-3.5 shrink-0 text-yellow-500" /> },
  { file: "Goals.md", icon: <Target className="w-3.5 h-3.5 shrink-0 text-emerald-400" /> },
  { file: "Welcome.md", icon: <Sparkles className="w-3.5 h-3.5 shrink-0 text-violet-400" /> },
];

const STANDING_FILES = new Set(STANDING_CONTEXT.map((entry) => "Core/" + entry.file));
`;
