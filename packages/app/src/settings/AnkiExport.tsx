import { useEffect, useId, useState, type FormEvent } from "react";
import type { Realm } from "@ascend/shared";
import { ApiError } from "../api";

/** What an export hands back: the file, the name the Service gave it, and how many Cards it holds. */
export interface AnkiExportResult {
  blob: Blob;
  filename: string;
  cards: number;
}

/** What the page needs from the Service; a seam so tests need no server. */
export interface AnkiExportClient {
  exportAnki: (scope: "realm" | "folder" | "note", path: string, format: "apkg" | "csv") => Promise<AnkiExportResult>;
  realmFolders: (realm: string) => Promise<{ folders: string[] }>;
}

type Scope = "realm" | "folder" | "note";

function messageOf(caught: unknown): string {
  return caught instanceof ApiError || caught instanceof Error ? caught.message : "Something went wrong";
}

/** Hands the file to the browser as a download. */
function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The click starts the download synchronously; the URL can go on the next turn.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Settings → Export: write a Realm's, a folder's or a note's Cards to an Anki
 * `.apkg` or a CSV (#81).
 *
 * The Service builds the file and writes nothing into the vault; the page
 * picks the scope and starts the download. Errors stay inline with the
 * Service's own words, including "No Cards in that scope." for an empty one.
 */
export function AnkiExport({
  realms,
  files,
  selectedRealm,
  client,
  save = saveFile,
}: {
  realms: Realm[];
  /** Every note in the vault, vault-relative, to pick a note from. */
  files: string[];
  /** The Realm in front, the default. */
  selectedRealm?: string | undefined;
  client: AnkiExportClient;
  /** Starts the download; a seam for tests. */
  save?: ((blob: Blob, filename: string) => void) | undefined;
}) {
  // Core holds the Inbox and Daily Notes; Cards live in the other Realms.
  const targets = realms.filter((realm) => realm.path !== "Core");
  const fallback = targets.find((realm) => realm.path === selectedRealm)?.path ?? targets[0]?.path ?? "";
  const [realm, setRealm] = useState(fallback);
  const [scope, setScope] = useState<Scope>("realm");
  const [target, setTarget] = useState("");
  const [format, setFormat] = useState<"apkg" | "csv">("apkg");
  const [folders, setFolders] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const realmId = useId();
  const scopeId = useId();
  const targetId = useId();
  const formatId = useId();

  const notes = files.filter((file) => file.startsWith(`${realm}/`) && file.toLowerCase().endsWith(".md"));
  const options = scope === "folder" ? folders : notes;

  useEffect(() => {
    if (scope !== "folder" || !realm) return;
    let current = true;
    client
      .realmFolders(realm)
      .then((result) => {
        if (current) setFolders(result.folders);
      })
      .catch((caught: unknown) => {
        if (current) setError(messageOf(caught));
      });
    return () => {
      current = false;
    };
  }, [client, realm, scope]);

  const path = scope === "realm" ? realm : target;
  const ready = path !== "" && realm !== "" && !busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const result = await client.exportAnki(scope, path, format);
      save(result.blob, result.filename);
      setDone(`Exported ${result.cards} ${result.cards === 1 ? "Card" : "Cards"} to ${result.filename}.`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="realm-settings">
      <p className="text-[11px] text-[var(--ink-dim)] mb-3">
        Export Cards to Anki as an .apkg (one deck per note, images included) or a CSV of front, back and the note
        path. Review history is not exported. Nothing is written into your vault.
      </p>
      <form className="anki-import-form" onSubmit={(event) => void submit(event)}>
        <div className="anki-import-field">
          <label htmlFor={realmId}>Realm</label>
          <select
            id={realmId}
            className="layout-editor-select"
            value={realm}
            disabled={busy}
            onChange={(event) => {
              setRealm(event.target.value);
              setTarget("");
              setError(null);
              setDone(null);
            }}
          >
            {targets.map((entry) => (
              <option key={entry.path} value={entry.path}>
                {entry.name}
              </option>
            ))}
          </select>
        </div>
        <div className="anki-import-field">
          <label htmlFor={scopeId}>Export</label>
          <select
            id={scopeId}
            className="layout-editor-select"
            value={scope}
            disabled={busy}
            onChange={(event) => {
              setScope(event.target.value as Scope);
              setTarget("");
              setError(null);
              setDone(null);
            }}
          >
            <option value="realm">The whole Realm</option>
            <option value="folder">A folder</option>
            <option value="note">A note</option>
          </select>
        </div>
        {scope !== "realm" && (
          <div className="anki-import-field">
            <label htmlFor={targetId}>{scope === "folder" ? "Folder" : "Note"}</label>
            <select
              id={targetId}
              className="layout-editor-select"
              value={target}
              disabled={busy}
              onChange={(event) => {
                setTarget(event.target.value);
                setError(null);
                setDone(null);
              }}
            >
              <option value="">{scope === "folder" ? "Choose a folder" : "Choose a note"}</option>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="anki-import-field">
          <label htmlFor={formatId}>Format</label>
          <select
            id={formatId}
            className="layout-editor-select"
            value={format}
            disabled={busy}
            onChange={(event) => setFormat(event.target.value as "apkg" | "csv")}
          >
            <option value="apkg">Anki package (.apkg)</option>
            <option value="csv">CSV (.csv), without images</option>
          </select>
        </div>
        {error && (
          <p className="text-xs text-[var(--danger)]" role="alert">
            {error}
          </p>
        )}
        {done && (
          <p className="text-xs text-[var(--ink)]" role="status">
            {done}
          </p>
        )}
        <div>
          <button type="submit" className="primary-button compact" disabled={!ready}>
            {busy ? "Exporting…" : "Download"}
          </button>
        </div>
      </form>
    </div>
  );
}
