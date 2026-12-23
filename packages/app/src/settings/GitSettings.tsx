import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Folder, Lock, Plus } from "lucide-react";
import { COMMIT_FREQUENCIES, isCommitFrequency, type CommitFrequency, type GitStatus, type PrivateAddResult } from "@ascend/shared";
import { api, ApiError } from "../api";
import { foldersIn } from "../explorer/DestinationPicker";

/** What the Git page needs from the Service; a seam so tests need no server. */
export interface GitSettingsClient {
  status: () => Promise<GitStatus>;
  settings: () => Promise<{ commitFrequency: CommitFrequency }>;
  setSettings: (commitFrequency: CommitFrequency) => Promise<{ commitFrequency: CommitFrequency }>;
  privatePaths: () => Promise<{ paths: string[] }>;
  addPrivate: (path: string) => Promise<PrivateAddResult>;
  removePrivate: (path: string) => Promise<{ removed: boolean }>;
}

/**
 * The app's own client. Asking for status here probes for the git program, so
 * a git installed after the Service started is noticed when this page opens.
 */
export const defaultGitSettingsClient: GitSettingsClient = {
  status: () => api.git.status(true),
  settings: api.git.settings,
  setSettings: api.git.setSettings,
  privatePaths: api.privatePaths,
  addPrivate: api.addPrivate,
  removePrivate: api.removePrivate,
};

/** Where a person can get git; shown only when git is missing. */
const INSTALL_URL = "https://git-scm.com/downloads";

const FREQUENCY_LABELS: Record<CommitFrequency, string> = {
  "on-save": "On every save",
  "5m": "Every 5 minutes",
  "15m": "Every 15 minutes",
  "60m": "Every hour",
  "on-quit": "When Ascend quits",
  manual: "Only when I commit",
};

function messageOf(caught: unknown): string {
  return caught instanceof ApiError || caught instanceof Error ? caught.message : "Something went wrong";
}

/** What a dialog on this page is asking, or reporting. */
type Ask =
  | { kind: "add"; path: string }
  | { kind: "remove"; path: string }
  | { kind: "added"; result: PrivateAddResult };

/**
 * Settings → Git: the commit frequency and the Private list.
 *
 * Private means not committed and not pushed, and, once the Steward exists,
 * not shown to it. Earlier commits keep earlier copies, so adding and removing
 * both ask first in an in-app dialog (never a browser one) and say so.
 * The Service cannot tell the app beforehand whether git tracks a path, so
 * Add always asks, and a path that was tracked gets a second note saying what
 * happened to it. Without git installed the page is one plain line: the
 * Private list still lives in `.gitignore`, but nothing here would act on it.
 */
export function GitSettings({
  client,
  files,
  realms,
  onChanged,
}: {
  client: GitSettingsClient;
  /** Every vault file; the picker derives the folders from it. */
  files: string[];
  /** Realm paths, so a Realm with no notes yet can still be picked. */
  realms: string[];
  /** Called after the Private list changed, so the explorer's lock icons follow. */
  onChanged?: (() => void) | undefined;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [frequency, setFrequency] = useState<CommitFrequency | null>(null);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await client.status();
      setStatus(next);
      if (!next.available) return;
      const [settings, listed] = await Promise.all([client.settings(), client.privatePaths()]);
      setFrequency(settings.commitFrequency);
      setPaths(listed.paths);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const changeFrequency = (value: string) => {
    if (!isCommitFrequency(value)) return;
    const previous = frequency;
    setFrequency(value);
    void run(async () => {
      try {
        setFrequency((await client.setSettings(value)).commitFrequency);
      } catch (caught) {
        setFrequency(previous);
        throw caught;
      }
    });
  };

  const confirmAdd = (path: string) => {
    setAsk(null);
    void run(async () => {
      const result = await client.addPrivate(path);
      setPaths((await client.privatePaths()).paths);
      onChanged?.();
      if (result.tracked) setAsk({ kind: "added", result });
    });
  };

  const confirmRemove = (path: string) => {
    setAsk(null);
    void run(async () => {
      await client.removePrivate(path);
      setPaths((await client.privatePaths()).paths);
      onChanged?.();
    });
  };

  if (status === null) {
    return (
      <div className="realm-settings">
        {error ? (
          <p className="text-xs text-[var(--danger)]" role="alert">
            {error}
          </p>
        ) : (
          <p className="text-xs text-[var(--ink-dim)]">Checking for git…</p>
        )}
      </div>
    );
  }

  if (!status.available) {
    return (
      <div className="realm-settings">
        <p className="text-xs text-[var(--ink-dim)]">
          Git is not installed, so history and backup are off. Ascend works fully without it.{" "}
          <a className="underline" href={INSTALL_URL} target="_blank" rel="noreferrer">
            How to install
          </a>
        </p>
      </div>
    );
  }

  return (
    <div className="realm-settings">
      <p className="text-[11px] text-[var(--ink-dim)] mb-3">
        Ascend saves your history with git. A Private file, folder or Realm is not committed and not pushed,
        and is hidden from the Steward once it exists. Commits made before it was marked Private keep their
        earlier copies.
      </p>
      {error && (
        <p className="text-xs text-[var(--danger)] mb-2" role="alert">
          {error}
        </p>
      )}

      <div className="realm-settings-row mb-3">
        <label htmlFor="git-commit-frequency" className="text-sm text-[var(--ink)] flex-1">
          Commit frequency
        </label>
        <select
          id="git-commit-frequency"
          className="realm-settings-input"
          value={frequency ?? ""}
          disabled={busy || frequency === null}
          onChange={(event) => changeFrequency(event.target.value)}
        >
          {COMMIT_FREQUENCIES.map((value) => (
            <option key={value} value={value}>
              {FREQUENCY_LABELS[value]}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center justify-between gap-3 mb-2">
        <h3 className="text-sm font-semibold text-[var(--ink)]">Private paths</h3>
        <button
          type="button"
          className="ghost-button compact inline-flex items-center gap-1"
          disabled={busy}
          onClick={() => setPicking(true)}
        >
          <Plus className="w-3 h-3" /> Add
        </button>
      </div>
      {paths === null ? (
        <p className="text-xs text-[var(--ink-dim)]">Reading the list…</p>
      ) : paths.length === 0 ? (
        <p className="text-xs text-[var(--ink-dim)]">Nothing is Private.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {paths.map((path) => (
            <li key={path} className="realm-settings-row">
              <Lock className="w-3.5 h-3.5 flex-none text-[var(--ink-dim)]" aria-hidden="true" />
              <span className="flex-1 min-w-0 text-sm text-[var(--ink)] truncate font-mono" title={path}>
                {path}
              </span>
              <button
                type="button"
                className="ghost-button compact"
                aria-label={`Remove ${path} from Private`}
                disabled={busy}
                onClick={() => setAsk({ kind: "remove", path })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {picking && (
        <PrivatePicker
          files={files}
          realms={realms}
          taken={paths ?? []}
          onCancel={() => setPicking(false)}
          onPick={(path) => {
            setPicking(false);
            setAsk({ kind: "add", path });
          }}
        />
      )}

      {ask?.kind === "add" && (
        <ConfirmDialog
          title={`Make ${ask.path} Private?`}
          confirmLabel="Make Private"
          onConfirm={() => confirmAdd(ask.path)}
          onCancel={() => setAsk(null)}
        >
          It will stop being committed and pushed, and the Steward will not see it. If it was committed
          before, git stops tracking it from now on, but commits already made keep their earlier copies.
        </ConfirmDialog>
      )}
      {ask?.kind === "remove" && (
        <ConfirmDialog
          title={`Stop keeping ${ask.path} Private?`}
          confirmLabel="Remove"
          onConfirm={() => confirmRemove(ask.path)}
          onCancel={() => setAsk(null)}
        >
          The next auto-save will commit it, and it will be pushed to your remote with the rest of the vault.
        </ConfirmDialog>
      )}
      {ask?.kind === "added" && (
        <ConfirmDialog
          title={`${ask.result.path} is now Private`}
          confirmLabel="Got it"
          onConfirm={() => setAsk(null)}
          onCancel={() => setAsk(null)}
        >
          {ask.result.untracked
            ? "Git had been tracking it and has stopped. Commits already made, and anything already pushed, keep earlier copies."
            : `Git had been tracking it and could not stop${ask.result.message ? `: ${ask.result.message}` : "."} Earlier commits keep earlier copies.`}
        </ConfirmDialog>
      )}
    </div>
  );
}

/** A small in-app yes/no, in the style of the vault's other modals. */
function ConfirmDialog({
  title,
  confirmLabel,
  children,
  onConfirm,
  onCancel,
}: {
  title: string;
  confirmLabel: string;
  children: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);
  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="picker-head">
          <h2>{title}</h2>
        </header>
        <p className="px-[18px] py-3 text-xs text-[var(--ink-dim)]">{children}</p>
        <footer className="picker-foot">
          <span />
          <div className="picker-actions">
            <button className="ghost-button" type="button" onClick={onCancel}>
              Cancel
            </button>
            <button className="primary-button" type="button" onClick={onConfirm}>
              {confirmLabel}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

/** Lists every Realm, folder and file in the vault that is not already on the list. */
function PrivatePicker({
  files,
  realms,
  taken,
  onPick,
  onCancel,
}: {
  files: string[];
  realms: string[];
  taken: string[];
  onPick: (path: string) => void;
  onCancel: () => void;
}) {
  const [filter, setFilter] = useState("");
  const options = useMemo(() => {
    const folders = foldersIn(files, realms).map((path) => ({ path, folder: true }));
    const notes = files.map((path) => ({ path, folder: false }));
    return [...folders, ...notes]
      .filter((option) => !taken.includes(option.path))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [files, realms, taken]);
  const shown = options.filter((option) => option.path.toLowerCase().includes(filter.trim().toLowerCase()));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="modal picker"
        role="dialog"
        aria-modal="true"
        aria-label="Choose what to make Private"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="picker-head">
          <h2>Choose what to make Private</h2>
          <input
            autoFocus
            aria-label="Filter the vault"
            className="realm-settings-input mt-2 w-full"
            placeholder="Filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </header>
        <div className="picker-list" role="listbox" aria-label="Vault paths">
          {shown.length === 0 && <p className="muted small picker-empty">Nothing matches.</p>}
          {shown.map((option) => (
            <button
              key={`${option.folder ? "d" : "f"}:${option.path}`}
              type="button"
              role="option"
              aria-selected={false}
              className="picker-row"
              onClick={() => onPick(option.path)}
            >
              {option.folder ? (
                <Folder className="w-3.5 h-3.5 shrink-0 text-[var(--ink-dim)]" />
              ) : (
                <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--ink-dim)]" />
              )}
              <span className="picker-name">{option.path.split("/").pop()}</span>
              <span className="picker-path">{option.path}</span>
            </button>
          ))}
        </div>
        <footer className="picker-foot">
          <span />
          <div className="picker-actions">
            <button className="ghost-button" type="button" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
