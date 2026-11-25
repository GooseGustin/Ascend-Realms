import { useEffect, useState } from "react";
import { ArrowRight, Calendar, FileText, Folder, Search } from "lucide-react";
import type { Note } from "@ascend/shared";
import { api, describeError } from "../api";
import { PanelFrame } from "./PanelFrame";

/**
 * Ported from the AI Studio prototype (ADR-0027), rewired from its in-memory
 * filter to the Service's FTS5 index — which is what `/api/search` answers and
 * what ADR-0015 chose over embeddings.
 */

function iconFor(path: string) {
  if (path.startsWith("Core/Daily/"))
    return <Calendar className="w-4 h-4 text-[var(--accent)] shrink-0" />;
  if (path.includes("/Projects/"))
    return <Folder className="w-4 h-4 text-[var(--accent)] shrink-0" />;
  return <FileText className="w-4 h-4 text-[var(--ink-dim)] shrink-0" />;
}

export function SearchPanel({
  onSelect,
  onClose,
}: {
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Note[]>([]);
  const [searching, setSearching] = useState(false);
  // A failed search is not an empty one: "Nothing matches" would tell the
  // reader the vault lacks something it may well hold.
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    setFailed(null);
    if (query.trim().length < 2) {
      setResults([]);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      void api
        .search(query)
        .then((result) => setResults(result.results))
        .catch((caught: unknown) => {
          const report = describeError(caught, "Search failed");
          setResults([]);
          setFailed(report.hint ? `${report.message} ${report.hint}` : report.message);
        })
        .finally(() => setSearching(false));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  return (
    <PanelFrame
      title="Search vault"
      subtitle="full text and titles"
      icon={<Search className="w-3.5 h-3.5" />}
      onClose={onClose}
    >
      <div className="relative mb-3">
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search notes…"
          aria-label="Search notes"
          className="w-full h-9 pl-8 pr-3 text-sm rounded-lg border border-[var(--ink-line)] bg-[var(--page-2)] text-[var(--ink)] placeholder:text-[var(--ink-dim)] focus:outline-none focus:border-[var(--accent)]"
        />
        <Search className="w-3.5 h-3.5 text-[var(--ink-dim)] absolute left-2.5 top-2.5" />
      </div>

      <div className="flex flex-col gap-1.5">
        {query.trim().length < 2 ? (
          <p className="text-xs text-[var(--ink-dim)] py-6 text-center">
            Type at least two characters.
          </p>
        ) : failed ? (
          <p className="text-xs text-[var(--danger)] py-6 text-center" role="alert">
            {failed}
          </p>
        ) : searching && results.length === 0 ? (
          <p className="text-xs text-[var(--ink-dim)] py-6 text-center">Searching…</p>
        ) : results.length === 0 ? (
          <p className="text-xs text-[var(--ink-dim)] py-6 text-center">
            Nothing matches “{query}”.
          </p>
        ) : (
          results.map((note) => (
            <button
              key={note.path}
              onClick={() => {
                onSelect(note.path);
                onClose();
              }}
              type="button"
              className="group w-full p-2.5 rounded-lg border border-[var(--ink-line)] bg-[var(--page-2)] hover:border-[var(--accent)] text-left transition-colors flex items-center justify-between gap-3 cursor-pointer"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {iconFor(note.path)}
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[var(--ink)] truncate">
                    {note.title}
                  </span>
                  <span className="block text-[10px] font-mono text-[var(--ink-dim)] truncate">
                    {note.path}
                  </span>
                </span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded border border-[var(--ink-line)] text-[var(--ink-dim)] uppercase">
                  {note.realm}
                </span>
                <ArrowRight className="w-3 h-3 text-[var(--ink-dim)] group-hover:text-[var(--accent)]" />
              </span>
            </button>
          ))
        )}
      </div>
    </PanelFrame>
  );
}
