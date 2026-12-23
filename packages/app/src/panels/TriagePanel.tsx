import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, FolderInput, Inbox, RefreshCw, Trash2 } from "lucide-react";
import type { InboxDestination, InboxItem } from "@ascend/shared";
import { api, ApiError } from "../api";
import { PanelFrame } from "./PanelFrame";
import { ReadAloudBar } from "../speech/ReadAloudBar";
import { READABLE_ATTRIBUTE, ReadSelectionBar } from "../speech/ReadSelectionBar";
import type { SpeechEngine } from "../speech/speechEngine";
import { useReadAloud } from "../speech/useReadAloud";

/**
 * Triage: draining `Core/Inbox.md` one item at a time (ADR-0025, ADR-0031).
 *
 * Each item offers three decisions — file it into a Realm, keep it, or drop it.
 * ADR-0025 makes speed a design constraint, because one inbox for the whole
 * vault means every capture comes through here: the destination picker opens
 * on the current Realm's task list, so filing is one click or one Enter.
 *
 * The Service names items by content hash, not line. When an item has changed
 * underneath (a 409), the list reloads and says so rather than guessing which
 * item was meant.
 */

/** The slice of the client this panel uses; a seam for tests. */
export interface InboxClient {
  list: () => Promise<{ items: InboxItem[]; inboxCount: number }>;
  file: (item: InboxItem, destination: InboxDestination) => Promise<{ inboxCount: number }>;
  keep: (item: InboxItem) => Promise<{ inboxCount: number }>;
  drop: (item: InboxItem) => Promise<{ inboxCount: number }>;
}

interface DestinationOption {
  key: string;
  label: string;
  group: "Task lists" | "Projects" | "Notes";
  destination: InboxDestination;
}

/**
 * Every place an item can be filed, derived from the file list the app already
 * holds: each Realm's `Tasks.md`, each project's `index.md`, and every other
 * note. A Markdown vault has no other registry of destinations to ask.
 */
export function destinationsFor(realms: string[], files: string[]): DestinationOption[] {
  const taskLists = realms.map<DestinationOption>((realm) => ({
    key: `realm:${realm}`,
    label: `${realm} · Tasks.md`,
    group: "Task lists",
    destination: { kind: "realm-tasks", realm },
  }));
  const projects: DestinationOption[] = [];
  const notes: DestinationOption[] = [];
  for (const file of files) {
    const parts = file.split("/");
    const [realm, folder, project, leaf] = parts;
    if (parts.length === 4 && folder === "Projects" && leaf === "index.md" && realm && project) {
      projects.push({
        key: `project:${realm}/${project}`,
        label: `${realm} · ${project}`,
        group: "Projects",
        destination: { kind: "project", realm, project },
      });
      continue;
    }
    // The inbox cannot be filed into itself, and configuration is not a note.
    if (file === "Core/Inbox.md" || parts.some((part) => part.startsWith("."))) continue;
    if (parts.length === 2 && parts[1] === "Tasks.md") continue;
    notes.push({
      key: `note:${file}`,
      label: file.replace(/\.md$/, ""),
      group: "Notes",
      destination: { kind: "note", path: file },
    });
  }
  return [...taskLists, ...projects, ...notes];
}

const IMAGE_LINE = /^!\[((?:\\.|[^\]\\])*)\]\((https?:\/\/[^)\s]+)\)$/;

/**
 * The lines of an item with each captured image line (`![alt](https://...)`,
 * which the browser extension writes) split out. Only an http(s) address is
 * ever treated as an image, so a `javascript:` or `data:` destination stays
 * plain text. Other lines are kept as they are.
 */
export function splitImageLines(
  text: string,
): Array<{ kind: "text"; text: string } | { kind: "image"; alt: string; src: string }> {
  const parts: Array<{ kind: "text"; text: string } | { kind: "image"; alt: string; src: string }> = [];
  for (const line of text.split("\n")) {
    const match = IMAGE_LINE.exec(line.trim());
    if (match) {
      parts.push({ kind: "image", alt: (match[1] ?? "").replace(/\\(.)/g, "$1"), src: match[2] ?? "" });
      continue;
    }
    const last = parts.at(-1);
    if (last?.kind === "text") last.text += `\n${line}`;
    else parts.push({ kind: "text", text: line });
  }
  return parts;
}

/**
 * A captured image shown as a picture, or as its text when it does not load.
 * The image is the remote site's, never a copy (issue #112), so it can be gone.
 * `no-referrer` keeps the app's address from reaching that site.
 */
function CapturedImage({ alt, src }: { alt: string; src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="text-xs text-[var(--ink-dim)] break-all">
        {alt || src} (image not available)
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={alt || src}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="block max-h-40 max-w-full rounded border border-[var(--ink-line)]"
    />
  );
}

function ItemText({ text }: { text: string }) {
  return (
    <div
      {...{ [READABLE_ATTRIBUTE]: "" }}
      className="text-xs text-[var(--ink)] whitespace-pre-wrap break-words leading-relaxed flex flex-col gap-1.5"
    >
      {splitImageLines(text).map((part, index) =>
        part.kind === "image" ? (
          <CapturedImage key={index} alt={part.alt} src={part.src} />
        ) : (
          <p key={index}>{part.text}</p>
        ),
      )}
    </div>
  );
}

function TriageItem({
  item,
  options,
  defaultKey,
  busy,
  onFile,
  onKeep,
  onDrop,
}: {
  item: InboxItem;
  options: DestinationOption[];
  defaultKey: string;
  busy: boolean;
  onFile: (destination: InboxDestination) => void;
  onKeep: () => void;
  onDrop: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState(defaultKey);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const option = options.find((candidate) => candidate.key === choice);
    if (option) onFile(option.destination);
  };

  const groups = (["Task lists", "Projects", "Notes"] as const)
    .map((group) => ({ group, entries: options.filter((option) => option.group === group) }))
    .filter(({ entries }) => entries.length > 0);

  return (
    <li
      className={`rounded-md border border-[var(--ink-line)] bg-[var(--page-2)] p-2.5 flex flex-col gap-2 ${
        item.reviewedAt ? "opacity-60" : ""
      }`}
      aria-busy={busy}
    >
      <ItemText text={item.text} />
      {item.reviewedAt && (
        <span className="text-[10px] font-mono text-[var(--ink-dim)]">
          kept {item.reviewedAt.replace("T", " ")} · leaves the inbox after 24 hours
        </span>
      )}

      {picking ? (
        <form onSubmit={submit} className="flex flex-col gap-1.5">
          <label className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)]">
            File into
            <select
              autoFocus
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setPicking(false);
              }}
              className="mt-1 w-full rounded border border-[var(--ink-line)] bg-[var(--page)] text-[var(--ink)] text-xs px-1.5 py-1 normal-case tracking-normal"
            >
              {groups.map(({ group, entries }) => (
                <optgroup key={group} label={group}>
                  {entries.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="flex gap-1.5 justify-end">
            <button
              type="button"
              className="ghost-button compact"
              onClick={() => setPicking(false)}
              disabled={busy}
            >
              Cancel
            </button>
            <button type="submit" className="primary-button compact" disabled={busy}>
              File
            </button>
          </div>
        </form>
      ) : (
        <div className="flex gap-1.5 flex-wrap">
          <button
            type="button"
            className="ghost-button compact inline-flex items-center gap-1"
            onClick={() => setPicking(true)}
            disabled={busy}
            title="File into a Realm, a project or a note"
          >
            <FolderInput className="w-3.5 h-3.5" /> File
          </button>
          <button
            type="button"
            className="ghost-button compact inline-flex items-center gap-1"
            onClick={onKeep}
            disabled={busy}
            title="Keep it here; it leaves the inbox for the trash after 24 hours"
          >
            <Check className="w-3.5 h-3.5" /> Keep
          </button>
          <button
            type="button"
            className="ghost-button compact inline-flex items-center gap-1"
            onClick={onDrop}
            disabled={busy}
            title="Drop it to the trash now"
          >
            <Trash2 className="w-3.5 h-3.5" /> Drop
          </button>
        </div>
      )}
    </li>
  );
}

export function TriagePanel({
  realm,
  realms,
  files,
  onInboxChanged,
  onClose,
  client = api.inbox,
  speech,
}: {
  /** The Realm the user is standing in, which is the picker's default. */
  realm: string;
  realms: string[];
  files: string[];
  /** Called after every action with the new untriaged count, so the explorer badge follows. */
  onInboxChanged: (inboxCount: number) => void;
  onClose: () => void;
  client?: InboxClient;
  /** The speech engine for Read aloud; the browser's by default, a fake in tests. */
  speech?: SpeechEngine | null | undefined;
}) {
  const reader = useReadAloud(speech, () => undefined);
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const options = useMemo(() => destinationsFor(realms, files), [realms, files]);
  const defaultKey = options.some((option) => option.key === `realm:${realm}`)
    ? `realm:${realm}`
    : (options[0]?.key ?? "");

  // Held in a ref so a parent passing an inline callback does not make
  // `reload` a new function every render, which would refetch in a loop.
  const notify = useRef(onInboxChanged);
  notify.current = onInboxChanged;

  const reload = useCallback(async () => {
    try {
      const result = await client.list();
      setItems(result.items);
      notify.current(result.inboxCount);
    } catch (error) {
      setItems([]);
      setMessage(error instanceof Error ? error.message : "Unable to read the inbox");
    }
  }, [client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const act = async (item: InboxItem, work: () => Promise<{ inboxCount: number }>) => {
    setBusy(item.hash);
    setMessage(null);
    try {
      const result = await work();
      notify.current(result.inboxCount);
      // Drop the item locally at once rather than wait on the reload, so the
      // next item moves up under the pointer without a flicker.
      setItems((current) => current?.filter((other) => other !== item) ?? null);
      await reload();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setMessage("The inbox changed since it was loaded, so it has been reloaded.");
        await reload();
      } else {
        setMessage(error instanceof Error ? error.message : "That did not work");
      }
    } finally {
      setBusy(null);
    }
  };

  const untriaged = items?.filter((item) => !item.reviewedAt) ?? [];
  const kept = items?.filter((item) => item.reviewedAt) ?? [];

  return (
    <PanelFrame
      title="Triage"
      subtitle={items ? `Core/Inbox.md · ${untriaged.length} to triage` : "Core/Inbox.md"}
      icon={<Inbox className="w-3.5 h-3.5" />}
      onClose={onClose}
    >
      <div className="flex flex-col gap-2.5">
        <ReadSelectionBar reader={reader} />
        <ReadAloudBar reader={reader} />
        {message && (
          <p role="status" className="text-xs text-[var(--danger)] leading-relaxed">
            {message}
          </p>
        )}
        {items === null && <p className="text-xs text-[var(--ink-dim)]">Reading the inbox…</p>}
        {items !== null && untriaged.length === 0 && (
          <p className="text-xs text-[var(--ink-dim)] leading-relaxed">
            The inbox is clear. Captures land in Core/Inbox.md; anything typed there by hand shows
            up here too.
          </p>
        )}
        {untriaged.length > 0 && (
          <ul className="flex flex-col gap-2" aria-label="Untriaged items">
            {untriaged.map((item) => (
              <TriageItem
                key={`${item.hash}:${item.line}`}
                item={item}
                options={options}
                defaultKey={defaultKey}
                busy={busy === item.hash}
                onFile={(destination) => void act(item, () => client.file(item, destination))}
                onKeep={() => void act(item, () => client.keep(item))}
                onDrop={() => void act(item, () => client.drop(item))}
              />
            ))}
          </ul>
        )}
        {kept.length > 0 && (
          <details>
            <summary className="text-[11px] text-[var(--ink-dim)] cursor-pointer">
              Kept ({kept.length})
            </summary>
            <ul className="flex flex-col gap-2 mt-2" aria-label="Kept items">
              {kept.map((item) => (
                <TriageItem
                  key={`${item.hash}:${item.line}`}
                  item={item}
                  options={options}
                  defaultKey={defaultKey}
                  busy={busy === item.hash}
                  onFile={(destination) => void act(item, () => client.file(item, destination))}
                  onKeep={() => void act(item, () => client.keep(item))}
                  onDrop={() => void act(item, () => client.drop(item))}
                />
              ))}
            </ul>
          </details>
        )}
        <button
          type="button"
          onClick={() => void reload()}
          className="self-start text-[11px] text-[var(--ink-dim)] hover:text-[var(--ink)] inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" /> Reload
        </button>
      </div>
    </PanelFrame>
  );
}
