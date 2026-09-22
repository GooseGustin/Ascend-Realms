import { useState, type ReactNode } from "react";
import type { Realm as SharedRealm } from "@ascend/shared";

/**
 * The frame: Realm tab bar, file explorer, widget frame, floating rail and the
 * docked Right Panel. See docs/stage1-ui-design.md; the shapes here follow it
 * rather than inventing their own.
 */

export type Span = "full" | "half" | "third";

export interface WidgetConfig {
  id: string;
  open: boolean;
  span: Span;
}

const SPANS: Record<Span, string> = { full: "span 6", half: "span 3", third: "span 2" };

/** Reads the widget list out of a Realm's `.realm.md`, with a usable default. */
export function widgetsFor(realm: SharedRealm | undefined): WidgetConfig[] {
  const declared = realm?.config.widgets;
  if (!Array.isArray(declared)) {
    return [
      { id: "notes", open: true, span: "full" },
      { id: "task-pool", open: true, span: "full" },
    ];
  }
  return declared.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { id, open, span } = entry as Record<string, unknown>;
    if (typeof id !== "string") return [];
    return [{
      id,
      open: open !== false,
      span: span === "half" || span === "third" ? span : "full",
    }];
  });
}

// ------------------------------------------------------------------ tab bar

export function RealmTabs({ realms, selected, onSelect, onCreate }: {
  realms: SharedRealm[];
  selected: string;
  onSelect: (realm: string) => void;
  onCreate: () => void;
}) {
  return (
    <header className="topbar">
      <div className="brand-mark" aria-hidden="true">A</div>
      <nav className="realm-tabs" role="tablist" aria-label="Realms">
        {realms.map((realm) => (
          <button
            key={realm.path}
            role="tab"
            aria-selected={realm.path === selected}
            className={`realm-tab ${realm.path === selected ? "active" : ""} ${realm.name === "Core" ? "core" : ""}`}
            onClick={() => onSelect(realm.path)}
            type="button"
          >
            {realm.name}
          </button>
        ))}
        <button className="realm-add" onClick={onCreate} title="New Realm" aria-label="New Realm" type="button">+</button>
      </nav>
      <div className="topbar-right">
        <button className="icon-button" title="Settings" aria-label="Settings" type="button">⚙</button>
      </div>
    </header>
  );
}

// ------------------------------------------------------------ file explorer

export interface TreeItem {
  name: string;
  path?: string;
  children: TreeItem[];
}

/** `.realm.md` and friends are configuration, not notes, and stay out of the tree. */
export function isDotfileNote(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

export function buildTree(files: string[], realm: string): TreeItem[] {
  const root: TreeItem = { name: realm, children: [] };
  for (const file of files.filter((file) => file.startsWith(`${realm}/`) && !isDotfileNote(file)).sort()) {
    let branch = root;
    const parts = file.slice(realm.length + 1).split("/");
    parts.forEach((part, index) => {
      let item = branch.children.find((child) => child.name === part);
      if (!item) {
        item = { name: part, children: [], ...(index === parts.length - 1 ? { path: file } : {}) };
        branch.children.push(item);
      } else if (index === parts.length - 1) {
        item.path = file;
      }
      branch = item;
    });
  }
  return root.children;
}

/** `Inbox.md` reads as `Inbox`; the extension is noise in a tree of notes. */
function label(name: string): string {
  return name.replace(/\.md$/, "");
}

function Tree({ items, selectedPath, onSelect }: {
  items: TreeItem[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
}) {
  return (
    <div className="tree">
      {items.map((item) => (
        <div key={item.name}>
          {item.path ? (
            <button
              className={`tree-file ${selectedPath === item.path ? "active" : ""}`}
              onClick={() => item.path && onSelect(item.path)}
              type="button"
            >
              <span className="file-dot" aria-hidden="true" />{label(item.name)}
            </button>
          ) : (
            <div className="tree-folder"><span className="folder-dot" aria-hidden="true" />{item.name}</div>
          )}
          {item.children.length > 0 && <Tree items={item.children} selectedPath={selectedPath} onSelect={onSelect} />}
        </div>
      ))}
    </div>
  );
}

export function FileExplorer({ realm, files, selectedPath, onSelect, onNewNote, loading }: {
  realm: string;
  files: string[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onNewNote: () => void;
  loading: boolean;
}) {
  // ADR-0025: one inbox, in Core, fixed at the top of Core's tree so it is
  // never buried. Elsewhere the tree is the Realm's own files and nothing else.
  const inbox = realm === "Core" ? files.find((file) => file === "Core/Inbox.md") : undefined;
  const tree = buildTree(files, realm).filter((item) => item.path !== inbox);

  return (
    <aside className="sidebar">
      {inbox && (
        <button
          className={`tree-file pinned-file ${selectedPath === inbox ? "active" : ""}`}
          onClick={() => onSelect(inbox)}
          type="button"
        >
          <span className="file-dot" aria-hidden="true" />Inbox
        </button>
      )}
      {loading ? (
        <div className="muted small">Loading…</div>
      ) : (
        <Tree items={tree} selectedPath={selectedPath} onSelect={onSelect} />
      )}
      <button className="sidebar-action" onClick={onNewNote} type="button">+ Note</button>
    </aside>
  );
}

// -------------------------------------------------------------- widget frame

export function Widget({ title, span, children, defaultOpen = true, action }: {
  title: string;
  span: Span;
  children: ReactNode;
  defaultOpen?: boolean;
  action?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`widget ${open ? "" : "collapsed"}`} style={{ gridColumn: SPANS[span] }}>
      <div className="widget-head">
        <h2>{title}</h2>
        <div className="widget-head-actions">
          {action}
          <button
            className="collapse"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            title={open ? "Collapse" : "Expand"}
            type="button"
          >
            {open ? "⌄" : "›"}
          </button>
        </div>
      </div>
      {open && <div className="widget-body">{children}</div>}
    </section>
  );
}

// ------------------------------------------------------- rail + right panel

export type PanelId = "preview" | "search" | "project" | "chat" | "dungeon";

const RAIL: { id: PanelId; glyph: string; label: string; stage?: string }[] = [
  { id: "preview", glyph: "▤", label: "Preview" },
  { id: "search", glyph: "⌕", label: "Search" },
  { id: "project", glyph: "◈", label: "New project" },
  { id: "chat", glyph: "✦", label: "Chat", stage: "Stage 6" },
  { id: "dungeon", glyph: "⧗", label: "Dungeon", stage: "Stage 2" },
];

export function Rail({ open, onToggle }: { open: PanelId | null; onToggle: (id: PanelId) => void }) {
  return (
    <div className="rail" role="toolbar" aria-label="Panels">
      {RAIL.map((item) => (
        <button
          key={item.id}
          className={`rail-button ${item.id} ${open === item.id ? "active" : ""}`}
          onClick={() => onToggle(item.id)}
          title={item.stage ? `${item.label} — ${item.stage}` : item.label}
          aria-label={item.label}
          aria-pressed={open === item.id}
          type="button"
        >
          {item.glyph}
        </button>
      ))}
    </div>
  );
}

export function RightPanel({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside className="right-panel" aria-label={title}>
      <div className="panel-head">
        <h2>{title}</h2>
        <button className="collapse" onClick={onClose} title="Close" aria-label="Close panel" type="button">×</button>
      </div>
      <div className="panel-body">{children}</div>
    </aside>
  );
}
