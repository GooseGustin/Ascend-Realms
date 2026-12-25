import type { CSSProperties, ReactNode } from "react";
import { ChevronDown, ChevronRight, GitBranch, Settings } from "lucide-react";
import { WIDGET_SPANS, type Palette, type Realm as SharedRealm, type WidgetEntry, type WidgetSpan } from "@ascend/shared";
import { ExtensionIndicator } from "./ExtensionIndicator";
import { ThemePicker } from "./ThemePicker";

/**
 * The frame: Realm tab bar, file explorer, widget frame, floating rail and the
 * docked Right Panel. See docs/stage1-ui-design.md; the shapes here follow it
 * rather than inventing their own.
 */

export type Span = WidgetSpan;

/** `.realm.md` and friends are configuration, not notes. */
export function isDotfileNote(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

/**
 * One widget on the Realm page, read from a `widgets:` entry (ADR-0035).
 * `id` picks the widget; `key` names this instance, is unique on the page,
 * and is what React and the saved collapse state know it by.
 */
export interface WidgetConfig extends WidgetEntry {
  /** The instance name: the entry's `key:`, or its `id` when it has none. */
  key: string;
  open: boolean;
  span: Span;
  /** A widget option the page reads by id, unchecked: the Calendar's `view:`. */
  view?: unknown;
}

/**
 * A Realm's saved collapse state for one widget, or undefined when none is
 * saved. Realm and widget keys are user text, so only own entries count:
 * `constructor` or `toString` must not read back as a saved state.
 */
function savedCollapse(
  collapsed: Record<string, Record<string, boolean>>,
  realm: string,
  key: string,
): boolean | undefined {
  const widgets = Object.hasOwn(collapsed, realm) ? collapsed[realm] : undefined;
  return widgets !== undefined && Object.hasOwn(widgets, key) ? widgets[key] : undefined;
}

/**
 * Whether a widget shows open: the state the user last left it in on this
 * machine wins, and `open:` from `.realm.md` is only the starting state when
 * nothing is saved (ADR-0035). The key is the widget's instance `key`, which
 * is its `id` for an entry without one, so state saved before instances
 * existed still applies.
 */
export function widgetIsOpen(
  collapsed: Record<string, Record<string, boolean>>,
  realm: string,
  key: string,
  configOpen: boolean,
): boolean {
  const saved = savedCollapse(collapsed, realm, key);
  return saved === undefined ? configOpen : !saved;
}

/** `collapsed` with one widget's saved state set, leaving every other entry as it was. */
export function withWidgetCollapsed(
  collapsed: Record<string, Record<string, boolean>>,
  realm: string,
  key: string,
  isCollapsed: boolean,
): Record<string, Record<string, boolean>> {
  const widgets = Object.hasOwn(collapsed, realm) ? collapsed[realm] : undefined;
  return { ...collapsed, [realm]: { ...widgets, [key]: isCollapsed } };
}

/** How many of the page's six grid columns each span takes. */
const SPAN_COLUMNS: Record<Span, number> = { full: 6, half: 3, third: 2 };

/** The grid columns a span takes: six for `full`, three for `half`, two for `third`. */
export function spanColumns(span: Span): number {
  return SPAN_COLUMNS[span];
}

/** A `span:` value as a span; anything that is not one reads as `full`, as the page shows it. */
export function spanOf(value: unknown): Span {
  return WIDGET_SPANS.includes(value as WidgetSpan) ? (value as WidgetSpan) : "full";
}

/** A non-empty string option, or undefined for anything else. */
function textOption(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * The Layout of a Realm whose `.realm.md` has no `widgets:` block. The page
 * shows it and the Layout editor starts from it, so the first edit writes
 * what the user was already looking at.
 */
export const DEFAULT_LAYOUT: readonly WidgetEntry[] = [{ id: "notes" }, { id: "task-pool" }];

/**
 * One `widgets:` entry as written in `.realm.md`: an id, and every option
 * as given, known or not, so the Layout editor writes back what it read.
 */
export type LayoutEntry = { id: string } & Record<string, unknown>;

/** The instance name an entry goes by: its `key`, or its `id` when it has none. */
export function entryKey(entry: LayoutEntry): string {
  return textOption(entry.key) ?? entry.id;
}

/** A Realm's `widgets:` list as read: what the page shows, and what a save could not write back. */
export interface LayoutRead {
  /** The entries the page shows, in order, each with any unusable `key` removed. */
  entries: LayoutEntry[];
  /**
   * Each part of the list the Service would refuse to write, in words meant
   * for the user: an entry the page skips, or an option of the wrong type.
   * The Layout editor refuses to edit a list with any, because its first
   * save would either drop those entries or be refused.
   */
  problems: string[];
}

/**
 * Reads the widget list out of a Realm's `.realm.md`, with a usable default.
 * The one reader both the Realm page and the Layout editor use, so the
 * editor shows exactly the widgets the page does.
 *
 * Entries that are not maps, or have no id, are skipped. Of two entries
 * sharing a key only the first shows: the second would share its collapse
 * state and its React identity. The Service refuses to write any of these,
 * so only a hand edit can produce one, and each is named in `problems`.
 */
export function readLayout(realm: SharedRealm | undefined): LayoutRead {
  const declared = realm?.config.widgets;
  const problems: string[] = [];
  if (declared !== undefined && !Array.isArray(declared)) problems.push("widgets: is not a list");
  const list: readonly unknown[] = Array.isArray(declared) ? declared : DEFAULT_LAYOUT;
  const seen = new Set<string>();
  const entries: LayoutEntry[] = [];
  for (const [index, raw] of list.entries()) {
    const where = `Widget ${index + 1}`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      problems.push(`${where} is not a map of options`);
      continue;
    }
    const options = raw as Record<string, unknown>;
    const id = textOption(options.id);
    if (id === undefined) {
      problems.push(`${where} has no id`);
      continue;
    }
    const named = `${where} (${id})`;
    const entry: LayoutEntry = { ...options, id };
    if (entry.key !== undefined && textOption(entry.key) === undefined) {
      problems.push(`${named}: key must be text`);
      delete entry.key;
    }
    const key = entryKey(entry);
    if (seen.has(key)) {
      problems.push(`${named} shares the key "${key}" with an earlier widget`);
      continue;
    }
    seen.add(key);
    if (entry.title !== undefined && textOption(entry.title) === undefined) problems.push(`${named}: title must be text`);
    if (entry.source !== undefined && textOption(entry.source) === undefined) problems.push(`${named}: source must be a path`);
    if (entry.open !== undefined && typeof entry.open !== "boolean") problems.push(`${named}: open must be true or false`);
    if (entry.span !== undefined && spanOf(entry.span) !== entry.span) {
      problems.push(`${named}: "${String(entry.span)}" is not a span`);
    }
    entries.push(entry);
  }
  return { entries, problems };
}

/**
 * The widgets a Realm's page shows, read through {@link readLayout}. Options
 * of the wrong type, and options no widget knows, are ignored here.
 */
export function widgetsFor(realm: SharedRealm | undefined): WidgetConfig[] {
  return readLayout(realm).entries.map((entry) => {
    const titleText = textOption(entry.title);
    const sourcePath = textOption(entry.source);
    return {
      id: entry.id,
      key: entryKey(entry),
      open: entry.open !== false,
      span: spanOf(entry.span),
      ...(titleText === undefined ? {} : { title: titleText }),
      ...(sourcePath === undefined ? {} : { source: sourcePath }),
      // The Calendar's default view; read through `viewOf`, which ignores a value that is not one.
      ...(entry.view === undefined ? {} : { view: entry.view }),
    };
  });
}

// ------------------------------------------------------------------ tab bar

/**
 * The number a Realm wears on its tab, and the one Mod+1..9 switches to: the
 * `number:` in its `.realm.md`, or its position in the bar when it has none.
 */
export function realmNumber(realm: SharedRealm, index: number): number {
  const declared = realm.config.number;
  return typeof declared === "number" ? declared : index + 1;
}

/**
 * The git indicator. It reports what the Service reports and nothing more:
 * until the git layer lands, `/api/status` answers `unavailable` and the badge
 * says so rather than claiming a clean tree. A sync button appears only once
 * there is something it could do.
 */
function GitIndicator({ state, onClick }: { state: string; onClick: () => void }) {
  // No git program: nothing to offer, and a badge would only nag.
  if (state === "missing") return null;
  const pending = Number.parseInt(state, 10);
  const dirty = Number.isFinite(pending) && pending > 0;
  const conflicted = state === "conflict";
  const clean = state === "clean";
  const unavailable = state === "unavailable";
  
  let label: string;
  let cssClass: string;

  if (conflicted) {
    label = "Conflict";
    cssClass = "conflict";
  } else if (dirty) {
    label = `${pending} unsaved`;
    cssClass = "dirty";
  } else if (clean) {
    label = "Saved";
    cssClass = "clean";
  } else {
    label = "No git";
    cssClass = "off";
  }

  return (
    <button
      onClick={onClick}
      className={`git-indicator ${cssClass}`}
      title={`Git: ${state}`}
      type="button"
    >
      <GitBranch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {label}
      <span className="git-dot" aria-hidden="true" />
    </button>
  );
}

export function RealmTabs({
  realms,
  selected,
  gitState,
  onSelect,
  onCreate,
  onGitIndicatorClick,
  onOpenSettings,
  onPickTheme,
}: {
  realms: SharedRealm[];
  selected: string;
  gitState: string;
  onSelect: (realm: string) => void;
  onCreate: () => void;
  onGitIndicatorClick: () => void;
  /** The gear. Settings is Focus settings for now; it is the only settings page there is. */
  onOpenSettings?: (() => void) | undefined;
  /** The theme picker's choice for the selected Realm. */
  onPickTheme?: ((palette: Palette) => void) | undefined;
}) {
  const current = realms.find((realm) => realm.path === selected);
  const currentView = (current?.config.view ?? {}) as { background?: string; accent?: string };
  return (
    <header className="topbar">
      <div className="brand">
        <img className="brand-mark" src="/icon-48.png" alt="" aria-hidden="true" />
        <span className="brand-name">Ascend</span>
      </div>
      <nav className="realm-tabs" role="tablist" aria-label="Realms">
        {realms.map((realm, index) => {
          const view = realm.config.view as { accent?: string } | undefined;
          const accent = typeof view?.accent === "string" ? view.accent : undefined;
          const number = realmNumber(realm, index);
          const active = realm.path === selected;
          // Each tab wears its own Realm's accent, not the active one's, so the
          // bar reads as a row of places rather than a row of buttons. The
          // wash and glow on the active tab derive from it in styles.css.
          return (
            <button
              key={realm.path}
              role="tab"
              aria-selected={active}
              className={`realm-tab ${active ? "active" : ""}`}
              style={accent ? ({ "--accent": accent } as CSSProperties) : undefined}
              onClick={() => onSelect(realm.path)}
              title={number <= 9 ? `${realm.name} (Ctrl/Cmd+${number})` : realm.name}
              type="button"
            >
              <span>{realm.name}</span>
              <span className="realm-number">{String(number).padStart(2, "0")}</span>
            </button>
          );
        })}
        <button
          className="realm-add"
          onClick={onCreate}
          title="New Realm"
          aria-label="New Realm"
          type="button"
        >
          +
        </button>
      </nav>
      <div className="topbar-right">
        <ExtensionIndicator />
        <GitIndicator state={gitState} onClick={onGitIndicatorClick} />
        {current && onPickTheme && (
          <ThemePicker
            realmName={current.name}
            current={{
              background: typeof currentView.background === "string" ? currentView.background : undefined,
              accent: typeof currentView.accent === "string" ? currentView.accent : undefined,
            }}
            onPick={onPickTheme}
          />
        )}
        <button
          className="icon-button"
          title="Settings"
          aria-label="Settings"
          type="button"
          onClick={onOpenSettings}
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}

// -------------------------------------------------------------- widget frame

/**
 * The frame every workarea widget sits in: a head that collapses it, and a
 * body. Open state is the caller's, not the frame's, so it can be kept per
 * Realm and survive a widget leaving the page and coming back (Yesterday's
 * Review does, whenever nothing is pending).
 */
export function Widget({
  title,
  span,
  children,
  open,
  onToggle,
  action,
  head,
}: {
  title: string;
  span: Span;
  children: ReactNode;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  /**
   * Replaces the title row entirely. The Notes widget uses it: its tab bar *is*
   * its header in the screenshots, so a "NOTES" heading above the tabs would be
   * a second title for the same thing.
   */
  head?: (state: { open: boolean; toggle: () => void }) => ReactNode;
}) {
  const toggle = onToggle;
  return (
    <section
      className={`widget ${open ? "" : "collapsed"} ${head ? "headless" : ""}`}
      // The column count goes in as a custom property rather than an inline
      // `grid-column`, so the stylesheet can still put every widget across
      // the whole grid when the page is too narrow for columns.
      data-span={span}
      style={{ "--widget-columns": spanColumns(span) } as CSSProperties}
    >
      {head ? (
        head({ open, toggle })
      ) : (
        <div className="widget-head">
          {/* The title is itself a toggle: the whole head is the target a
              pointer reaches for, not only the chevron at its far end. */}
          <h2>
            <button className="widget-title" onClick={toggle} aria-expanded={open} type="button">
              {title}
            </button>
          </h2>
          <div className="widget-head-actions">
            {action}
            <button
              className="collapse"
              onClick={toggle}
              aria-expanded={open}
              aria-label={`${open ? "Collapse" : "Expand"} ${title}`}
              title={open ? "Collapse" : "Expand"}
              type="button"
            >
              {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>
          </div>
        </div>
      )}
      {open && <div className="widget-body">{children}</div>}
    </section>
  );
}
