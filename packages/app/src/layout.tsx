import { useState, type CSSProperties, type ReactNode } from "react";
import type { Realm as SharedRealm } from "@ascend/shared";

/**
 * The frame: Realm tab bar, file explorer, widget frame, floating rail and the
 * docked Right Panel. See docs/stage1-ui-design.md; the shapes here follow it
 * rather than inventing their own.
 */

export type Span = "full" | "half" | "third";

/** `.realm.md` and friends are configuration, not notes. */
export function isDotfileNote(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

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
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">A</div>
        <span className="brand-name">Ascend</span>
      </div>
      <nav className="realm-tabs" role="tablist" aria-label="Realms">
        {realms.map((realm, index) => {
          const view = realm.config.view as { accent?: string } | undefined;
          const accent = typeof view?.accent === "string" ? view.accent : undefined;
          const active = realm.path === selected;
          // Each tab wears its own Realm's accent, not the active one's, so the
          // bar reads as a row of places rather than a row of buttons.
          return (
            <button
              key={realm.path}
              role="tab"
              aria-selected={active}
              className={`realm-tab ${active ? "active" : ""}`}
              style={active && accent
                ? { borderColor: accent, backgroundColor: `${accent}22`, ...({ "--accent": accent } as CSSProperties) }
                : accent ? ({ "--accent": accent } as CSSProperties) : undefined}
              onClick={() => onSelect(realm.path)}
              type="button"
            >
              <span className="realm-dot" aria-hidden="true" />
              <span>{realm.name}</span>
              <span className="realm-number">{String(index + 1).padStart(2, "0")}</span>
            </button>
          );
        })}
        <button className="realm-add" onClick={onCreate} title="New Realm" aria-label="New Realm" type="button">+</button>
      </nav>
      <div className="topbar-right">
        <button className="icon-button" title="Settings" aria-label="Settings" type="button">⚙</button>
      </div>
    </header>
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
