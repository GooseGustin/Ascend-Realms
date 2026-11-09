import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Folder, FolderOpen } from "lucide-react";

/**
 * Where a note or folder is going. Move and Copy share it: the only difference
 * is the verb and whether the original stays, so two modals would be the same
 * modal twice.
 *
 * The list is every folder in the vault, derived from the file list the app
 * already holds — there is no folders route because a Markdown vault has no
 * empty folders, so the files imply them.
 */

export type RelocateMode = "move" | "copy";

export interface RelocateRequest {
  mode: RelocateMode;
  source: string;
}

/** Every folder the vault contains, including the Realm roots, depth-first. */
export function foldersIn(files: string[], realms: string[]): string[] {
  const folders = new Set<string>(realms);
  for (const file of files) {
    const parts = file.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      folders.add(parts.slice(0, depth).join("/"));
    }
  }
  return [...folders].sort();
}

export function DestinationPicker({
  request,
  files,
  realms,
  onCancel,
  onConfirm,
}: {
  request: RelocateRequest;
  files: string[];
  realms: string[];
  onCancel: () => void;
  onConfirm: (destination: string) => void;
}) {
  const [destination, setDestination] = useState<string | null>(null);
  const { mode, source } = request;
  const parent = source.split("/").slice(0, -1).join("/");
  const name = source.split("/").pop() ?? source;

  const options = useMemo(() => {
    const all = foldersIn(files, realms);
    return all.filter((folder) => {
      // Its own folder is not a destination for a move; for a copy it is, and
      // the copy lands beside the original as "name 2".
      if (mode === "move" && folder === parent) return false;
      // A folder cannot be moved or copied inside itself.
      return folder !== source && !folder.startsWith(`${source}/`);
    });
  }, [files, realms, mode, parent, source]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const verb = mode === "move" ? "Move" : "Copy";

  return (
    <div className="modal-backdrop" onClick={onCancel} role="presentation">
      <div
        className="modal picker"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`${verb} ${name}`}
      >
        <header className="picker-head">
          <h2>
            {verb} <strong>{name}</strong>
          </h2>
          <p className="muted small">
            {mode === "move" ? "From" : "Copying from"} <code>{parent || "the vault root"}</code>
          </p>
        </header>

        <div className="picker-list" role="listbox" aria-label="Destination folder">
          {options.length === 0 && (
            <p className="muted small picker-empty">There is nowhere else to put this yet.</p>
          )}
          {options.map((folder) => {
            const depth = folder.split("/").length - 1;
            const chosen = destination === folder;
            return (
              <button
                key={folder}
                role="option"
                aria-selected={chosen}
                className={`picker-row ${chosen ? "chosen" : ""}`}
                style={{ paddingLeft: `${10 + depth * 14}px` }}
                onClick={() => setDestination(folder)}
                onDoubleClick={() => onConfirm(folder)}
                type="button"
              >
                {chosen ? (
                  <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                ) : (
                  <Folder className="w-3.5 h-3.5 shrink-0 text-[var(--ink-dim)]" />
                )}
                <span className="picker-name">{folder.split("/").pop()}</span>
                <span className="picker-path">{folder}</span>
              </button>
            );
          })}
        </div>

        <footer className="picker-foot">
          <span className="muted small">
            {destination ? (
              <>
                →{" "}
                <code>
                  {destination}/{name}
                </code>
              </>
            ) : (
              "Pick a destination."
            )}
          </span>
          <div className="picker-actions">
            <button className="ghost-button" onClick={onCancel} type="button">
              Cancel
            </button>
            <button
              className="primary-button"
              disabled={destination === null}
              onClick={() => destination && onConfirm(destination)}
              type="button"
            >
              <ChevronRight className="w-3.5 h-3.5" />
              {verb} here
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
