import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Pencil, Trash2, X } from "lucide-react";
import type { Realm } from "@ascend/shared";
import { api, ApiError } from "../api";
import { LayoutEditor } from "./LayoutEditor";
import { AnkiExport, type AnkiExportClient } from "./AnkiExport";
import { AnkiImport, type AnkiImportClient } from "./AnkiImport";
import { type TrashClient, TrashSettings } from "./TrashSettings";
import { defaultGitSettingsClient, GitSettings, type GitSettingsClient } from "./GitSettings";
import type { LayoutEntry } from "../layout";
import { WIDGET_CATALOGUE, type CatalogueWidget } from "./widgetCatalogue";

/** The id of a Realm row's Layout panel, for the header's `aria-controls`. */
function layoutId(realm: string): string {
  return `realm-layout-${realm.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** The pages of Settings, as tabs across its header. */
export type SettingsPage = "realms" | "trash" | "import" | "export" | "git" | "focus";

/**
 * Settings → Realms: each Realm as a collapsible row. The collapsed row
 * renames or deletes the Realm; expanding it shows the Realm's Layout
 * (ADR-0035). One row is expanded at a time, and Settings opens on the
 * Realm in front.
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
  anki,
  ankiExport,
  onImported,
  gitSettings,
  onPrivateChanged,
  selectedRealm,
  onSaveLayout,
  catalogue = WIDGET_CATALOGUE,
}: {
  realms: Realm[];
  /** The Realm in front, whose row opens expanded. */
  selectedRealm?: string | undefined;
  /** Writes a Realm's Layout and refreshes the Realm page; rejects with the reason. */
  onSaveLayout: (realm: string, widgets: LayoutEntry[]) => Promise<void>;
  /** The widgets Add widget offers; the app's own catalogue unless a test supplies one. */
  catalogue?: readonly CatalogueWidget[] | undefined;
  /** Every vault file, to say how many notes a delete takes with it. */
  files: string[];
  /**
   * Resolves once the rename is written and the workspace reloaded, with the
   * Realm's new path when the caller knows it; rejects with the reason.
   */
  onRename: (realm: string, name: string) => Promise<string | void>;
  onDelete: (realm: string) => Promise<void>;
  /** Switches the page to Focus settings. */
  onShowFocus: () => void;
  onClose: () => void;
  /** The Service's trash, for Settings → Trash. */
  trash: TrashClient;
  /** Reloads the workspace after a restore. */
  onRestored: () => Promise<void>;
  initialPage?: "realms" | "trash" | "import" | "export" | "git" | undefined;
  /** The Service's Anki import, for Settings → Import; the app's own client unless a test supplies one. */
  anki?: AnkiImportClient | undefined;
  /** The Service's Anki export, for Settings → Export; the app's own client unless a test supplies one. */
  ankiExport?: AnkiExportClient | undefined;
  /** Reloads the workspace after an import wrote notes. */
  onImported?: (() => void) | undefined;
  /** The Service's git settings and Private list, for Settings → Git; the app's own client unless a test supplies one. */
  gitSettings?: GitSettingsClient | undefined;
  /** Refreshes the explorer's lock icons after the Private list changed. */
  onPrivateChanged?: (() => void) | undefined;
}) {
  const [page, setPage] = useState<"realms" | "trash" | "import" | "export" | "git">(initialPage);
  /** The one Realm whose Layout is showing; Settings opens on the Realm in front. */
  const [expanded, setExpanded] = useState<string | null>(selectedRealm ?? null);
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
    void run(async () => {
      const to = await onRename(realm, next);
      // The open row follows its Realm to the new path, as App follows the
      // Realm in front, so a rename does not quietly close the Layout.
      setExpanded((current) => (current === realm ? (typeof to === "string" ? to : next) : current));
    });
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
        ) : page === "git" ? (
          <GitSettings
            client={gitSettings ?? defaultGitSettingsClient}
            files={files}
            realms={realms.map((realm) => realm.path)}
            onChanged={onPrivateChanged}
          />
        ) : page === "import" ? (
          <AnkiImport realms={realms} selectedRealm={selectedRealm} client={anki ?? api} onImported={onImported} />
        ) : page === "export" ? (
          <AnkiExport realms={realms} files={files} selectedRealm={selectedRealm} client={ankiExport ?? api} />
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
                const isExpanded = expanded === realm.path;
                const swatch = (
                  <span
                    className="realm-settings-swatch"
                    style={{
                      background: typeof view?.background === "string" ? view.background : undefined,
                      borderColor: typeof view?.accent === "string" ? view.accent : undefined,
                    }}
                    aria-hidden="true"
                  />
                );
                return (
                  <li key={realm.path} className={`realm-settings-item ${isExpanded ? "expanded" : ""}`}>
                  <div className="realm-settings-row">
                    {open !== null && swatch}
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
                        {/* The header toggles the Layout. Rename and Delete sit
                            beside it, not inside it, so they never toggle it. */}
                        <button
                          type="button"
                          className="realm-settings-toggle"
                          aria-expanded={isExpanded}
                          aria-controls={isExpanded ? layoutId(realm.path) : undefined}
                          aria-label={`${realm.name} (${notes} ${notes === 1 ? "note" : "notes"}), Layout`}
                          onClick={() => setExpanded(isExpanded ? null : realm.path)}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                          )}
                          {swatch}
                          <span className="flex-1 min-w-0 text-left">
                            <span className="text-sm text-[var(--ink)] font-medium">{realm.name}</span>
                            <span className="ml-2 font-mono text-[10px] text-[var(--ink-dim)]">
                              {notes} {notes === 1 ? "note" : "notes"}
                            </span>
                          </span>
                        </button>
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
                  </div>
                  {isExpanded && (
                    <div id={layoutId(realm.path)}>
                      <LayoutEditor
                        realm={realm}
                        catalogue={catalogue}
                        onSave={(widgets) => onSaveLayout(realm.path, widgets)}
                      />
                    </div>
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
    ["import", "Import"],
    ["export", "Export"],
    ["git", "Git"],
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
