import type { ConflictChoice, GitConflict } from "@ascend/shared";
import React from "react";

/** What the resolver needs from the Service (ADR-0039); the app passes `api.git`, a test passes a fake. */
export interface ConflictClient {
  conflicts: () => Promise<{ ok: boolean; conflicts?: GitConflict[]; message?: string }>;
  resolve: (choices: Record<string, ConflictChoice>) => Promise<{ ok: boolean; message: string; pushed: boolean }>;
}

interface ConflictResolverProps {
  client: ConflictClient;
  /** Called once the choices are applied, so the caller reloads the git status and the notes. */
  onResolved: () => void;
}

const CHOICES: Array<{ value: ConflictChoice; label: string }> = [
  { value: "mine", label: "Keep this computer's version" },
  { value: "theirs", label: "Keep the other computer's version" },
  { value: "both", label: "Keep both (the other one is saved as a separate note)" },
];

/** One plain sentence saying how this note conflicted. */
function describe(conflict: GitConflict): string {
  if (conflict.hereExists && conflict.thereExists) return "Changed on both computers.";
  if (conflict.hereExists) return "Changed here, and deleted on the other computer.";
  return "Deleted here, and changed on the other computer.";
}

function Preview({ title, text, exists }: { title: string; text: string | undefined; exists: boolean }) {
  let body = text;
  if (!exists) body = "This note does not exist on this side.";
  else if (text === undefined) body = "No preview, because this is not a text note.";
  return (
    <div className="min-w-0 flex-1">
      <div className="text-xs font-semibold text-[var(--ink-dim)] mb-1">{title}</div>
      <pre className="text-xs whitespace-pre-wrap break-words max-h-32 overflow-auto rounded-md border border-[var(--realm-hairline)] p-2 bg-[var(--realm-wash)]">
        {body}
      </pre>
    </div>
  );
}

/**
 * Lists the notes sync halted on and lets the user choose, for each, which
 * version to keep. Nothing is applied until every note has a choice, and the
 * Service applies them all at once (ADR-0039).
 */
export function ConflictResolver({ client, onResolved }: ConflictResolverProps) {
  const [conflicts, setConflicts] = React.useState<GitConflict[] | undefined>(undefined);
  const [choices, setChoices] = React.useState<Record<string, ConflictChoice>>({});
  const [error, setError] = React.useState<string | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    client
      .conflicts()
      .then((result) => {
        if (cancelled) return;
        if (result.ok && result.conflicts) setConflicts(result.conflicts);
        else setError(result.message ?? "The conflicted notes could not be listed.");
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const complete = conflicts !== undefined && conflicts.every((conflict) => choices[conflict.path] !== undefined);

  const apply = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await client.resolve(choices);
      if (result.ok) onResolved();
      else setError(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  if (conflicts === undefined) {
    return <p className="text-sm text-[var(--ink-dim)]">{error ?? "Loading the conflicted notes…"}</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {conflicts.map((conflict) => (
        <fieldset key={conflict.path} className="border border-[var(--realm-hairline)] rounded-md p-3">
          <legend className="text-sm font-semibold px-1 break-all">{conflict.path}</legend>
          <p className="text-xs text-[var(--ink-dim)] mb-2">{describe(conflict)}</p>
          <div className="flex gap-2 mb-3">
            <Preview title="This computer" text={conflict.herePreview} exists={conflict.hereExists} />
            <Preview title="The other computer" text={conflict.therePreview} exists={conflict.thereExists} />
          </div>
          {CHOICES.map((choice) => (
            <label key={choice.value} className="flex items-center gap-2 text-sm py-0.5">
              <input
                type="radio"
                name={`conflict-${conflict.path}`}
                checked={choices[conflict.path] === choice.value}
                onChange={() => setChoices((current) => ({ ...current, [conflict.path]: choice.value }))}
              />
              {choice.label}
            </label>
          ))}
        </fieldset>
      ))}
      {error && <p className="text-sm text-[var(--danger)]">{error}</p>}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void apply()}
          disabled={!complete || busy}
          className="px-4 py-2 text-sm rounded-md bg-[var(--realm-accent)] text-white font-semibold hover:brightness-110 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          {busy ? "Applying…" : "Apply my choices"}
        </button>
      </div>
    </div>
  );
}
