import { useId, useState, type FormEvent, type KeyboardEvent } from "react";

/**
 * The New note and New folder dialog.
 *
 * It replaced the `window.prompt` calls in App.tsx: a browser dialog blocks the
 * event loop, cannot be styled to the Realm and cannot be tested. Every way of
 * starting a note — the explorer's row actions, its footer button, the tab
 * bar's `+` and the empty state — now opens this one dialog.
 *
 * A folder in a Markdown vault exists only because a note is in it, so New
 * folder asks for the folder's name *and* its first note's. Creating an empty
 * folder would make nothing on disk, and a dialog that silently did nothing was
 * what this replaced.
 */

/** Which of the two the dialog is creating. */
export type NewItemKind = "note" | "folder";

/**
 * A name as it becomes a path segment: lowercase words joined by hyphens.
 * This is the rule the Service applies to a note created by title alone, so a
 * note named here lands where one named anywhere else would.
 */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * The vault path a new note or folder will be written at, or why it cannot be.
 *
 * An existing path is refused here rather than sent: the Service's note route
 * writes whatever it is given, so creating "over" a note would empty it.
 */
export function newItemPath(
  kind: NewItemKind,
  folder: string,
  name: string,
  noteName: string,
  files: readonly string[],
): { path: string } | { error: string } {
  const slug = slugify(name);
  if (!slug) return { error: "Give it a name with at least one letter or digit." };
  // Compared without case: Windows and macOS file systems ignore it, so
  // `notes/` would land inside an existing `Notes/`.
  const taken = files.map((file) => file.toLowerCase());

  if (kind === "note") {
    const path = `${folder}/${slug}.md`;
    if (taken.includes(path.toLowerCase()))
      return { error: `${path} already exists. Pick another name.` };
    return { path };
  }

  const directory = `${folder}/${slug}`;
  if (taken.some((file) => file.startsWith(`${directory.toLowerCase()}/`)))
    return { error: `${directory}/ already exists. Pick another name.` };
  const first = slugify(noteName);
  if (!first) return { error: "Name the folder's first note too: a folder exists by holding one." };
  return { path: `${directory}/${first}.md` };
}

/** Props for {@link NewItemDialog}. */
export interface NewItemDialogProps {
  kind: NewItemKind;
  /** The folder the new item goes in, vault-relative. */
  folder: string;
  /** Every note in the vault, to refuse a name that is already taken. */
  files: readonly string[];
  /**
   * Called with the path of the note to create and whether it is Private. In
   * the folder dialog the choice is about the first note only, never the folder.
   */
  onCreate: (path: string, isPrivate: boolean) => void;
  onCancel: () => void;
}

/** The modal that names a new note or folder; see the module comment. */
export function NewItemDialog({ kind, folder, files, onCreate, onCancel }: NewItemDialogProps) {
  const [name, setName] = useState("");
  const [noteName, setNoteName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPrivate, setIsPrivate] = useState(false);
  const id = useId();
  const title = kind === "note" ? "New note" : "New folder";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = newItemPath(kind, folder, name, noteName, files);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    onCreate(result.path, isPrivate);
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
        <h2 id={`${id}-title`}>{title}</h2>
        <p className="muted">
          {kind === "note"
            ? `A new note in ${folder}/`
            : `A new folder in ${folder}/, with its first note.`}
        </p>
        <label htmlFor={`${id}-name`}>{kind === "note" ? "Name" : "Folder name"}</label>
        <input
          id={`${id}-name`}
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          placeholder={kind === "note" ? "Meeting notes, Research, Ideas…" : "Topic, Area…"}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {kind === "folder" && (
          <>
            <label htmlFor={`${id}-note`}>First note</label>
            <input
              id={`${id}-note`}
              value={noteName}
              onChange={(event) => {
                setNoteName(event.target.value);
                setError(null);
              }}
              placeholder="Overview, Reading list…"
            />
          </>
        )}
        {/* Shown whether or not git is installed: the line goes into .gitignore
            either way, so a git installed later does not publish the note. */}
        <label className="flex items-center gap-2 mt-3" htmlFor={`${id}-private`}>
          <input
            id={`${id}-private`}
            type="checkbox"
            checked={isPrivate}
            onChange={(event) => setIsPrivate(event.target.checked)}
            aria-describedby={`${id}-private-hint`}
          />
          Private
        </label>
        <p id={`${id}-private-hint`} className="muted text-xs">
          {kind === "folder" ? "Applies to the first note only, not the folder. " : ""}
          Never committed to git and never read by the Steward.
        </p>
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
            {kind === "note" ? "Create note" : "Create folder"}
          </button>
        </div>
      </form>
    </div>
  );
}
