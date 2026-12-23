import { useEffect, useRef, useState, type FormEvent } from "react";
import type { RealmImportProgress, RealmImportScan } from "@ascend/shared";
import { api } from "./api";

/** Bytes as the words a person reads: `812 KB`, `1.4 GB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

interface Props {
  onCancel: () => void;
  /** Called with the new Realm's vault path once the copy has finished. */
  onImported: (realmPath: string) => void;
}

type Step =
  | { kind: "path" }
  | { kind: "confirm"; folder: string; scan: RealmImportScan }
  | { kind: "copying"; id: string; progress: RealmImportProgress };

function messageOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message ? caught.message : fallback;
}

/**
 * The "Copy a folder from this computer" flow: a path, then a confirmation
 * screen that says what will be copied and, in plain words, that it is a copy
 * and not a link, then the copy with progress and a cancel. The button that
 * copies stays disabled until the preview has arrived and the name is usable.
 */
export function ImportRealmDialog({ onCancel, onImported }: Props) {
  const [step, setStep] = useState<Step>({ kind: "path" });
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const importedRef = useRef(onImported);
  importedRef.current = onImported;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const check = async (event: FormEvent) => {
    event.preventDefault();
    const path = folder.trim();
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const scan = await api.scanRealmImport(path);
      setName(scan.name);
      setStep({ kind: "confirm", folder: path, scan });
    } catch (caught) {
      setError(messageOf(caught, "Could not read that folder."));
    } finally {
      setBusy(false);
    }
  };

  /** Re-asks the Service whether the typed name is free, when the field loses focus. */
  const recheckName = async () => {
    if (step.kind !== "confirm" || busy) return;
    try {
      const scan = await api.scanRealmImport(step.folder, name);
      if (alive.current) setStep({ kind: "confirm", folder: step.folder, scan });
    } catch (caught) {
      setError(messageOf(caught, "Could not check the name."));
    }
  };

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (step.kind !== "confirm") return;
    setBusy(true);
    setError(null);
    try {
      const progress = await api.startRealmImport(step.folder, name.trim());
      setStep({ kind: "copying", id: progress.id, progress });
    } catch (caught) {
      setError(messageOf(caught, "Could not start the copy."));
    } finally {
      setBusy(false);
    }
  };

  const copyingId = step.kind === "copying" ? step.id : null;
  useEffect(() => {
    if (!copyingId) return;
    const timer = setInterval(() => {
      void api
        .realmImportProgress(copyingId)
        .then((progress) => {
          if (!alive.current) return;
          if (progress.state === "running") {
            setStep({ kind: "copying", id: copyingId, progress });
            return;
          }
          clearInterval(timer);
          if (progress.state === "done" && progress.realm) {
            importedRef.current(progress.realm);
          } else {
            setError(
              progress.state === "cancelled"
                ? "The copy was cancelled. Nothing was added to your vault."
                : (progress.error ?? "The copy failed. Nothing was added to your vault."),
            );
            setStep({ kind: "path" });
          }
        })
        .catch((caught: unknown) => {
          clearInterval(timer);
          if (alive.current) {
            setError(messageOf(caught, "Lost track of the copy."));
            setStep({ kind: "path" });
          }
        });
    }, 400);
    return () => clearInterval(timer);
  }, [copyingId]);

  const cancelCopy = async () => {
    if (step.kind !== "copying") return;
    try {
      await api.cancelRealmImport(step.id);
    } catch (caught) {
      setError(messageOf(caught, "Could not cancel the copy."));
    }
  };

  if (step.kind === "copying") {
    const { progress } = step;
    const percent = progress.bytesTotal > 0 ? Math.min(100, (progress.bytesCopied / progress.bytesTotal) * 100) : 0;
    return (
      <div className="overlay" role="dialog" aria-modal="true" aria-label="Copying folder">
        <div className="overlay-card">
          <h2>Copying…</h2>
          <p className="muted">
            {progress.filesCopied.toLocaleString()} of {progress.filesTotal.toLocaleString()} files,{" "}
            {formatBytes(progress.bytesCopied)} of {formatBytes(progress.bytesTotal)}.
          </p>
          <div className="import-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
            <div className="import-progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="overlay-actions">
            <button className="ghost-button" type="button" onClick={() => void cancelCopy()}>
              Cancel copy
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (step.kind === "confirm") {
    const { scan } = step;
    const blocked = scan.refusal !== undefined || scan.nameError !== undefined || name.trim() === "";
    return (
      <div className="overlay" role="dialog" aria-modal="true" aria-label="Copy a folder into a new Realm">
        <form className="overlay-card" onSubmit={start}>
          <h2>Copy this folder into a new Realm</h2>
          <label htmlFor="import-name">Realm name</label>
          <input
            id="import-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void recheckName()}
          />
          {scan.nameError && <p className="import-problem">{scan.nameError}</p>}
          <p>
            <strong>{scan.files.toLocaleString()}</strong> files, <strong>{formatBytes(scan.bytes)}</strong>, from{" "}
            <code>{step.folder}</code>.
          </p>
          {scan.refusal && <p className="import-problem">{scan.refusal}</p>}
          {scan.warnings.map((warning) => (
            <p className="import-warning" key={warning}>
              {warning}
            </p>
          ))}
          <p>
            This creates a new Realm containing a <strong>copy</strong> of the folder. The original is not touched and is
            not linked, so edits in either place never appear in the other. Dot-folders and symlinks are skipped. Your
            vault&rsquo;s git history will include the copy. Deleting this Realm later goes to the Trash and never touches
            the original.
          </p>
          <details className="import-skipped" open={scan.skipped.length > 0 && scan.skipped.length <= 8}>
            <summary>
              {scan.skipped.length === 0 ? "Nothing is skipped" : `${scan.skipped.length.toLocaleString()} skipped`}
            </summary>
            <ul>
              {scan.skipped.map((item) => (
                <li key={item.path}>
                  <code>{item.path}</code> <span className="muted">{item.reason}</span>
                </li>
              ))}
            </ul>
          </details>
          {error && <p className="import-problem">{error}</p>}
          <div className="overlay-actions">
            <button className="ghost-button" type="button" onClick={() => setStep({ kind: "path" })}>
              Back
            </button>
            <button className="primary-button" type="submit" disabled={blocked || busy}>
              Copy into new Realm
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Copy a folder from this computer">
      <form className="overlay-card" onSubmit={check}>
        <h2>Copy a folder from this computer</h2>
        <p className="muted">
          Paste the full path of a folder, for example <code>C:\Users\you\Notes</code>. You will see what would be
          copied before anything is.
        </p>
        <label htmlFor="import-folder">Folder path</label>
        <input id="import-folder" autoFocus value={folder} onChange={(event) => setFolder(event.target.value)} />
        {error && <p className="import-problem">{error}</p>}
        <div className="overlay-actions">
          <button className="ghost-button" type="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="primary-button" type="submit" disabled={busy || folder.trim() === ""}>
            {busy ? "Checking…" : "Check folder"}
          </button>
        </div>
      </form>
    </div>
  );
}
