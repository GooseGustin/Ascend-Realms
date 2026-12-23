import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Plus, ShieldBan, Trash2, X } from "lucide-react";
import type { Preset, PresetBlock, ProtectionGap } from "@ascend/shared";
import { normaliseHost, presetBlocks } from "@ascend/shared";
import { api, ApiError } from "../api";
import { ProtectionGaps } from "./ProtectionGaps";
import { SettingsTabs } from "../settings/RealmSettings";

/**
 * Focus settings: one page for every blocking rule (Stage 2 spec, stories
 * 45–47), reached from the Dungeon launcher's "Edit Presets…" link and from Settings.
 *
 * Presets live in `Core/Presets.md`, and every edit here is written to it at
 * once. A discrete change — adding a site, switching it between Hard and
 * Soft, removing it — saves on the spot; a text field saves when it is left
 * or Enter is pressed, the way ticking a checkbox saves and typing waits.
 * The page reads the list back from the Service after each write, and again
 * whenever `revision` moves, which is how a hand edit made in Obsidian shows
 * up after a rescan.
 *
 * Deleting asks inline, never through a browser dialog (HANDOFF.md §6.4).
 * The Always-Blocked List gets its own section beside the Presets when it
 * ships; the space for it is already here. Protection Gaps (issue #22) sit
 * below both, across the page, because they report on every rule at once.
 */

/** The slice of the client this page uses; a seam for tests. */
export interface PresetClient {
  list: () => Promise<{ presets: Preset[] }>;
  create: (preset: Preset) => Promise<{ presets: Preset[] }>;
  update: (name: string, preset: Preset) => Promise<{ presets: Preset[] }>;
  remove: (name: string) => Promise<{ presets: Preset[] }>;
}

const MAX_MINUTES = 480;

function messageOf(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  return caught instanceof Error ? caught.message : "Something went wrong";
}

/** A Preset's lists rebuilt from its blocked sites, each classified exactly once. */
function withBlocks(preset: Preset, blocks: PresetBlock[]): Preset {
  return {
    ...preset,
    blocklist: blocks.map((block) => block.host),
    hard: blocks.filter((block) => block.kind === "hard").map((block) => block.host),
    soft: blocks.filter((block) => block.kind === "soft").map((block) => block.host),
  };
}

/** The first "New Preset", "New Preset 2", … that no Preset holds yet. */
export function freshPresetName(presets: Preset[]): string {
  const taken = new Set(presets.map((preset) => preset.name.toLowerCase()));
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? "New Preset" : `New Preset ${index}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

const inputClass =
  "w-full rounded border border-[var(--ink-line)] bg-[var(--page-2)] text-[var(--ink)] text-xs px-2 py-1.5";
const labelClass = "flex flex-col gap-1 text-[10px] uppercase tracking-wide text-[var(--ink-dim)]";

/** An input that adds one site to a list, rejecting what is not a hostname. */
function AddSite({
  label,
  disabled,
  onAdd,
}: {
  label: string;
  disabled: boolean;
  onAdd: (host: string) => boolean;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const submit = () => {
    if (!value.trim()) return;
    const host = normaliseHost(value);
    if (!host) {
      setError(`"${value.trim()}" is not a site`);
      return;
    }
    if (onAdd(host)) {
      setValue("");
      setError(undefined);
    } else {
      setError(`${host} is already listed`);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-1.5">
        <input
          aria-label={label}
          value={value}
          placeholder="example.com"
          disabled={disabled}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
          className={`${inputClass} font-mono`}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="button" className="ghost-button compact shrink-0" onClick={submit} disabled={disabled}>
          Add
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  );
}

/** One Preset's editor. Keyed by name, so switching Preset starts its drafts afresh. */
function PresetEditor({
  preset,
  presets,
  busy,
  onSave,
  onDelete,
  onChoose,
}: {
  preset: Preset;
  presets: Preset[];
  busy: boolean;
  onSave: (next: Preset) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onChoose: (() => void) | undefined;
}) {
  const [name, setName] = useState(preset.name);
  const [phrase, setPhrase] = useState(preset.phrase ?? "");
  const [minutes, setMinutes] = useState(preset.suggestedMinutes === undefined ? "" : String(preset.suggestedMinutes));
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);

  // A Preset made a moment ago opens with its placeholder name selected,
  // ready to be typed over.
  useEffect(() => {
    if (preset.name.startsWith("New Preset")) nameInput.current?.select();
  }, [preset.name]);

  // A hand edit arriving with a rescan refreshes fields the user is not in.
  useEffect(() => setPhrase(preset.phrase ?? ""), [preset.phrase]);
  useEffect(
    () => setMinutes(preset.suggestedMinutes === undefined ? "" : String(preset.suggestedMinutes)),
    [preset.suggestedMinutes],
  );

  const blocks = presetBlocks(preset);

  const commitName = async () => {
    const trimmed = name.trim();
    if (trimmed === preset.name) return;
    if (!trimmed) {
      setFieldError("A Preset needs a name");
      return;
    }
    if (presets.some((item) => item !== preset && item.name.toLowerCase() === trimmed.toLowerCase())) {
      setFieldError(`A Preset called "${trimmed}" already exists`);
      return;
    }
    setFieldError(undefined);
    await onSave({ ...preset, name: trimmed });
  };

  const commitPhrase = async () => {
    const next = phrase.trim() ? phrase.trim() : undefined;
    if (next === preset.phrase) return;
    setFieldError(undefined);
    await onSave({ ...preset, phrase: next });
  };

  const commitMinutes = async () => {
    const trimmed = minutes.trim();
    const next = trimmed ? Number(trimmed) : undefined;
    if (next !== undefined && (!Number.isInteger(next) || next < 1 || next > MAX_MINUTES)) {
      setFieldError(`A suggested duration is 1 to ${MAX_MINUTES} whole minutes`);
      return;
    }
    if (next === preset.suggestedMinutes) return;
    setFieldError(undefined);
    await onSave({ ...preset, suggestedMinutes: next });
  };

  /** Enter in a text field commits it, as leaving the field does. */
  const commitOnEnter = (commit: () => Promise<void>) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    }
  };

  const setKind = (host: string, kind: PresetBlock["kind"]) =>
    void onSave(withBlocks(preset, blocks.map((block) => (block.host === host ? { host, kind } : block))));

  const confirmDelete = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await onDelete())) setConfirmingDelete(false);
  };

  return (
    <div className="flex flex-col gap-4" aria-label={`Edit ${preset.name}`} role="group">
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <label className={labelClass}>
          Name
          <input
            ref={nameInput}
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void commitName()}
            onKeyDown={commitOnEnter(commitName)}
            className={`${inputClass} normal-case tracking-normal`}
            autoComplete="off"
          />
        </label>
        <label className={labelClass}>
          Suggested minutes
          <input
            type="number"
            min={1}
            max={MAX_MINUTES}
            value={minutes}
            placeholder="50"
            disabled={busy}
            onChange={(event) => setMinutes(event.target.value)}
            onBlur={() => void commitMinutes()}
            onKeyDown={commitOnEnter(commitMinutes)}
            className={`${inputClass} font-mono normal-case tracking-normal`}
          />
        </label>
      </div>

      <label className={labelClass}>
        Phrase
        <input
          value={phrase}
          placeholder="I am choosing distraction over my goal"
          disabled={busy}
          onChange={(event) => setPhrase(event.target.value)}
          onBlur={() => void commitPhrase()}
          onKeyDown={commitOnEnter(commitPhrase)}
          className={`${inputClass} normal-case tracking-normal`}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="normal-case tracking-normal text-[11px] text-[var(--ink-dim)]">
          Typed to end a Dungeon early or to pass a Soft Block. Leave it empty to ask for nothing.
        </span>
      </label>

      {fieldError && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {fieldError}
        </p>
      )}

      <section aria-label="Blocked sites" className="flex flex-col gap-1.5">
        <h4 className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">Blocked sites</h4>
        <p className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
          A Hard Block never loads during a Dungeon. A Soft Block asks for the phrase, then opens for
          ten minutes.
        </p>
        {blocks.length === 0 ? (
          <p className="text-[11px] text-[var(--ink-dim)]">Nothing blocked yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {blocks.map((block) => (
              <li key={block.host} className="flex items-center gap-2">
                <span className="flex-1 min-w-0 truncate font-mono text-xs text-[var(--ink)]">{block.host}</span>
                <div role="group" aria-label={`How ${block.host} is blocked`} className="flex gap-1">
                  {(["hard", "soft"] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={block.kind === kind}
                      className={`ghost-button compact ${block.kind === kind ? "active" : ""}`}
                      disabled={busy}
                      onClick={() => block.kind !== kind && setKind(block.host, kind)}
                    >
                      {kind === "hard" ? "Hard" : "Soft"}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  aria-label={`Stop blocking ${block.host}`}
                  title="Remove"
                  className="w-6 h-6 rounded grid place-items-center text-[var(--ink-dim)] hover:text-[var(--danger)] cursor-pointer"
                  disabled={busy}
                  onClick={() => void onSave(withBlocks(preset, blocks.filter((item) => item.host !== block.host)))}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <AddSite
          label="Block a site"
          disabled={busy}
          onAdd={(host) => {
            if (blocks.some((block) => block.host === host)) return false;
            void onSave(withBlocks(preset, [...blocks, { host, kind: "hard" }]));
            return true;
          }}
        />
      </section>

      <section aria-label="Allowed sites" className="flex flex-col gap-1.5">
        <h4 className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">Allowed sites</h4>
        <p className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
          Open during the Dungeon, together with the Realm&rsquo;s own allowlist. Nothing here reopens
          an Always-Blocked site.
        </p>
        {preset.allowlist.length === 0 ? (
          <p className="text-[11px] text-[var(--ink-dim)]">Only the Realm&rsquo;s allowlist.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {preset.allowlist.map((host) => (
              <li key={host} className="flex items-center gap-2">
                <span className="flex-1 min-w-0 truncate font-mono text-xs text-[var(--ink)]">{host}</span>
                <button
                  type="button"
                  aria-label={`Stop allowing ${host}`}
                  title="Remove"
                  className="w-6 h-6 rounded grid place-items-center text-[var(--ink-dim)] hover:text-[var(--danger)] cursor-pointer"
                  disabled={busy}
                  onClick={() => void onSave({ ...preset, allowlist: preset.allowlist.filter((item) => item !== host) })}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <AddSite
          label="Allow a site"
          disabled={busy}
          onAdd={(host) => {
            if (preset.allowlist.includes(host)) return false;
            void onSave({ ...preset, allowlist: [...preset.allowlist, host] });
            return true;
          }}
        />
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ink-line)] pt-3">
        {onChoose && (
          <button type="button" className="primary-button compact" onClick={onChoose} disabled={busy}>
            Use in the launcher
          </button>
        )}
        {!confirmingDelete ? (
          <button
            type="button"
            className="ghost-button compact inline-flex items-center gap-1 ml-auto"
            onClick={() => setConfirmingDelete(true)}
            disabled={busy}
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        ) : (
          <form
            onSubmit={(event) => void confirmDelete(event)}
            aria-label={`Delete ${preset.name}`}
            className="ml-auto flex flex-wrap items-center gap-1.5"
          >
            <span className="text-[11px] text-[var(--ink)]">
              Delete {preset.name} from Core/Presets.md?
            </span>
            <button type="button" className="ghost-button compact" onClick={() => setConfirmingDelete(false)} disabled={busy}>
              Keep it
            </button>
            <button type="submit" className="primary-button compact" disabled={busy}>
              Delete
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

/** The Focus settings page, drawn over the workspace. */
export function FocusSettings({
  revision = 0,
  onClose,
  onChoose,
  onChanged,
  client = api.presets,
  gapRevision = 0,
  loadGaps,
  onShowPage,
}: {
  /** Present when opened from the gear: shows the Settings tabs, and switches to another page. */
  onShowPage?: ((page: "realms" | "trash" | "import" | "export" | "git") => void) | undefined;
  /** Moves on every `protection.gap` event, so the Protection Gaps list reads again. */
  gapRevision?: number;
  /** Reads the Protection Gaps; a seam for tests, defaulting to the Service. */
  loadGaps?: (() => Promise<{ gaps: ProtectionGap[] }>) | undefined;
  /** Moves when the vault may have changed, e.g. after a rescan; the list is read again. */
  revision?: number;
  onClose: () => void;
  /** Present when opened from the launcher: picks a Preset there and closes the page. */
  onChoose?: ((name: string) => void) | undefined;
  /** Told after every successful write, so the launcher can read the list again. */
  onChanged?: (() => void) | undefined;
  client?: PresetClient;
}) {
  const [presets, setPresets] = useState<Preset[] | undefined>(undefined);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const accept = useCallback((next: Preset[], select?: string) => {
    setPresets(next);
    setSelected((current) => {
      const wanted = select ?? current;
      return next.some((preset) => preset.name === wanted) ? wanted : next[0]?.name;
    });
  }, []);

  useEffect(() => {
    let current = true;
    client
      .list()
      .then((result) => {
        if (current) {
          accept(result.presets);
          setError(undefined);
        }
      })
      .catch((caught: unknown) => {
        if (current) setError(`Could not read Core/Presets.md: ${messageOf(caught)}`);
      });
    return () => {
      current = false;
    };
  }, [client, accept, revision]);

  /** Runs one write; resolves to whether it landed. */
  const write = async (action: () => Promise<{ presets: Preset[] }>, select?: string): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      accept((await action()).presets, select);
      onChanged?.();
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const preset = presets?.find((item) => item.name === selected);

  const create = () => {
    const name = freshPresetName(presets ?? []);
    void write(
      () =>
        client.create({
          name,
          allowlist: [],
          blocklist: [],
          hard: [],
          soft: [],
          phrase: undefined,
          suggestedMinutes: undefined,
        }),
      name,
    );
  };

  // Escape is handled on the page itself so it never reaches the workspace.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onClose();
  };

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Focus settings" onKeyDown={onKeyDown}>
      <div className="focus-settings">
        <header className="flex items-center justify-between gap-3 px-5 py-3 border-b border-[var(--ink-line)]">
          {onShowPage && (
            <SettingsTabs current="focus" onShow={(page) => page !== "focus" && onShowPage(page)} />
          )}
          <div className={onShowPage ? "flex-1" : ""}>
            <h2 className={onShowPage ? "sr-only" : "text-base font-semibold text-[var(--ink)]"}>Focus settings</h2>
            <p className="text-[11px] text-[var(--ink-dim)]">
              Every blocking rule, in one place. Presets are kept in Core/Presets.md.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Focus settings"
            title="Close"
            className="w-7 h-7 rounded grid place-items-center text-[var(--ink-dim)] hover:text-[var(--ink)] hover:bg-[var(--page-2)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="focus-settings-body">
          <section aria-labelledby="focus-presets" className="focus-settings-presets">
            <nav aria-label="Presets" className="flex flex-col gap-1">
              <h3 id="focus-presets" className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)] mb-1">
                Presets
              </h3>
              {presets?.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  aria-current={item.name === selected ? "true" : undefined}
                  className={`focus-preset ${item.name === selected ? "active" : ""}`}
                  onClick={() => setSelected(item.name)}
                >
                  <span className="truncate">{item.name}</span>
                  <span className="font-mono text-[10px] text-[var(--ink-dim)] shrink-0">
                    {presetBlocks(item).length} blocked
                    {item.suggestedMinutes ? ` · ${item.suggestedMinutes}m` : ""}
                  </span>
                </button>
              ))}
              {presets?.length === 0 && (
                <p className="text-[11px] text-[var(--ink-dim)]">No Presets yet.</p>
              )}
              <button
                type="button"
                className="ghost-button compact inline-flex items-center gap-1 mt-1 self-start"
                onClick={create}
                disabled={busy || presets === undefined}
              >
                <Plus className="w-3.5 h-3.5" /> New Preset
              </button>
            </nav>

            <div className="min-w-0">
              {error && (
                <p role="alert" className="text-xs text-[var(--danger)] mb-3">
                  {error}
                </p>
              )}
              {preset ? (
                <PresetEditor
                  key={preset.name}
                  preset={preset}
                  presets={presets ?? []}
                  busy={busy}
                  onSave={(next) => write(() => client.update(preset.name, next), next.name)}
                  onDelete={() => write(() => client.remove(preset.name))}
                  onChoose={onChoose ? () => onChoose(preset.name) : undefined}
                />
              ) : presets !== undefined ? (
                <p className="text-xs text-[var(--ink-dim)]">
                  A Preset is a set of rules a Dungeon runs under: sites it blocks, Hard or Soft, sites
                  it allows, and the phrase that lets you leave.
                </p>
              ) : null}
            </div>
          </section>

          {/* The Always-Blocked List (ADR-0032) lands here, beside the
              Presets, so the difference between instant and delayed rules is
              visible on one page. */}
          <section aria-labelledby="focus-always-blocked" className="focus-settings-always">
            <h3
              id="focus-always-blocked"
              className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)] inline-flex items-center gap-1"
            >
              <ShieldBan className="w-3.5 h-3.5" /> Always-Blocked List
            </h3>
            <p className="mt-1 text-[11px] text-[var(--ink-dim)] leading-relaxed">
              Sites and categories blocked at all times, in or out of a Dungeon. Adding applies at
              once; removing waits for the Lock Passphrase and 24 hours. Not built yet.
            </p>
          </section>

          <ProtectionGaps revision={gapRevision} {...(loadGaps ? { load: loadGaps } : {})} />
        </div>
      </div>
    </div>
  );
}
