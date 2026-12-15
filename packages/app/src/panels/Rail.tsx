import { useState } from "react";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  ListTree,
  FolderPlus,
  Highlighter,
  Inbox,
  Plus,
  Search,
  Timer,
} from "lucide-react";

/**
 * The rail: a floating cluster at the lower right, not a sidebar — five
 * affordances do not justify reserving a column. It collapses to a tab against
 * the edge and expands on hover, which is the prototype's behaviour (ADR-0027)
 * and better than the always-on cluster it replaces.
 */

export type PanelId = "outline" | "highlights" | "search" | "project" | "triage" | "chat" | "dungeon";

interface RailItem {
  id: PanelId;
  label: string;
  icon: typeof ListTree;
  /** Shown in the tooltip when the thing behind it is not built yet. */
  stage?: string;
}

const ITEMS: RailItem[] = [
  { id: "outline", label: "Outline and backlinks", icon: ListTree },
  { id: "highlights", label: "Highlights and footnotes", icon: Highlighter },
  { id: "search", label: "Search the vault", icon: Search },
  { id: "project", label: "New project", icon: FolderPlus },
  { id: "triage", label: "Triage the inbox", icon: Inbox },
  { id: "chat", label: "The Steward", icon: Bot, stage: "Stage 6" },
  { id: "dungeon", label: "Dungeon", icon: Timer },
];

export function Rail({
  open,
  badge,
  onToggle,
  onOpenCapture,
}: {
  open: PanelId | null;
  badge?: Partial<Record<PanelId, number>>;
  onToggle: (id: PanelId) => void;
  onOpenCapture?: () => void;
}) {
  // With a panel open the rail steps aside rather than floating over it; the
  // panel is the thing being used at that moment.
  const offset = open ? "right-[356px]" : "right-3";
  const [expanded, setExpanded] = useState(false);

  if (!expanded) {
    return (
      <div
        className={`fixed ${open ? "right-[348px]" : "right-0"} bottom-12 z-40`}
        onMouseEnter={() => setExpanded(true)}
      >
        <button
          onClick={() => setExpanded(true)}
          title="Workspace tools"
          aria-label="Open workspace tools"
          type="button"
          className="h-10 pl-2 pr-2.5 rounded-l-xl border-y border-l border-[var(--realm-hairline)] bg-[var(--realm-bg-base)] flex items-center gap-1 cursor-pointer text-[var(--ink-dim)] hover:text-[var(--ink)] hover:pr-3.5 transition-all"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div
      onMouseLeave={() => setExpanded(false)}
      role="toolbar"
      aria-label="Workspace tools"
      className={`fixed ${offset} bottom-6 z-40 flex flex-col items-center gap-1.5 p-1.5 rounded-2xl border border-[var(--realm-hairline)] bg-[var(--realm-bg-base)] shadow-[0_18px_40px_rgb(0_0_0_/_.45)]`}
    >
      <button
        onClick={() => setExpanded(false)}
        title="Minimise"
        aria-label="Minimise workspace tools"
        type="button"
        className="w-8 h-4 rounded grid place-items-center text-[var(--ink-dim)] hover:text-[var(--ink)] cursor-pointer"
      >
        <ChevronRight className="w-3.5 h-3.5" />
      </button>

      {ITEMS.map(({ id, label, icon: Icon, stage }) => {
        const count = badge?.[id] ?? 0;
        return (
          <button
            key={id}
            onClick={() => onToggle(id)}
            title={stage ? `${label} — ${stage}` : label}
            aria-label={label}
            aria-pressed={open === id}
            type="button"
            className={`relative w-9 h-9 rounded-full grid place-items-center cursor-pointer transition-colors ${
              open === id
                ? "bg-[var(--realm-wash-hover)] text-[var(--realm-accent-text)] shadow-[var(--realm-glow)]"
                : "text-[var(--ink-dim)] hover:text-[var(--realm-accent-text)] hover:bg-[var(--realm-wash)]"
            } ${stage ? "opacity-60" : ""}`}
          >
            <Icon className="w-4 h-4" />
            {count > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 text-[var(--realm-accent-text)] font-mono tabular-nums text-[9px] font-bold grid place-items-center">
                {count}
              </span>
            )}
          </button>
        );
      })}

      {onOpenCapture && (
        <button
          onClick={onOpenCapture}
          title="Capture task"
          aria-label="Capture task"
          type="button"
          className="relative w-9 h-9 rounded-full grid place-items-center cursor-pointer transition-colors text-[var(--ink-dim)] hover:text-[var(--realm-accent-text)] hover:bg-[var(--realm-wash)]"
        >
          <Plus className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
