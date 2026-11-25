import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { isDotfileNote } from "../layout";

/**
 * The note switcher behind Mod+P.
 *
 * It opens on what you were just in — recent notes, most recent first, then
 * any open tab not already among them — because switching back is the common
 * case. Typing filters those and then widens to every note in the vault, so the
 * same keystroke reaches a note you have not opened today.
 */

/** How many rows the switcher shows; past this, typing is faster than scrolling. */
const LIMIT = 20;

/**
 * The paths the switcher lists for a query, in the order it lists them.
 *
 * Matching is a case-insensitive substring of the vault path, which is what a
 * person types: part of a name, or a folder and part of a name.
 */
export function switcherCandidates(
  recent: readonly string[],
  tabs: readonly string[],
  files: readonly string[],
  query: string,
): string[] {
  const needle = query.trim().toLowerCase();
  const pool = needle ? [...recent, ...tabs, ...files] : [...recent, ...tabs];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of pool) {
    if (seen.has(path) || isDotfileNote(path)) continue;
    seen.add(path);
    if (needle && !path.toLowerCase().includes(needle)) continue;
    result.push(path);
    if (result.length === LIMIT) break;
  }
  return result;
}

/** Props for {@link NoteSwitcher}. */
export interface NoteSwitcherProps {
  recent: readonly string[];
  tabs: readonly string[];
  files: readonly string[];
  onOpen: (path: string) => void;
  onClose: () => void;
}

/** The Mod+P overlay; see the module comment. */
export function NoteSwitcher({ recent, tabs, files, onOpen, onClose }: NoteSwitcherProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();
  const candidates = useMemo(
    () => switcherCandidates(recent, tabs, files, query),
    [recent, tabs, files, query],
  );
  const chosen = Math.min(active, Math.max(candidates.length - 1, 0));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const count = candidates.length;
      if (count > 0) setActive((chosen + step + count) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const path = candidates[chosen];
      if (path) onOpen(path);
    } else if (event.key === "Escape") {
      // Stopped here so the workspace's Escape does not also close the panel.
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      className="switcher"
      role="dialog"
      aria-modal="true"
      aria-label="Switch note"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="switcher-card">
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-label="Note name or path"
          {...(candidates[chosen] ? { "aria-activedescendant": `${id}-${chosen}` } : {})}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Jump to a note…"
        />
        {candidates.length === 0 ? (
          <p className="switcher-empty">
            {query.trim() ? `No note matches “${query.trim()}”.` : "No recent notes yet."}
          </p>
        ) : (
          <ul className="switcher-list" role="listbox" id={`${id}-list`} aria-label="Notes">
            {candidates.map((path, index) => (
              <li
                key={path}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === chosen}
                className="switcher-item"
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onOpen(path);
                }}
              >
                <span>{path.split("/").pop()?.replace(/\.md$/, "")}</span>
                <span className="switcher-path">{path}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
