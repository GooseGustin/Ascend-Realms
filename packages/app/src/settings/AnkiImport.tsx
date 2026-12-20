import { useId, useRef, useState, type FormEvent } from "react";
import type { AnkiImportReport, AnkiImportTally, Realm } from "@ascend/shared";
import { ApiError } from "../api";

/** What the page needs from the Service; a seam so tests need no server. */
export interface AnkiImportClient {
  importAnki: (realm: string, file: File) => Promise<AnkiImportReport>;
}

function messageOf(caught: unknown): string {
  return caught instanceof ApiError || caught instanceof Error ? caught.message : "Something went wrong";
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

function Tallies({ label, items }: { label: string; items: AnkiImportTally[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <ul className="anki-import-tally">
          {items.map((item) => (
            <li key={item.name}>
              {item.name}: {item.count}
            </li>
          ))}
        </ul>
      </dd>
    </div>
  );
}

/** What an import did, as a list a screen reader reads in order. */
export function AnkiImportReportView({ report }: { report: AnkiImportReport }) {
  return (
    <section className="anki-import-report" aria-label="Import report">
      <p className="text-xs text-[var(--ink)] mb-2" role="status">
        Imported {plural(report.notes, "note")} ({plural(report.cards, "Card")}) into {report.realm}
        {report.existing > 0 ? `; ${report.existing} already there` : ""}.
      </p>
      <dl className="anki-import-facts">
        <div>
          <dt>Decks</dt>
          <dd>
            {report.decks.length === 0 ? (
              "No new lines."
            ) : (
              <ul className="anki-import-tally">
                {report.decks.map((deck) => (
                  <li key={deck.path}>
                    <span className="font-mono">{deck.path}</span>: {plural(deck.notes, "line")}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        <div>
          <dt>Cards</dt>
          <dd>{report.cards}</dd>
        </div>
        <div>
          <dt>Media</dt>
          <dd>
            {report.media} new{report.mediaReused > 0 ? `, ${report.mediaReused} already stored` : ""}
            {report.mediaSkipped > 0 ? `, ${report.mediaSkipped} skipped` : ""}
          </dd>
        </div>
        <div>
          <dt>Reviews</dt>
          <dd>
            {report.reviews} imported{report.reviewsExisting > 0 ? `, ${report.reviewsExisting} already in the log` : ""}
          </dd>
        </div>
        <Tallies label="Other note types (first two fields)" items={report.otherNoteTypes} />
        <Tallies label="Notes skipped" items={report.skippedNotes} />
        <Tallies label="Reviews skipped" items={report.reviewsSkipped} />
      </dl>
    </section>
  );
}

/**
 * Settings → Import: bring an Anki deck, with its review history, into a Realm
 * (#80).
 *
 * The Service reads the `.apkg` or CSV and writes ordinary notes, so the page
 * only picks the file and the Realm and shows what came of it. Errors stay on
 * the page, inline, with the Service's own words: an export in Anki's newer
 * format says how to export it again.
 */
export function AnkiImport({
  realms,
  selectedRealm,
  client,
  onImported,
}: {
  realms: Realm[];
  /** The Realm in front, the default target. */
  selectedRealm?: string | undefined;
  client: AnkiImportClient;
  /** Called once an import wrote something, so the workspace reloads. */
  onImported?: (() => void) | undefined;
}) {
  // Core holds the Inbox and Daily Notes; Cards live in the other Realms.
  const targets = realms.filter((realm) => realm.path !== "Core");
  const fallback = targets.find((realm) => realm.path === selectedRealm)?.path ?? targets[0]?.path ?? "";
  const [realm, setRealm] = useState(fallback);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AnkiImportReport | null>(null);
  const realmId = useId();
  const fileId = useId();
  const input = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || !realm || busy) return;
    setBusy(true);
    setError(null);
    setReport(null);
    try {
      const result = await client.importAnki(realm, file);
      setReport(result);
      if (result.notes > 0 || result.reviews > 0) onImported?.();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setReport(null);
    setError(null);
    setFile(null);
    if (input.current) input.current.value = "";
  };

  return (
    <div className="realm-settings">
      <p className="text-[11px] text-[var(--ink-dim)] mb-3">
        Import an Anki deck (.apkg) or a CSV of front, back and optional tags. Each deck becomes a note under the
        Realm&apos;s Decks folder, and an .apkg&apos;s review history is written to the Review Log. Importing the
        same file again adds nothing twice. In Anki, export with &quot;Support older Anki versions&quot; ticked.
      </p>
      {report ? (
        <>
          <AnkiImportReportView report={report} />
          <button type="button" className="ghost-button compact mt-3" onClick={reset}>
            Import another
          </button>
        </>
      ) : (
        <form className="anki-import-form" onSubmit={(event) => void submit(event)}>
          <div className="anki-import-field">
            <label htmlFor={fileId}>Anki file</label>
            <input
              ref={input}
              id={fileId}
              type="file"
              accept=".apkg,.csv,.tsv,.txt"
              disabled={busy}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setError(null);
              }}
            />
          </div>
          <div className="anki-import-field">
            <label htmlFor={realmId}>Realm</label>
            <select
              id={realmId}
              className="layout-editor-select"
              value={realm}
              disabled={busy}
              onChange={(event) => setRealm(event.target.value)}
            >
              {targets.map((target) => (
                <option key={target.path} value={target.path}>
                  {target.name}
                </option>
              ))}
            </select>
          </div>
          {error && (
            <p className="text-xs text-[var(--danger)]" role="alert">
              {error}
            </p>
          )}
          {busy && (
            <p className="text-xs text-[var(--ink-dim)]" role="status">
              Importing… large decks can take a minute.
            </p>
          )}
          <div>
            <button type="submit" className="primary-button compact" disabled={!file || !realm || busy}>
              {busy ? "Importing…" : "Import"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
