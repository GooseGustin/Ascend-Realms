import type { Realm } from "@ascend/shared";
import { DEFAULT_LAYOUT } from "../layout";

/**
 * The widgets a Realm's Layout can hold, and the edits the Layout editor makes
 * to a `widgets:` list (ADR-0035).
 *
 * The catalogue lists only widgets the Realm page can draw. A widget that is
 * not built yet (Flashcards is #76) joins by adding one entry here, with the
 * options it understands; the editor shows the options section for any entry
 * that names some, so no editor code changes when it lands.
 */

/** Where a widget sits in the taxonomy, and the group the catalogue shows it under. */
export type WidgetTier = "universal" | "specialised" | "generic";

/** An option the editor can set on an instance, beyond span and default open. */
export type WidgetOption = "title" | "source";

/** One widget the catalogue offers. */
export interface CatalogueWidget {
  id: string;
  /** What the editor and the Realm page call it when the instance has no `title`. */
  name: string;
  tier: WidgetTier;
  /** Offered once per Realm: a second copy would show the same thing twice. */
  single: boolean;
  /** The options section's fields; empty for a widget that takes none. */
  options: readonly WidgetOption[];
}

/** The tiers in the order the catalogue shows them, with their headings. */
export const WIDGET_TIERS: ReadonlyArray<readonly [WidgetTier, string]> = [
  ["universal", "Universal"],
  ["specialised", "Specialised"],
  ["generic", "Generic"],
];

/**
 * Every widget the Realm page renders (`renderWidget` in `App.tsx`). The
 * universal ones are single-instance, as ADR-0035 lists them.
 */
export const WIDGET_CATALOGUE: readonly CatalogueWidget[] = [
  { id: "notes", name: "Notes", tier: "universal", single: true, options: [] },
  { id: "task-pool", name: "Task Pool", tier: "universal", single: true, options: [] },
  { id: "projects", name: "Projects", tier: "universal", single: true, options: [] },
  { id: "yesterday-review", name: "Yesterday's Review", tier: "universal", single: true, options: [] },
  { id: "backlinks", name: "Backlinks", tier: "universal", single: true, options: [] },
];

/** The catalogue entry for a widget id, or undefined for one this version does not know. */
export function catalogueWidget(
  id: string,
  catalogue: readonly CatalogueWidget[] = WIDGET_CATALOGUE,
): CatalogueWidget | undefined {
  return catalogue.find((widget) => widget.id === id);
}

/**
 * One `widgets:` entry as the editor holds it: the known options and any the
 * app does not know, kept so a save writes them back unchanged.
 */
export type LayoutEntry = { id: string } & Record<string, unknown>;

/** A non-empty string, or undefined. */
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The instance name an entry goes by: its `key`, or its `id` when it has none. */
export function entryKey(entry: LayoutEntry): string {
  return text(entry.key) ?? entry.id;
}

/**
 * A Realm's Layout as the editor edits it, read the way `widgetsFor` reads
 * it for the page: entries that are not maps with an id are dropped, and of
 * two sharing a key only the first is kept. The page shows only those, so
 * the editor shows, and saves, exactly what the user sees. A Realm with no
 * `widgets:` block starts from the page's default.
 */
export function layoutEntries(realm: Realm): LayoutEntry[] {
  const declared = Array.isArray(realm.config.widgets) ? (realm.config.widgets as unknown[]) : DEFAULT_LAYOUT;
  const seen = new Set<string>();
  const entries: LayoutEntry[] = [];
  for (const raw of declared) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const options = raw as Record<string, unknown>;
    if (typeof options.id !== "string" || options.id.trim() === "") continue;
    const entry: LayoutEntry = { ...options, id: options.id };
    // A blank key means "no key" to the page; the Service would refuse it.
    if (entry.key !== undefined && text(entry.key) === undefined) delete entry.key;
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries;
}

/**
 * A key for a new instance of `id`, unique among `entries`: the id itself
 * when no instance holds it, which keeps the first copy's entry to `- id: x`,
 * and otherwise `id-2`, `id-3` and on.
 */
export function uniqueKey(id: string, entries: readonly LayoutEntry[]): string {
  const taken = new Set(entries.map(entryKey));
  if (!taken.has(id)) return id;
  let suffix = 2;
  while (taken.has(`${id}-${suffix}`)) suffix += 1;
  return `${id}-${suffix}`;
}

/** Whether the catalogue may add `widget` to a Layout holding `entries`. */
export function canAdd(widget: CatalogueWidget, entries: readonly LayoutEntry[]): boolean {
  return !widget.single || !entries.some((entry) => entry.id === widget.id);
}

/**
 * `entries` with a new instance of `widget` at the end, or undefined when it
 * is single-instance and already there. The new entry names a `key` only
 * when the id is taken, so it never shares a key with an existing instance.
 */
export function addWidget(entries: readonly LayoutEntry[], widget: CatalogueWidget): LayoutEntry[] | undefined {
  if (!canAdd(widget, entries)) return undefined;
  const key = uniqueKey(widget.id, entries);
  const entry: LayoutEntry = { id: widget.id, ...(key === widget.id ? {} : { key }), span: "full" };
  return [...entries, entry];
}

/** `entries` with the entry at `from` moved to `to`, both clamped into the list. */
export function moveEntry(entries: readonly LayoutEntry[], from: number, to: number): LayoutEntry[] {
  const next = [...entries];
  const target = Math.max(0, Math.min(next.length - 1, to));
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return [...entries];
  next.splice(target, 0, moved);
  return next;
}

/**
 * `entries` with the entry at `index` changed by `patch`. An option patched
 * to undefined is removed from the entry, so clearing a title or choosing
 * "Whole Realm" leaves no empty key behind in `.realm.md`.
 */
export function patchEntry(
  entries: readonly LayoutEntry[],
  index: number,
  patch: Record<string, unknown>,
): LayoutEntry[] {
  return entries.map((entry, at) => {
    if (at !== index) return entry;
    const next: LayoutEntry = { ...entry };
    for (const [option, value] of Object.entries(patch)) {
      if (value === undefined) delete next[option];
      else next[option] = value;
    }
    return next;
  });
}
