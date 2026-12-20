/**
 * Which explorer folders are open. A folder the user toggled keeps their
 * choice; a folder they never touched is collapsed, unless a note open as a
 * tab lives inside it, in which case it is open so that file is visible. The
 * choices are the view state's `folders` map, so they survive a reload.
 */

/** Vault folder path to whether the user expanded (`true`) or collapsed (`false`) it. */
export type FolderChoices = Record<string, boolean>;

/**
 * The folders that hold `path`, outermost first, leaving out the Realm's own
 * root: the tree starts below it, so it has no row to open or close.
 * `Studying/Notes/Week 1/a.md` gives `Studying/Notes` and `Studying/Notes/Week 1`.
 */
export function ancestorFolders(path: string): string[] {
  const parts = path.split("/");
  const folders: string[] = [];
  for (let end = 2; end < parts.length; end += 1) folders.push(parts.slice(0, end).join("/"));
  return folders;
}

/** The folders that must show so every one of `notes` is visible. */
export function foldersToReveal(notes: readonly (string | null)[]): Set<string> {
  const revealed = new Set<string>();
  for (const note of notes) {
    if (note === null) continue;
    for (const folder of ancestorFolders(note)) revealed.add(folder);
  }
  return revealed;
}

/**
 * Whether a folder shows open. The user's own toggle wins; with none, the
 * folder is open only if it holds an open note. Folder paths are user text,
 * so only own entries count: a folder called `constructor` is not a choice.
 */
export function folderIsOpen(choices: FolderChoices, folder: string, revealed: ReadonlySet<string>): boolean {
  return Object.hasOwn(choices, folder) ? choices[folder] === true : revealed.has(folder);
}

/** `choices` with one folder's choice set, leaving every other entry as it was. */
export function withFolder(choices: FolderChoices, folder: string, open: boolean): FolderChoices {
  return choices[folder] === open && Object.hasOwn(choices, folder) ? choices : { ...choices, [folder]: open };
}

/**
 * `choices` with every folder above `note` expanded, for when the user opens
 * it. Other folders, expanded by hand or not, are left alone. Returns the same
 * object when nothing changes, so a state setter does not re-render.
 */
export function revealNote(choices: FolderChoices, note: string): FolderChoices {
  let next = choices;
  for (const folder of ancestorFolders(note)) {
    if (Object.hasOwn(next, folder) && next[folder] === true) continue;
    next = { ...next, [folder]: true };
  }
  return next;
}

/**
 * Drops the choices for folders that no longer hold any file, so a deleted
 * or renamed folder does not leave its entry behind for ever.
 */
export function pruneFolders(choices: FolderChoices, files: readonly string[]): FolderChoices {
  const live = new Set<string>();
  for (const file of files) for (const folder of ancestorFolders(file)) live.add(folder);
  const kept = Object.entries(choices).filter(([folder]) => live.has(folder));
  return kept.length === Object.keys(choices).length ? choices : Object.fromEntries(kept);
}

/**
 * `record` with every path key at or under `source` moved to `to`, or dropped
 * when `to` is null (a deletion). Other keys stay. It serves the folder
 * choices and the reading positions alike, both keyed by vault path.
 */
export function remapPathKeys<T>(record: Record<string, T>, source: string, to: string | null): Record<string, T> {
  const inside = (path: string) => path === source || path.startsWith(`${source}/`);
  // Built with fromEntries, not assignment: a path is user text.
  return Object.fromEntries(
    Object.entries(record).flatMap(([path, value]): [string, T][] => {
      if (!inside(path)) return [[path, value]];
      return to === null ? [] : [[`${to}${path.slice(source.length)}`, value]];
    }),
  );
}
