import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { GripVertical, Plus, Settings2, X } from "lucide-react";
import { WIDGET_SPANS, type Realm } from "@ascend/shared";
import { entryKey, isDotfileNote, readLayout, spanColumns, spanOf, type LayoutEntry } from "../layout";
import {
  addWidget,
  canAdd,
  catalogueWidget,
  moveEntry,
  patchEntry,
  WIDGET_TIERS,
  type CatalogueWidget,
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
 * while its reason shows above the rows, where the user is looking.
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
  /** Writes the list; rejects with the reason when the Service refuses it. */
  onSave: (widgets: LayoutEntry[]) => Promise<void>;
  /** Every folder in the Realm, empty ones included. */
  loadFolders: (realm: string) => Promise<string[]>;
}) {
  const { entries: saved, problems } = useMemo(() => readLayout(realm), [realm]);
  const [draft, setDraft] = useState<LayoutEntry[] | null>(null);
  const entries = draft ?? saved;
  const [cataloguing, setCataloguing] = useState(false);
  /** The instance whose options section is open, by key. */
  const [optionsOpen, setOptionsOpen] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [dragging, setDragging] = useState<number | null>(null);
  /** The Realm's folders, or null until they arrive (and if they never do). */
  const [folders, setFolders] = useState<string[] | null>(null);
  /** Why the last save was refused, shown beside the rows rather than at the dialog's top. */
  const [error, setError] = useState<string | null>(null);
  const errorLine = useRef<HTMLParagraphElement>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  /** The row whose handle takes focus after the next render; "add" means the Add widget button. */
  const [refocus, setRefocus] = useState<string | null>(null);
  const hintId = useId();

  // Saves run one after another, in the order the edits were made: two in
  // flight at once could land out of order and leave the older list on disk.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  // Each queued save was built on the edits before it. Once one is refused,
  // every save behind it still carries the refused edit, so they are all
  // dropped by moving to a new generation; the same happens when the editor
  // goes away (collapsed, or its Realm renamed), so no save posts to a stale
  // Realm path.
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const commit = (next: LayoutEntry[]) => {
    setDraft(next);
    pending.current += 1;
    const mine = generation.current;
    queue.current = queue.current.then(async () => {
      try {
        if (mine !== generation.current) return;
        await onSave(next);
        setError(null);
      } catch (caught) {
        generation.current += 1;
        setError(caught instanceof Error ? caught.message : "Unable to save the Layout");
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

  // A refusal can arrive while the user is far down a long Layout.
  useEffect(() => {
    if (error !== null) errorLine.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  // A row moved by keyboard is re-rendered in its new place, a removed row
  // takes its handle with it, and a new row has none yet; each time the
  // focus goes to the handle that now stands for what the user did.
  useEffect(() => {
    if (refocus === null) return;
    if (refocus === "add") addButton.current?.focus();
    else handles.current.get(refocus)?.focus();
    setRefocus(null);
  }, [refocus, entries]);

  const remove = (index: number) => {
    commit(entries.filter((_, at) => at !== index));
    const neighbour = entries[index + 1] ?? entries[index - 1];
    setRefocus(neighbour ? entryKey(neighbour) : "add");
  };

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
    if (!added) return;
    setRefocus(entryKey(added));
    // A widget that takes options opens them, so a new Flashcards can be
    // pointed at its course straight away.
    if (widget.options.length > 0) setOptionsOpen(entryKey(added));
  };

  // What the source picker offers: the Realm's folders (empty ones from the
  // Service, the rest implied by the notes) and its notes, never anything
  // outside it, in tree order.
  const sources = useMemo(() => {
    const inside = files.filter(
      (file) => file.startsWith(`${realm.path}/`) && file.endsWith(".md") && !isDotfileNote(file),
    );
    const all = new Set<string>((folders ?? []).filter((folder) => folder.startsWith(`${realm.path}/`)));
    for (const file of inside) {
      all.add(file);
      const parts = file.split("/");
      for (let depth = 2; depth < parts.length; depth += 1) all.add(`${parts.slice(0, depth).join("/")}/`);
    }
    return [...all].sort();
  }, [files, folders, realm.path]);

  // A hand-written list the Service would refuse cannot be saved as it is,
  // and saving only what the page shows would silently drop the rest. So the
  // editor names each part and leaves the fix to the file.
  if (problems.length > 0) {
    return (
      <section className="layout-editor" aria-label={`Layout of ${realm.name}`}>
        <p className="text-xs text-[var(--ink)]">
          This Layout can't be edited here until <code>{realm.path}/.realm.md</code> is fixed by hand:
        </p>
        <ul className="layout-editor-problems">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <section className="layout-editor" aria-label={`Layout of ${realm.name}`}>
      <p id={hintId} className="sr-only">
        Drag a handle, or focus it and press the up and down arrow keys, to reorder.
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {error && (
        <p ref={errorLine} className="text-xs text-[var(--danger)]" role="alert">
          {error}
        </p>
      )}
      {entries.length === 0 ? (
        <p className="text-xs text-[var(--ink-dim)]">No widgets. The Realm page is empty until one is added.</p>
      ) : (
        <ol className="layout-editor-list">
          {entries.map((entry, index) => {
            const key = entryKey(entry);
            const name = label(entry);
            const known = catalogueWidget(entry.id, catalogue);
            const span = spanOf(entry.span);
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
                    onClick={() => remove(index)}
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
                    foldersKnown={folders !== null}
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
          ref={addButton}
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
  foldersKnown,
  onPatch,
}: {
  name: string;
  entry: LayoutEntry;
  widget: CatalogueWidget;
  sources: readonly string[];
  /** Whether `sources` holds every folder, empty ones included. */
  foldersKnown: boolean;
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
            {/* A saved source the picker does not list stays visible, so it
                never quietly shows "Whole Realm" for it. It is called missing
                only once the folders are known: before then, or if they never
                arrive, an empty folder would be called missing wrongly. */}
            {source !== "" && !sources.includes(source) && (
              <option value={source}>{foldersKnown ? `${source} (missing)` : source}</option>
            )}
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
  return (
    <div className="layout-preview" role="img" aria-label={`Grid preview: ${entries.map(label).join(", ") || "empty"}`}>
      {entries.map((entry) => {
        const span = spanOf(entry.span);
        return (
          <span
            key={entryKey(entry)}
            data-span={span}
            className="layout-preview-cell"
            style={{ gridColumn: `span ${spanColumns(span)}` }}
          />
        );
      })}
    </div>
  );
}
