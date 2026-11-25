import { useId, useState, type FormEvent, type KeyboardEvent } from "react";

/**
 * The Rename dialog, opened from a row's ⋯ menu.
 *
 * Renaming keeps the name as typed rather than slugging it the way New note
 * does: creating picks a path for something that has none yet, while renaming
 * is the user saying exactly what they want the file to be called. The
 * Service rewrites every `[[wiki link]]` that pointed at the old name
 * (ADR-0030), so a rename never leaves a note pointing nowhere.
 */

/** Characters no file system on the three platforms accepts in a name. */
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/;

/** Whether a vault path names a folder rather than a note. */
export function isFolderPath(path: string): boolean {
  return !path.toLowerCase().endsWith(".md");
}

/** The name a row shows for a path: the last segment, without `.md` for a note. */
export function currentName(path: string): string {
  const last = path.split("/").pop() ?? path;
  return isFolderPath(path) ? last : last.replace(/\.md$/i, "");
}

/**
 * The name to send for renaming `source`, or why it cannot be renamed to it.
 *
 * Checked here so the dialog can say what is wrong before anything moves; the
 * Service applies the same refusals, because it is the one writer.
 */
export function renameTarget(
  source: string,
  input: string,
  files: readonly string[],
): { name: string } | { error: string } {
  const name = input.trim().replace(/\.md$/i, "");
  if (!name) return { error: "Give it a name." };
  if (name === "." || name === ".." || FORBIDDEN.test(name)) {
    return { error: 'A name cannot contain / \\ : * ? " < > | or be "." or "..".' };
  }
  if (name.startsWith(".")) {
    return { error: "A name starting with a dot is hidden from the vault. Pick another." };
  }
  if (name === currentName(source)) return { error: "That is already its name." };

  const parent = source.split("/").slice(0, -1).join("/");
  const folder = isFolderPath(source);
  const target = `${parent ? `${parent}/` : ""}${name}${folder ? "" : ".md"}`.toLowerCase();
  // Compared without case: Windows and macOS file systems ignore it. A case-only
  // rename of the item itself is allowed, since it collides with nothing else.
  const taken = files
    .map((file) => file.toLowerCase())
    .filter((file) => !(file === source.toLowerCase() || file.startsWith(`${source.toLowerCase()}/`)))
    .some((file) => file === target || file.startsWith(`${target}/`));
  if (taken) return { error: `Something named ${name} is already in that folder.` };

  return { name };
}

/** Props for {@link RenameDialog}. */
export interface RenameDialogProps {
  /** Vault path of the note or folder being renamed. */
  source: string;
  /** Every note in the vault, to refuse a name that is already taken. */
  files: readonly string[];
  /** Called with the new name, already validated. */
  onRename: (name: string) => void;
  onCancel: () => void;
}

/** The modal that renames a note or folder; see the module comment. */
export function RenameDialog({ source, files, onRename, onCancel }: RenameDialogProps) {
  const [name, setName] = useState(currentName(source));
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const folder = isFolderPath(source);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = renameTarget(source, name, files);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    onRename(result.name);
  };

  // Escape is handled on the dialog itself so it never reaches the workspace
  // shortcut that closes the Right Panel.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      onKeyDown={onKeyDown}
    >
      <form className="overlay-card" onSubmit={submit} noValidate>
        <h2 id={`${id}-title`}>{folder ? "Rename folder" : "Rename note"}</h2>
        <p className="muted">
          {source}
          {folder ? "/" : ""} — links to it are updated.
        </p>
        <label htmlFor={`${id}-name`}>New name</label>
        <input
          id={`${id}-name`}
          autoFocus
          // Selected on open, so typing replaces the old name outright.
          onFocus={(event) => event.currentTarget.select()}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error && (
          <p id={`${id}-error`} className="overlay-error" role="alert">
            {error}
          </p>
        )}
        <div className="overlay-actions">
          <button className="ghost-button" onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="primary-button" type="submit">
            Rename
          </button>
        </div>
      </form>
    </div>
  );
}
