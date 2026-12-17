import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { GripVertical, Plus, Settings2, X } from "lucide-react";
import { WIDGET_SPANS, type Realm, type WidgetSpan } from "@ascend/shared";
import { isDotfileNote } from "../layout";
import {
  addWidget,
  canAdd,
  catalogueWidget,
  entryKey,
  layoutEntries,
  moveEntry,
  patchEntry,
  WIDGET_TIERS,
  type CatalogueWidget,
  type LayoutEntry,
} from "./widgetCatalogue";

/**
 * A Realm's Layout, as the expanded row of Settings → Realms shows it
 * (ADR-0035): its widgets in order, each with a drag handle, a span, a
 * default open state and a remove action; an options section for widgets
 * that take options; the Add widget catalogue; and a preview of the grid.
 *
 * Every change saves at once. The list shown while a save is in flight is
 * the edited one; once the last save settles the list is the Realm's own
 * again, which after a success is what the Service wrote and after a
 * failure is what it held before, so a refused edit visibly undoes itself
 * while its reason shows in the dialog's error line.
 */
export function LayoutEditor({
  realm,
  files,
  catalogue,
  onSave,
  loadFolders,
}: {
  realm: Realm;
  /** Every vault file, for the notes the source picker offers. */
  files: readonly string[];
  catalogue: readonly CatalogueWidget[];
  /** Writes the list. It never rejects: a refusal is shown by the caller, in the dialog's error line. */
  onSave: (widgets: LayoutEntry[]) => Promise<void>;
  /** Every folder in the Realm, empty ones included. */
  loadFolders: (realm: string) => Promise<string[]>;
}) {
  const saved = useMemo(() => layoutEntries(realm), [realm]);
  const [draft, setDraft] = useState<LayoutEntry[] | null>(null);
  const entries = draft ?? saved;
  const [cataloguing, setCataloguing] = useState(false);
  /** The instance whose options section is open, by key. */
  const [optionsOpen, setOptionsOpen] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [dragging, setDragging] = useState<number | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const [refocus, setRefocus] = useState<string | null>(null);
  const hintId = useId();

  // Saves run one after another, in the order the edits were made: two in
  // flight at once could land out of order and leave the older list on disk.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);

  const commit = (next: LayoutEntry[]) => {
    setDraft(next);
    pending.current += 1;
    queue.current = queue.current.then(async () => {
      try {
        await onSave(next);
      } catch {
        // The caller reports refusals; a throw here must not stall the queue.
      } finally {
        pending.current -= 1;
        if (pending.current === 0) setDraft(null);
      }
    });
  };

  useEffect(() => {
    let current = true;
    loadFolders(realm.path)
      .then((list) => {
        if (current) setFolders(list);
      })
      // Without the list the picker still offers every note and the folders
      // that hold one; the empty ones are what is lost.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [loadFolders, realm.path]);

  // A row moved by keyboard is re-rendered in its new place; the handle that
  // moved it keeps the focus so the next arrow press moves it again.
  useEffect(() => {
    if (refocus === null) return;
    handles.current.get(refocus)?.focus();
    setRefocus(null);
  }, [refocus, entries]);

  const label = (entry: LayoutEntry): string => {
    const title = typeof entry.title === "string" && entry.title.trim() !== "" ? entry.title : undefined;
    const name = title ?? catalogueWidget(entry.id, catalogue)?.name ?? entry.id;
    const key = entryKey(entry);
    return key === entry.id ? name : `${name} (${key})`;
  };

  /** Moves one entry and returns its key, or undefined when there is nowhere to move it. */
  const move = (from: number, to: number): string | undefined => {
    const entry = entries[from];
    if (entry === undefined || to < 0 || to >= entries.length || to === from) return undefined;
    commit(moveEntry(entries, from, to));
    setAnnouncement(`${label(entry)} moved to position ${to + 1} of ${entries.length}`);
    return entryKey(entry);
  };

  const onHandleKey = (event: KeyboardEvent, index: number) => {
    const target =
      event.key === "ArrowUp" ? index - 1
      : event.key === "ArrowDown" ? index + 1
      : event.key === "Home" ? 0
      : event.key === "End" ? entries.length - 1
      : undefined;
    if (target === undefined) return;
    event.preventDefault();
    const key = move(index, target);
    if (key !== undefined) setRefocus(key);
  };

  const onDrop = (event: DragEvent, index: number) => {
    event.preventDefault();
    if (dragging !== null) move(dragging, index);
    setDragging(null);
  };

  const add = (widget: CatalogueWidget) => {
    const next = addWidget(entries, widget);
    if (!next) return;
    commit(next);
    setCataloguing(false);
    const added = next.at(-1);
    // A widget that takes options opens them, so a new Flashcards can be
    // pointed at its course straight away.
    if (added && widget.options.length > 0) setOptionsOpen(entryKey(added));
  };

  // What the source picker offers: the Realm's folders (empty ones from the
  // Service, the rest implied by the notes) and its notes, never anything
  // outside it, in tree order.
  const sources = useMemo(() => {
    const inside = files.filter(
      (file) => file.startsWith(`${realm.path}/`) && file.endsWith(".md") && !isDotfileNote(file),
    );
    const all = new Set<string>(folders.filter((folder) => folder.startsWith(`${realm.path}/`)));
    for (const file of inside) {
      all.add(file);
      const parts = file.split("/");
      for (let depth = 2; depth < parts.length; depth += 1) all.add(`${parts.slice(0, depth).join("/")}/`);
    }
    return [...all].sort();
  }, [files, folders, realm.path]);

  return (
    <section className="layout-editor" aria-label={`Layout of ${realm.name}`}>
      <p id={hintId} className="sr-only">
        Drag a handle, or focus it and press the up and down arrow keys, to reorder.
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {entries.length === 0 ? (
        <p className="text-xs text-[var(--ink-dim)]">No widgets. The Realm page is empty until one is added.</p>
      ) : (
        <ol className="layout-editor-list">
          {entries.map((entry, index) => {
            const key = entryKey(entry);
            const name = label(entry);
            const known = catalogueWidget(entry.id, catalogue);
            const span: WidgetSpan = WIDGET_SPANS.includes(entry.span as WidgetSpan)
              ? (entry.span as WidgetSpan)
              : "full";
            const showOptions = optionsOpen === key && (known?.options.length ?? 0) > 0;
            return (
              <li
                key={key}
                className={`layout-editor-row ${dragging === index ? "dragging" : ""}`}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => onDrop(event, index)}
              >
                <div className="layout-editor-line">
                  <button
                    type="button"
                    className="layout-editor-handle"
                    draggable
                    ref={(element) => {
                      if (element) handles.current.set(key, element);
                      else handles.current.delete(key);
                    }}
                    aria-label={`Move ${name}`}
                    aria-describedby={hintId}
                    title="Drag, or use the arrow keys, to reorder"
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      // Firefox starts no drag without some data set.
                      event.dataTransfer.setData("text/plain", key);
                      setDragging(index);
                    }}
                    onDragEnd={() => setDragging(null)}
                    onKeyDown={(event) => onHandleKey(event, index)}
                  >
                    <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <span className="layout-editor-name">
                    {name}
                    {!known && <span className="layout-editor-unknown"> (not available in this version)</span>}
                  </span>
                  <select
                    className="layout-editor-select"
                    aria-label={`Span of ${name}`}
                    value={span}
                    onChange={(event) => commit(patchEntry(entries, index, { span: event.target.value }))}
                  >
                    {WIDGET_SPANS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <label className="layout-editor-open">
                    <input
                      type="checkbox"
                      aria-label={`${name} open by default`}
                      checked={entry.open !== false}
                      onChange={(event) => commit(patchEntry(entries, index, { open: event.target.checked }))}
                    />
                    <span aria-hidden="true">Open</span>
                  </label>
                  {known && known.options.length > 0 && (
                    <button
                      type="button"
                      className="layout-editor-icon"
                      aria-label={`Options for ${name}`}
                      aria-expanded={showOptions}
                      title="Options"
                      onClick={() => setOptionsOpen(showOptions ? null : key)}
                    >
                      <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="layout-editor-icon layout-editor-remove"
                    aria-label={`Remove ${name}`}
                    title="Remove"
                    onClick={() => commit(entries.filter((_, at) => at !== index))}
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                {showOptions && known && (
                  <WidgetOptions
                    name={name}
                    entry={entry}
                    widget={known}
                    sources={sources}
                    onPatch={(patch) => commit(patchEntry(entries, index, patch))}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}

      <div className="layout-editor-foot">
        <button
          type="button"
          className="ghost-button compact inline-flex items-center gap-1"
          aria-expanded={cataloguing}
          onClick={() => setCataloguing((open) => !open)}
        >
          <Plus className="w-3 h-3" aria-hidden="true" /> Add widget
        </button>
        <GridPreview entries={entries} label={label} />
      </div>

      {cataloguing && (
        <div className="layout-catalogue">
          {WIDGET_TIERS.map(([tier, heading]) => {
            const widgets = catalogue.filter((widget) => widget.tier === tier);
            return (
              <div key={tier} role="group" aria-label={heading} className="layout-catalogue-tier">
                <h4>{heading}</h4>
                {widgets.length === 0 ? (
                  <p className="text-[11px] text-[var(--ink-dim)]">None yet</p>
                ) : (
                  widgets.map((widget) => {
                    const available = canAdd(widget, entries);
                    return (
                      <button
                        key={widget.id}
                        type="button"
                        className="layout-catalogue-item"
                        disabled={!available}
                        title={available ? `Add ${widget.name}` : "Already in this Layout"}
                        onClick={() => add(widget)}
                      >
                        {widget.name}
                        {!available && <span className="sr-only"> (already in this Layout)</span>}
                      </button>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * The options section of one instance: the fields its catalogue entry names.
 * The title saves when the field is left or Enter is pressed rather than on
 * every keystroke, which would write `.realm.md` once per letter.
 */
function WidgetOptions({
  name,
  entry,
  widget,
  sources,
  onPatch,
}: {
  name: string;
  entry: LayoutEntry;
  widget: CatalogueWidget;
  sources: readonly string[];
  onPatch: (patch: Record<string, unknown>) => void;
}) {
  const savedTitle = typeof entry.title === "string" ? entry.title : "";
  const [title, setTitle] = useState(savedTitle);
  useEffect(() => setTitle(savedTitle), [savedTitle]);
  const source = typeof entry.source === "string" ? entry.source : "";
  const titleId = useId();
  const sourceId = useId();

  const saveTitle = () => {
    const next = title.trim();
    if (next === savedTitle.trim()) return;
    onPatch({ title: next === "" ? undefined : next });
  };

  return (
    <div role="group" aria-label={`Options for ${name}`} className="layout-editor-options">
      {widget.options.includes("title") && (
        <div className="layout-editor-field">
          <label htmlFor={titleId}>Title</label>
          <input
            id={titleId}
            className="realm-settings-input"
            value={title}
            placeholder={widget.name}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={saveTitle}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                saveTitle();
              }
            }}
          />
        </div>
      )}
      {widget.options.includes("source") && (
        <div className="layout-editor-field">
          <label htmlFor={sourceId}>Source</label>
          <select
            id={sourceId}
            className="layout-editor-select"
            value={source}
            onChange={(event) => onPatch({ source: event.target.value === "" ? undefined : event.target.value })}
          >
            <option value="">Whole Realm</option>
            {/* A saved source the Realm no longer holds stays visible, so the
                picker never quietly shows "Whole Realm" for it. */}
            {source !== "" && !sources.includes(source) && <option value={source}>{source} (missing)</option>}
            {sources.map((path) => {
              const folder = path.endsWith("/");
              const parts = path.replace(/\/$/, "").split("/");
              const depth = parts.length - 2;
              return (
                <option key={path} value={path}>
                  {`${"  ".repeat(depth)}${parts.at(-1) ?? path}${folder ? "/" : ""}`}
                </option>
              );
            })}
          </select>
        </div>
      )}
    </div>
  );
}

/**
 * The six-column grid in miniature: one cell per widget at its span, laid out
 * the way the Realm page's grid lays them out, wrapping when a row is full.
 */
function GridPreview({ entries, label }: { entries: readonly LayoutEntry[]; label: (entry: LayoutEntry) => string }) {
  const columns: Record<WidgetSpan, number> = { full: 6, half: 3, third: 2 };
  return (
    <div className="layout-preview" role="img" aria-label={`Grid preview: ${entries.map(label).join(", ") || "empty"}`}>
      {entries.map((entry) => {
        const span: WidgetSpan = WIDGET_SPANS.includes(entry.span as WidgetSpan) ? (entry.span as WidgetSpan) : "full";
        return (
          <span
            key={entryKey(entry)}
            data-span={span}
            className="layout-preview-cell"
            style={{ gridColumn: `span ${columns[span]}` }}
          />
        );
      })}
    </div>
  );
}
