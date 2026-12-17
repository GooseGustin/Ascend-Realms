import { useEffect, useState, type FormEvent } from "react";
import { ShieldBan } from "lucide-react";
import type { AlwaysBlockedList } from "@ascend/shared";
import { api, ApiError } from "../api";
import { AddSite } from "./AddSite";

/**
 * The Always-Blocked section of Focus settings (issue #15, ADR-0032): the
 * sites blocked at all times, in or out of a Dungeon, which no Preset or
 * Realm allowlist reopens.
 *
 * The list shown is the one the Service enforces, not the file: a line
 * deleted from `Core/Blocklist.md` stays blocked, and is marked so here
 * rather than hidden. Adding writes the file and applies at once. There is
 * no way to remove a site yet; that needs the Lock Passphrase and a 24-hour
 * wait, which a later ticket adds. Because an addition cannot be taken back
 * from here, it is confirmed inline first, never through a browser dialog.
 */

/** The slice of the client this section uses; a seam for tests. */
export interface AlwaysBlockedClient {
  list: () => Promise<AlwaysBlockedList>;
  add: (site: string) => Promise<AlwaysBlockedList>;
}

function messageOf(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  return caught instanceof Error ? caught.message : "Something went wrong";
}

/** The Always-Blocked List, as a section of the Focus settings page. */
export function AlwaysBlocked({
  revision = 0,
  client = api.alwaysBlocked,
}: {
  /** Moves when the vault may have changed, e.g. after a rescan; the list is read again. */
  revision?: number;
  client?: AlwaysBlockedClient;
}) {
  const [list, setList] = useState<AlwaysBlockedList | undefined>(undefined);
  const [pending, setPending] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let current = true;
    client
      .list()
      .then((result) => {
        if (current) {
          setList(result);
          setError(undefined);
        }
      })
      .catch((caught: unknown) => {
        if (current) setError(`Could not read the Always-Blocked List: ${messageOf(caught)}`);
      });
    return () => {
      current = false;
    };
  }, [client, revision]);

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    setBusy(true);
    setError(undefined);
    try {
      setList(await client.add(pending));
      setPending(undefined);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const removed = new Set(list?.removedFromFile ?? []);

  return (
    <section aria-labelledby="focus-always-blocked" className="focus-settings-always flex flex-col gap-1.5">
      <h3
        id="focus-always-blocked"
        className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)] inline-flex items-center gap-1"
      >
        <ShieldBan className="w-3.5 h-3.5" /> Always-Blocked List
      </h3>
      <p className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
        Sites blocked at all times, in or out of a Dungeon. No Preset or Realm allowlist reopens them.
        Adding a site applies at once. Kept in Core/Blocklist.md.
      </p>

      {error && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {error}
        </p>
      )}

      {list && list.sites.length === 0 && (
        <p className="text-[11px] text-[var(--ink-dim)]">Nothing is always blocked yet.</p>
      )}
      {list && list.sites.length > 0 && (
        <ul aria-label="Always-blocked sites" className="flex flex-col gap-1">
          {list.sites.map((site) => (
            <li key={site} className="flex items-baseline gap-2">
              <span className="flex-1 min-w-0 truncate font-mono text-xs text-[var(--ink)]">{site}</span>
              {removed.has(site) && (
                <span className="text-[10px] text-[var(--ink-dim)]">Removed from Core/Blocklist.md, still blocked</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {removed.size > 0 && (
        <p className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
          Deleting a line from the file does not unblock a site. Removing one will need the Lock
          Passphrase and a 24-hour wait.
        </p>
      )}

      {pending ? (
        <form
          onSubmit={(event) => void confirm(event)}
          aria-label={`Always block ${pending}`}
          className="flex flex-col gap-1.5 rounded-md border border-[var(--ink-line)] bg-[var(--page-2)] p-2"
        >
          <p className="text-[11px] text-[var(--ink)] leading-relaxed">
            Block <span className="font-mono">{pending}</span> and every subdomain of it at all times? You cannot
            remove it from here: removing a site will need the Lock Passphrase and a 24-hour wait.
          </p>
          <div className="flex gap-1.5 justify-end">
            <button type="button" className="ghost-button compact" onClick={() => setPending(undefined)} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="primary-button compact" disabled={busy}>
              Block it
            </button>
          </div>
        </form>
      ) : (
        <AddSite
          label="Always block a site"
          disabled={busy || list === undefined}
          onAdd={(host) => {
            // A site the file lost may be added again: that writes it back.
            if (list?.sites.includes(host) && !removed.has(host)) return false;
            setPending(host);
            return true;
          }}
        />
      )}
    </section>
  );
}
