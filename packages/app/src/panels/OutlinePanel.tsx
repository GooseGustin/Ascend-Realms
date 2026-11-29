import { useEffect, useState, useSyncExternalStore } from "react";
import { Link2, ListTree } from "lucide-react";
import type { Note } from "@ascend/shared";
import { api, describeError } from "../api";
import type { OutlineLink } from "../outline";
import { PanelFrame } from "./PanelFrame";

/**
 * The open note's outline, plus what links to it.
 *
 * This replaced a rendered Preview of the note: the editor's live preview
 * already shows the note, so a second rendering beside it said nothing new,
 * while an outline is the thing a long note is missing. Headings come from the editor
 * through `OutlineLink`, so the panel never parses the note itself.
 *
 * Backlinks come from the Service rather than from filtering every note in
 * memory as the prototype did: the indexer already resolves `[[wiki links]]`
 * by path or basename and keeps broken ones, so the panel asks it.
 */
export function OutlinePanel({
  note,
  outline,
  onSelect,
  onClose,
}: {
  note: Note;
  outline: OutlineLink;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  return (
    <PanelFrame
      title={note.title || "Outline"}
      subtitle={note.path || "nothing open"}
      icon={<ListTree className="w-3.5 h-3.5" />}
      onClose={onClose}
    >
      <Outline outline={outline} hasNote={Boolean(note.path)} />
      <Backlinks path={note.path} onSelect={onSelect} />
    </PanelFrame>
  );
}

/** Indentation per level below `#`, in pixels. */
const INDENT = 12;

/**
 * The heading list. Each row is a button, because a click moves the cursor;
 * the current one carries `aria-current` so the highlight is not colour alone.
 */
function Outline({ outline, hasNote }: { outline: OutlineLink; hasNote: boolean }) {
  const { attached, headings, current } = useSyncExternalStore(
    outline.subscribe,
    outline.snapshot,
  );

  let empty: string | null = null;
  if (!hasNote) empty = "Open a note to see its outline.";
  // Every note opens in the editor, so this is only the moment between one
  // editor closing and the next mounting, or the Notes widget being collapsed.
  // Showing the last outline then would be stale.
  else if (!attached) empty = "The outline follows the editor. Open the Notes widget to see it.";
  else if (headings.length === 0) empty = "No headings in this note. Start a line with # to add one.";

  return (
    <section aria-label="Outline">
      <h3 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-dim)] mb-2">
        <ListTree className="w-3 h-3" />
        Outline
      </h3>
      {empty ? (
        <p className="text-xs text-[var(--ink-dim)]">{empty}</p>
      ) : (
        <ol className="flex flex-col gap-0.5">
          {headings.map((heading, index) => {
            const active = index === current;
            return (
              <li key={`${heading.from}:${heading.text}`}>
                <button
                  type="button"
                  onClick={() => outline.jump(heading.from)}
                  aria-current={active ? "location" : undefined}
                  data-level={heading.level}
                  title={`Line ${heading.line}`}
                  style={{ paddingLeft: `${8 + (heading.level - 1) * INDENT}px` }}
                  className={`w-full text-left text-xs pr-2 py-1 rounded truncate cursor-pointer border-l-2 ${
                    active
                      ? "border-[var(--accent)] text-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] font-semibold"
                      : "border-transparent text-[var(--ink-dim)] hover:text-[var(--ink)] hover:bg-[var(--page-2)]"
                  } ${heading.level === 1 ? "font-semibold" : ""}`}
                >
                  {heading.text}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** What links to the open note, asked of the Service's index. */
function Backlinks({ path, onSelect }: { path: string; onSelect: (path: string) => void }) {
  const [links, setLinks] = useState<string[]>([]);
  // "Nothing links here yet" would be a false statement about the vault when
  // the request failed, so a failure is said as one.
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    setFailed(null);
    if (!path) {
      setLinks([]);
      return;
    }
    let active = true;
    void api
      .backlinks(path)
      .then((result) => {
        if (active) setLinks(result.links);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        const report = describeError(caught, "Backlinks could not be loaded");
        setLinks([]);
        setFailed(report.hint ? `${report.message} ${report.hint}` : report.message);
      });
    return () => {
      active = false;
    };
  }, [path]);

  return (
    <section className="mt-6 pt-4 border-t border-[var(--ink-line)]">
      <h3 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-dim)] mb-2">
        <Link2 className="w-3 h-3" />
        Backlinks ({links.length})
      </h3>
      {failed ? (
        <p className="text-xs text-[var(--danger)]" role="alert">
          {failed}
        </p>
      ) : links.length === 0 ? (
        <p className="text-xs text-[var(--ink-dim)]">Nothing links here yet.</p>
      ) : (
        <div className="flex flex-col gap-1">
          {links.map((link) => (
            <button
              key={link}
              onClick={() => onSelect(link)}
              type="button"
              className="text-left text-xs font-mono px-2 py-1.5 rounded border border-[var(--ink-line)] text-[var(--ink-dim)] hover:text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer truncate"
            >
              {link}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
