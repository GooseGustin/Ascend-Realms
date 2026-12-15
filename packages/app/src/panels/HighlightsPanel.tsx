import { useSyncExternalStore } from "react";
import { Highlighter, StickyNote } from "lucide-react";
import type { Note } from "@ascend/shared";
import type { OutlineLink } from "../outline";
import { PanelFrame } from "./PanelFrame";

/**
 * The open note's highlights and footnotes, for reviewing what was marked
 * while studying. Both are read from the editor through the outline's link,
 * so the panel follows the note as it is typed and a click jumps to the
 * place. They are stored only in the note itself, as `==text==` and `[^n]`.
 */
export function HighlightsPanel({
  note,
  outline,
  onClose,
}: {
  note: Note;
  outline: OutlineLink;
  onClose: () => void;
}) {
  const { attached, annotations } = useSyncExternalStore(outline.subscribe, outline.snapshot);
  const { highlights, footnotes } = annotations;

  let empty: string | null = null;
  if (!note.path) empty = "Open a note to see its highlights and footnotes.";
  else if (!attached) empty = "This follows the editor. Open the Notes widget to see it.";

  return (
    <PanelFrame
      title="Highlights"
      subtitle={note.path || "nothing open"}
      icon={<Highlighter className="w-3.5 h-3.5" />}
      onClose={onClose}
    >
      {empty ? (
        <p className="text-xs text-[var(--ink-dim)]">{empty}</p>
      ) : (
        <>
          <section aria-label="Highlights">
            <h3 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-dim)] mb-2">
              <Highlighter className="w-3 h-3" />
              Highlights ({highlights.length})
            </h3>
            {highlights.length === 0 ? (
              <p className="text-xs text-[var(--ink-dim)]">
                Select text and press Ctrl+Shift+H, or use the Highlight button over the selection.
              </p>
            ) : (
              <ol className="flex flex-col gap-1">
                {highlights.map((highlight) => (
                  <li key={highlight.from}>
                    <button
                      type="button"
                      className="annotation-row"
                      title={`Line ${highlight.line}`}
                      onClick={() => outline.jump(highlight.from)}
                    >
                      <span className="annotation-highlight">{highlight.text}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-label="Footnotes" className="mt-6 pt-4 border-t border-[var(--ink-line)]">
            <h3 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-dim)] mb-2">
              <StickyNote className="w-3 h-3" />
              Footnotes ({footnotes.length})
            </h3>
            {footnotes.length === 0 ? (
              <p className="text-xs text-[var(--ink-dim)]">
                Press Ctrl+Alt+F, or use the Footnote button over a selection, to add one.
              </p>
            ) : (
              <ol className="flex flex-col gap-1">
                {footnotes.map((footnote) => {
                  const target = footnote.refFrom ?? footnote.defFrom;
                  return (
                    <li key={footnote.id}>
                      <button
                        type="button"
                        className="annotation-row"
                        disabled={target === null}
                        onClick={() => target !== null && outline.jump(target)}
                      >
                        <span className="annotation-number">{footnote.number}</span>
                        <span className={footnote.text ? "" : "text-[var(--ink-dim)] italic"}>
                          {footnote.text || (footnote.defFrom === null ? "No note written for this marker" : "Empty")}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </>
      )}
    </PanelFrame>
  );
}
