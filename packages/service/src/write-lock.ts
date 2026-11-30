import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

/**
 * Per-file write locks.
 *
 * One Service process is not one writer. Request handlers interleave at every
 * `await`, so two ticks on different tasks in one note could both read the
 * original file, and the second write dropped the first. Every
 * read-modify-write of a vault file runs inside {@link withFileLocks}, which
 * queues it behind any other operation holding the same file.
 *
 * Two rules keep this free of deadlock:
 *
 * - An operation that writes several files names them all up front, and the
 *   locks are taken in one fixed order (sorted by key). Two operations that
 *   share files therefore always contend for the lowest shared file first.
 * - The locks are reentrant within one operation. A module that already holds
 *   a file may call another module that locks the same file, such as
 *   `fileInboxItem` calling `createTask`, without waiting on itself.
 *
 * Taking a file the operation does not yet hold, from inside a locked
 * section, would break the fixed order. {@link withFileLocks} refuses that
 * rather than risk a deadlock; an operation that only learns its files after
 * reading, as `completeTask` does, reads first, locks the whole set, and
 * re-reads under the lock.
 */

/** The tail of each file's queue: resolves when the current holder releases. */
const queues = new Map<string, Promise<void>>();

/** The keys the current async call chain holds, so nested calls do not wait on themselves. */
const held = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * The key a path is locked under. Windows paths are case-insensitive, so two
 * spellings of one file must queue together.
 */
export function lockKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function acquire(key: string): Promise<() => void> {
  const previous = queues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  queues.set(key, tail);
  await previous;
  return () => {
    release();
    // The last holder clears its entry, so the map does not grow with every
    // file ever written.
    if (queues.get(key) === tail) queues.delete(key);
  };
}

/**
 * Runs `run` while holding the write lock of every path in `filePaths`.
 *
 * Paths are absolute filesystem paths. Locks are taken in sorted key order
 * and released when `run` settles, whether it resolved or threw.
 */
export async function withFileLocks<T>(filePaths: string[], run: () => Promise<T>): Promise<T> {
  const outer = held.getStore() ?? new Set<string>();
  const wanted = [...new Set(filePaths.map(lockKey))].sort();
  const missing = wanted.filter((key) => !outer.has(key));
  if (missing.length === 0) return run();
  if (outer.size > 0) {
    // A second acquisition from inside a locked section is out of order by
    // construction, and could deadlock against an operation holding these.
    throw new Error(`Write lock taken out of order for ${missing.join(", ")}`);
  }

  const releases: Array<() => void> = [];
  try {
    for (const key of missing) releases.push(await acquire(key));
    return await held.run(new Set([...outer, ...missing]), run);
  } finally {
    for (const release of releases.reverse()) release();
  }
}

/** {@link withFileLocks} for one file. */
export function withFileLock<T>(filePath: string, run: () => Promise<T>): Promise<T> {
  return withFileLocks([filePath], run);
}
