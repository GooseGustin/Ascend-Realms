/**
 * Copying a folder from elsewhere on the computer into a new Realm (#113).
 * These are the shapes both ends share: the preview the confirmation screen
 * shows before anything is copied, and the progress of the copy itself.
 */

/** Warn, and let the user continue, above either of these. */
export const IMPORT_WARN_FILES = 5_000;
/** Warn above this many bytes (500 MB). */
export const IMPORT_WARN_BYTES = 500 * 1024 * 1024;
/** Refuse above this many files. */
export const IMPORT_MAX_FILES = 50_000;
/** Refuse above this many bytes (5 GB). */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024 * 1024;

/** One item the copy will leave behind, with the reason in words. */
export interface ImportSkip {
  /** Path inside the source folder, POSIX separators. */
  path: string;
  reason: string;
}

/** What `POST /api/realm/import/scan` answers: the confirmation screen's facts. */
export interface RealmImportScan {
  /** The folder's own name, the default for the Realm's name. */
  name: string;
  files: number;
  bytes: number;
  skipped: ImportSkip[];
  /** Over the soft limit: show it, and let the user continue. */
  warnings: string[];
  /** Over the hard ceiling: the copy button stays disabled and the route refuses. */
  refusal: string | undefined;
  /** Why the Realm name typed (or the default) cannot be used, such as a name already taken. */
  nameError: string | undefined;
}

/** Where a copy is. `done`, `failed` and `cancelled` are final. */
export type RealmImportState = "running" | "done" | "failed" | "cancelled";

/** What `GET /api/realm/import/:id` answers. */
export interface RealmImportProgress {
  id: string;
  state: RealmImportState;
  filesCopied: number;
  filesTotal: number;
  bytesCopied: number;
  bytesTotal: number;
  /** The new Realm's vault path, once `done`. */
  realm: string | undefined;
  /** In words, once `failed`. */
  error: string | undefined;
  /** Things that went wrong but did not undo the import, such as a refused commit. */
  notes: string[];
}
