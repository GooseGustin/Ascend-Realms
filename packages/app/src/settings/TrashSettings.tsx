import { useCallback, useEffect, useState } from "react";
import { FileText, Folder, Inbox, RotateCcw } from "lucide-react";
import type { TrashEntry } from "@ascend/shared";
import { ApiError } from "../api";

/** What the Trash page needs from the Service; a seam so tests need no server. */
export interface TrashClient {
  list: () => Promise<TrashEntry[]>;
  restore: (id: string) => Promise<{ ok: boolean; message: string }>;
  empty: () => Promise<{ purged: number; failed: number }>;
}

/** "15 Dec, 12:01", or with the year when it is not this one. */
function when(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

function messageOf(caught: unknown): string {
  return caught instanceof ApiError || caught instanceof Error ? caught.message : "Something went wrong";
}

/**
 * Settings → Trash: what Ascend has deleted, with a way back.
 *
 * Deleted notes, folders, Realms and Inbox items wait in the vault cache's
 * trash before going on to the OS trash after the retention period, so the
 * Recycle Bin alone does not show them. Restore puts an entry back at its
 * original path; the Service refuses when something new lives there, and that
 * reason is shown rather than anything being overwritten. Empty asks first,
 * inline, and even then only moves things to the Recycle Bin.
 */
export function TrashSettings({
  client,
  onRestored,
}: {
  client: TrashClient;
  /** Reloads the workspace once something is back in the vault. */
  onRestored: () => Promise<void>;
}) {
  const [entries, setEntries] = useState<TrashEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setEntries(await client.list());
    } catch (caught) {
      setEntries([]);
      setError(messageOf(caught));
    }
  }, [client]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const done = await work();
      if (done) setNotice(done);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
      setConfirmEmpty(false);
      await refresh();
    }
  };

  const restore = (entry: TrashEntry) =>
    run(async () => {
      const result = await client.restore(entry.id);
      if (!result.ok) throw new Error(result.message);
      await onRestored();
      return `Restored ${entry.originalPath}.`;
    });

  const empty = () =>
    run(async () => {
      const { purged, failed } = await client.empty();
      if (failed > 0) throw new Error(`${failed} could not be moved to the Recycle Bin; they stay here.`);
      return `Moved ${purged} ${purged === 1 ? "item" : "items"} to the Recycle Bin.`;
    });

  const count = entries?.length ?? 0;

  return (
    <div className="realm-settings">
      <div className="flex items-start justify-between gap-3 mb-3">
        <p className="text-[11px] text-[var(--ink-dim)]">
          Deleted notes, folders and Realms wait here before moving on to the Recycle Bin, after 15 days by
          default. They live in the vault's <span className="font-mono">.ascend/trash</span> folder.
        </p>
        {count > 0 && !confirmEmpty && (
          <button
            type="button"
            className="ghost-button compact realm-settings-delete flex-none"
            disabled={busy}
            onClick={() => setConfirmEmpty(true)}
          >
            Empty trash
          </button>
        )}
      </div>
      {confirmEmpty && (
        <div className="realm-settings-row mb-2 flex-wrap">
          <span className="text-xs text-[var(--ink)] flex-1">
            Move all {count} {count === 1 ? "item" : "items"} to the Recycle Bin now?
          </span>
          <button type="button" className="danger-button compact" disabled={busy} onClick={() => void empty()}>
            Empty trash
          </button>
          <button type="button" className="ghost-button compact" onClick={() => setConfirmEmpty(false)}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p className="text-xs text-[var(--danger)] mb-2" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="text-xs text-[var(--ink-dim)] mb-2" role="status">
          {notice}
        </p>
      )}
      {entries === null ? (
        <p className="text-xs text-[var(--ink-dim)]">Reading the trash…</p>
      ) : count === 0 ? (
        <p className="text-xs text-[var(--ink-dim)]">The trash is empty.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {entries.map((entry) => {
            const Icon = entry.kind === "folder" ? Folder : entry.kind === "inbox-block" ? Inbox : FileText;
            const realm = entry.kind === "folder" && !entry.originalPath.includes("/");
            return (
              <li key={entry.id} className="realm-settings-row">
                <Icon className="w-3.5 h-3.5 flex-none text-[var(--ink-dim)]" aria-hidden="true" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-[var(--ink)] truncate" title={entry.originalPath}>
                    {entry.kind === "inbox-block" ? "Inbox item" : entry.originalPath}
                    {realm && <span className="ml-2 text-[10px] text-[var(--ink-dim)]">Realm</span>}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--ink-dim)]">
                    Deleted {when(entry.deletedAt)}
                  </span>
                </span>
                <button
                  type="button"
                  className="ghost-button compact inline-flex items-center gap-1"
                  aria-label={`Restore ${entry.kind === "inbox-block" ? "Inbox item" : entry.originalPath}`}
                  disabled={busy}
                  onClick={() => void restore(entry)}
                >
                  <RotateCcw className="w-3 h-3" /> Restore
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
