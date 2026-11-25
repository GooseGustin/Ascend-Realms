import { useEffect, useState } from "react";
import { Eye, Link2 } from "lucide-react";
import type { Note } from "@ascend/shared";
import { api, describeError } from "../api";
import { PanelFrame } from "./PanelFrame";
import { renderMarkdown } from "./markdown";

/**
 * The rendered read of the current note, plus what links to it.
 *
 * Backlinks come from the Service rather than from filtering every note in
 * memory as the prototype did: the indexer already resolves `[[wiki links]]`
 * by path or basename and keeps broken ones, so the panel asks it.
 */
export function PreviewPanel({
  note,
  draft,
  onSelect,
  onClose,
}: {
  note: Note;
  draft: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [links, setLinks] = useState<string[]>([]);
  // "Nothing links here yet" would be a false statement about the vault when
  // the request failed, so a failure is said as one.
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    setFailed(null);
    if (!note.path) {
      setLinks([]);
      return;
    }
    let active = true;
    void api
      .backlinks(note.path)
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
  }, [note.path]);

  return (
    <PanelFrame
      title={note.title || "Preview"}
      subtitle={note.path || "nothing open"}
      icon={<Eye className="w-3.5 h-3.5" />}
      onClose={onClose}
    >
      <div
        className="asc-preview text-sm text-[var(--ink)]"
        dangerouslySetInnerHTML={{ __html: renderMarkdown(draft) }}
      />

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
    </PanelFrame>
  );
}
