import { useState, type FormEvent } from "react";
import { FolderPlus } from "lucide-react";
import { describeError } from "../api";
import { PanelFrame } from "./PanelFrame";

/**
 * Ported from the prototype (ADR-0027). It creates in the **current Realm**
 * with no picker — the user is standing in the Realm they mean, and
 * docs/stage1-ui-design.md §5 settled that asking is friction already designed
 * away once for Realm creation.
 */
export function NewProjectPanel({
  realm,
  onCreate,
  onClose,
}: {
  realm: string;
  onCreate: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  // A failure keeps the panel open with the name still typed, and says why,
  // rather than closing as though the project had been made.
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await onCreate(trimmed);
      setName("");
      onClose();
    } catch (caught) {
      const report = describeError(caught, "Could not create the project");
      setFailed(report.hint ? `${report.message} ${report.hint}` : report.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelFrame
      title="New project"
      subtitle={`${realm}/Projects/`}
      icon={<FolderPlus className="w-3.5 h-3.5" />}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label htmlFor="project-name" className="text-xs text-[var(--ink-dim)]">
          Name
        </label>
        <input
          id="project-name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="onboarding-flow"
          className="w-full h-9 px-3 text-sm rounded-lg border border-[var(--ink-line)] bg-[var(--page-2)] text-[var(--ink)] placeholder:text-[var(--ink-dim)] focus:outline-none focus:border-[var(--accent)]"
        />

        <p className="text-xs text-[var(--ink-dim)] leading-relaxed">
          A project is a folder with an <code className="font-mono">index.md</code>, so it stays an
          ordinary part of the vault. Task counts roll up from every note inside it.
        </p>

        {failed && (
          <p className="text-xs text-[var(--danger)]" role="alert">
            {failed}
          </p>
        )}

        <button
          type="submit"
          disabled={!name.trim() || busy}
          className="h-9 rounded-lg bg-[var(--accent)] text-white font-semibold text-sm cursor-pointer disabled:opacity-50 disabled:cursor-default hover:brightness-110"
        >
          {busy ? "Creating…" : `Create in ${realm}`}
        </button>
      </form>
    </PanelFrame>
  );
}
