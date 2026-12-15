import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Pencil, Trash2, X } from "lucide-react";
import type { Realm } from "@ascend/shared";
import { ApiError } from "../api";
import { type TrashClient, TrashSettings } from "./TrashSettings";

/** The pages of Settings, as tabs across its header. */
export type SettingsPage = "realms" | "trash" | "focus";

/**
 * Settings → Realms: rename or delete a Realm.
 *
 * Both act on the Realm's folder through the Service, which carries links,
 * pins and the remembered view across a rename, and sends a deleted Realm to
 * Ascend's trash rather than destroying it. Deleting still asks first, inline
 * and in words that say how much goes with it, never through a browser dialog
 * (HANDOFF.md §6.4). Core holds the Daily Notes and the Inbox, so it offers
 * neither action.
 *
 * The same dialog also holds Settings → Trash, where a deleted Realm can be
 * restored; Focus settings is its own dialog and is reached through the tabs.
 */
export function RealmSettings({
  realms,
  files,
  onRename,
  onDelete,
  onShowFocus,
  onClose,
  trash,
  onRestored,
  initialPage = "realms",
}: {
  realms: Realm[];
  /** Every vault file, to say how many notes a delete takes with it. */
  files: string[];
  /** Resolves once the rename is written and the workspace reloaded; rejects with the reason. */
  onRename: (realm: string, name: string) => Promise<void>;
  onDelete: (realm: string) => Promise<void>;
  /** Switches the page to Focus settings. */
  onShowFocus: () => void;
  onClose: () => void;
  /** The Service's trash, for Settings → Trash. */
  trash: TrashClient;
  /** Reloads the workspace after a restore. */
  onRestored: () => Promise<void>;
  initialPage?: "realms" | "trash" | undefined;
}) {
  const [page, setPage] = useState<"realms" | "trash">(initialPage);
  /** The Realm whose row is open for renaming or confirming a delete. */
  const [editing, setEditing] = useState<{ realm: string; mode: "rename" | "delete" } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Focus moves into the dialog when it opens, so Escape reaches it and the
  // keyboard starts here rather than on the gear behind the overlay.
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setEditing(null);
    } catch (caught) {
      setError(caught instanceof ApiError || caught instanceof Error ? caught.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const submitRename = (event: FormEvent, realm: string) => {
    event.preventDefault();
    const next = name.trim();
    if (!next || next === realm) {
      setEditing(null);
      return;
    }
    void run(() => onRename(realm, next));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (editing) setEditing(null);
    else onClose();
  };

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="overlay outline-none"
      role="dialog"
      aria-modal="true"
      aria-label="Realm settings"
      onKeyDown={onKeyDown}
    >
      <div className="focus-settings">
        <header className="flex items-center justify-between gap-3 px-5 py-3 border-b border-[var(--ink-line)]">
          <SettingsTabs
            current={page}
            onShow={(next) => {
              if (next === "focus") onShowFocus();
              else setPage(next);
            }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            title="Close"
            className="w-7 h-7 rounded grid place-items-center text-[var(--ink-dim)] hover:text-[var(--ink)] hover:bg-[var(--page-2)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {page === "trash" ? (
          <TrashSettings client={trash} onRestored={onRestored} />
        ) : (
          <div className="realm-settings">
            <p className="text-[11px] text-[var(--ink-dim)] mb-3">
              Renaming moves the Realm's folder and updates links to it. Deleting moves it to the trash, from
              where it can be restored.
            </p>
            {error && (
              <p className="text-xs text-[var(--danger)] mb-2" role="alert">
                {error}
              </p>
            )}
            <ul className="flex flex-col gap-1">
              {realms.map((realm) => {
                const core = realm.path === "Core";
                const open = editing?.realm === realm.path ? editing.mode : null;
                const view = realm.config.view as { background?: unknown; accent?: unknown } | undefined;
                const notes = files.filter((file) => file.startsWith(`${realm.path}/`)).length;
                return (
                  <li key={realm.path} className="realm-settings-row">
                    <span
                      className="realm-settings-swatch"
                      style={{
                        background: typeof view?.background === "string" ? view.background : undefined,
                        borderColor: typeof view?.accent === "string" ? view.accent : undefined,
                      }}
                      aria-hidden="true"
                    />
                    {open === "rename" ? (
                      <form className="flex items-center gap-2 flex-1" onSubmit={(event) => submitRename(event, realm.path)}>
                        <input
                          autoFocus
                          aria-label={`New name for ${realm.path}`}
                          className="realm-settings-input"
                          value={name}
                          onChange={(event) => setName(event.target.value)}
                          disabled={busy}
                        />
                        <button type="submit" className="primary-button compact" disabled={busy}>
                          Rename
                        </button>
                        <button type="button" className="ghost-button compact" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </form>
                    ) : open === "delete" ? (
                      <div className="flex items-center gap-2 flex-1 flex-wrap">
                        <span className="text-xs text-[var(--ink)]">
                          Move <strong>{realm.path}</strong> and its {notes} {notes === 1 ? "note" : "notes"} to the
                          trash?
                        </span>
                        <button
                          type="button"
                          className="danger-button compact"
                          disabled={busy}
                          onClick={() => void run(() => onDelete(realm.path))}
                        >
                          Delete Realm
                        </button>
                        <button type="button" className="ghost-button compact" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="flex-1 min-w-0">
                          <span className="text-sm text-[var(--ink)] font-medium">{realm.name}</span>
                          <span className="ml-2 font-mono text-[10px] text-[var(--ink-dim)]">
                            {notes} {notes === 1 ? "note" : "notes"}
                          </span>
                        </span>
                        {core ? (
                          <span className="text-[11px] text-[var(--ink-dim)]">Holds the Daily Notes and Inbox</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="ghost-button compact inline-flex items-center gap-1"
                              aria-label={`Rename ${realm.path}`}
                              onClick={() => {
                                setError(null);
                                setName(realm.path);
                                setEditing({ realm: realm.path, mode: "rename" });
                              }}
                            >
                              <Pencil className="w-3 h-3" /> Rename
                            </button>
                            <button
                              type="button"
                              className="ghost-button compact inline-flex items-center gap-1 realm-settings-delete"
                              aria-label={`Delete ${realm.path}`}
                              onClick={() => {
                                setError(null);
                                setEditing({ realm: realm.path, mode: "delete" });
                              }}
                            >
                              <Trash2 className="w-3 h-3" /> Delete
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

/** The Settings pages, as tabs across the header. */
export function SettingsTabs({
  current,
  onShow,
}: {
  current: SettingsPage;
  onShow: (page: SettingsPage) => void;
}) {
  const pages: Array<[SettingsPage, string]> = [
    ["realms", "Realms"],
    ["trash", "Trash"],
    ["focus", "Focus"],
  ];
  return (
    <nav className="settings-tabs" aria-label="Settings pages">
      {pages.map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-current={current === id ? "page" : undefined}
          className={current === id ? "active" : ""}
          onClick={() => onShow(id)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
