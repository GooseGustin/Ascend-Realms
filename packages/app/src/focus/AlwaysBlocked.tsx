import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ShieldBan } from "lucide-react";
import {
  ALWAYS_BLOCKED_CATEGORIES,
  type AlwaysBlockedCategory,
  type AlwaysBlockedKind,
  type AlwaysBlockedList,
  type AlwaysBlockedTarget,
  PASSPHRASE_MIN_LENGTH,
  type PassphraseHolder,
  type PendingRemoval,
} from "@ascend/shared";
import { api, ApiError } from "../api";
import { AddSite, inputClass } from "./AddSite";
import { formatDuration } from "./ProtectionGaps";

/**
 * The Always-Blocked section of Focus settings (issues #15, #16 and #17,
 * ADR-0032): the sites and categories blocked at all times, in or out of a
 * Dungeon, which no Preset or Realm allowlist reopens.
 *
 * Categories are listed beside the sites, every bundled one shown whether or
 * not it is on, so the user can see what is available. A category follows
 * exactly the site rules: switching one on asks to confirm and applies at
 * once; switching it off is a Pending Removal like a site's.
 *
 * The list shown is the one the Service enforces, not the file. Adding
 * writes the file and applies at once. Removing needs the Lock Passphrase and
 * becomes a Pending Removal, shown with a countdown and a Cancel action until
 * it lands 24 hours later. A line deleted from `Core/Blocklist.md` by hand
 * shows up the same way, awaiting the passphrase.
 *
 * The passphrase is asked for when the first entry is added, so it exists
 * before any removal needs it, and can be set by the user or by a trusted
 * person. A forgotten one is recovered by a 7-day wait started here. Every
 * question is asked inline, never through a browser dialog.
 */

/** The slice of the client this section uses; a seam for tests. */
export interface AlwaysBlockedClient {
  list: () => Promise<AlwaysBlockedList>;
  add: (target: AlwaysBlockedTarget) => Promise<AlwaysBlockedList>;
  remove: (target: AlwaysBlockedTarget, passphrase: string) => Promise<AlwaysBlockedList>;
  cancel: (target: AlwaysBlockedTarget) => Promise<AlwaysBlockedList>;
  setPassphrase: (passphrase: string, holder: PassphraseHolder) => Promise<AlwaysBlockedList>;
  recoverPassphrase: () => Promise<AlwaysBlockedList>;
}

function messageOf(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  return caught instanceof Error ? caught.message : "Something went wrong";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A wait the way this section shows it: "6 d 23 h", "24 h", "23 h 59 min",
 * "under a minute". A fresh Pending Removal reads "24 h", as it was promised.
 */
export function formatWait(ms: number): string {
  if (ms <= DAY_MS) return formatDuration(ms);
  const days = Math.floor(ms / DAY_MS);
  const hours = Math.floor((ms % DAY_MS) / (60 * 60 * 1000));
  return hours ? `${days} d ${hours} h` : `${days} d`;
}

/** One entry of the list, as the section handles it: a site or a category. */
interface Entry {
  kind: AlwaysBlockedKind;
  entry: string;
}

/** The payload that names an entry to the Service. */
function targetOf(target: Entry): AlwaysBlockedTarget {
  return target.kind === "site" ? { site: target.entry } : { category: target.entry };
}

/** A key that keeps a site and a category of the same spelling apart. */
function keyOf(target: Entry): string {
  return `${target.kind}:${target.entry}`;
}

/** The entry as labels name it: `reddit.com`, or `the adult category`. */
function nameOf(target: Entry): string {
  return target.kind === "site" ? target.entry : `the ${target.entry} category`;
}

/** What each bundled category blocks, in a line (ADR-0033). */
const CATEGORY_DESCRIPTIONS: Readonly<Record<AlwaysBlockedCategory, string>> = {
  adult:
    "adult content: tens of thousands of sites from a list bundled in the extension (StevenBlack/hosts), updated with each release.",
};

/** What the section is asking right now, if anything; one question at a time. */
type Asking =
  | { kind: "add"; target: Entry }
  | { kind: "remove"; target: Entry }
  | { kind: "setup" }
  | { kind: "recover" };

const formClass = "flex flex-col gap-1.5 rounded-md border border-[var(--ink-line)] bg-[var(--page-2)] p-2";
const noteClass = "text-[11px] text-[var(--ink)] leading-relaxed";

/**
 * Setting the Lock Passphrase: who holds it, then the passphrase twice. For
 * a trusted person the copy speaks to them, since the point is that the user
 * never sees what they type.
 */
function PassphraseSetup({
  label,
  intro,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  label: string;
  intro: ReactNode;
  submitLabel: string;
  busy: boolean;
  onSubmit: (passphrase: string, holder: PassphraseHolder) => void;
  onCancel: () => void;
}) {
  const [holder, setHolder] = useState<PassphraseHolder>("self");
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (passphrase.length < PASSPHRASE_MIN_LENGTH) {
      setProblem(`The Lock Passphrase needs at least ${PASSPHRASE_MIN_LENGTH} characters`);
      return;
    }
    if (passphrase !== again) {
      setProblem("The two entries differ");
      return;
    }
    setProblem(undefined);
    onSubmit(passphrase, holder);
  };
  return (
    <form onSubmit={submit} aria-label={label} className={formClass}>
      {intro}
      <fieldset className="flex flex-col gap-1">
        <legend className={noteClass}>Who holds the Lock Passphrase?</legend>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink)]">
          <input type="radio" name="holder" checked={holder === "self"} onChange={() => setHolder("self")} />
          Held by you
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink)]">
          <input type="radio" name="holder" checked={holder === "trusted"} onChange={() => setHolder("trusted")} />
          Held by a trusted person
        </label>
      </fieldset>
      <p className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
        {holder === "trusted"
          ? "Hand the keyboard to the person you trust. They type the passphrase twice and keep it; you never see it."
          : "Choose something you will not type on impulse. Removing a site or category will need it, then 24 hours."}
      </p>
      <input
        type="password"
        aria-label="Lock Passphrase"
        value={passphrase}
        onChange={(event) => setPassphrase(event.target.value)}
        className={inputClass}
        autoComplete="new-password"
      />
      <input
        type="password"
        aria-label="Lock Passphrase again"
        value={again}
        onChange={(event) => setAgain(event.target.value)}
        className={inputClass}
        autoComplete="new-password"
      />
      {problem && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {problem}
        </p>
      )}
      <div className="flex gap-1.5 justify-end">
        <button type="button" className="ghost-button compact" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="primary-button compact" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

/** Asking for the Lock Passphrase to remove one site or category. */
function RemoveEntry({
  target,
  awaiting,
  busy,
  onSubmit,
  onCancel,
}: {
  target: Entry;
  awaiting: boolean;
  busy: boolean;
  onSubmit: (passphrase: string) => void;
  onCancel: () => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (passphrase) onSubmit(passphrase);
      }}
      aria-label={`Remove ${nameOf(target)}`}
      className={formClass}
    >
      <p className={noteClass}>
        {awaiting ? "Core/Blocklist.md no longer lists " : "Remove "}
        <EntryName target={target} />
        {awaiting ? ". " : " from the Always-Blocked List? "}
        It stays blocked for 24 hours after the Lock Passphrase is entered, and you can cancel until then.
      </p>
      <input
        type="password"
        aria-label="Lock Passphrase"
        value={passphrase}
        onChange={(event) => setPassphrase(event.target.value)}
        className={inputClass}
        autoComplete="current-password"
      />
      <div className="flex gap-1.5 justify-end">
        <button type="button" className="ghost-button compact" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="primary-button compact" disabled={busy || !passphrase}>
          Remove in 24 hours
        </button>
      </div>
    </form>
  );
}

/** An entry as the copy names it: a site in monospace, a category by name. */
function EntryName({ target }: { target: Entry }) {
  return target.kind === "site" ? (
    <span className="font-mono">{target.entry}</span>
  ) : (
    <>the {target.entry} category</>
  );
}

/** What the add confirmation says the entry blocks. */
function blocksWhat(target: Entry): ReactNode {
  return target.kind === "site" ? (
    <>
      <span className="font-mono">{target.entry}</span> and every subdomain of it
    </>
  ) : (
    <>every site in the {target.entry} category</>
  );
}

const when = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** The Always-Blocked List, as a section of the Focus settings page. */
export function AlwaysBlocked({
  revision = 0,
  client = api.alwaysBlocked,
  now = Date.now,
}: {
  /** Moves when the vault or the rules may have changed; the list is read again. */
  revision?: number;
  client?: AlwaysBlockedClient;
  /** The clock the countdowns read; a seam for tests. */
  now?: () => number;
}) {
  const [list, setList] = useState<AlwaysBlockedList | undefined>(undefined);
  const [asking, setAsking] = useState<Asking | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [, setBeat] = useState(0);

  useEffect(() => {
    let current = true;
    client
      .list()
      .then((result) => {
        if (current) {
          setList(result);
          setError(undefined);
        }
      })
      .catch((caught: unknown) => {
        if (current) setError(`Could not read the Always-Blocked List: ${messageOf(caught)}`);
      });
    return () => {
      current = false;
    };
  }, [client, revision]);

  // The countdowns only need to move by the minute.
  const counting = (list?.pending.some((item) => item.effectiveAt !== undefined) ?? false) || !!list?.passphrase.recoveryEndsAt;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setBeat((beat) => beat + 1), 30_000);
    return () => clearInterval(timer);
  }, [counting]);

  /** Runs one command; the reply is the whole list, so the section redraws from it. */
  const run = async (command: () => Promise<AlwaysBlockedList>) => {
    setBusy(true);
    setError(undefined);
    try {
      setList(await command());
      setAsking(undefined);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const confirmAdd = async (event: FormEvent, target: Entry) => {
    event.preventDefault();
    await run(() => client.add(targetOf(target)));
  };

  const setupThenAdd = async (target: Entry, passphrase: string, holder: PassphraseHolder) => {
    // The passphrase first: if it is refused, nothing has been blocked that
    // the user then has no way to take off. The list is taken as soon as it
    // is set, so a failed addition leaves the plain confirmation to retry.
    await run(async () => {
      setList(await client.setPassphrase(passphrase, holder));
      return client.add(targetOf(target));
    });
  };

  const pending = new Map<string, PendingRemoval>(
    (list?.pending ?? []).map((item) => [keyOf({ kind: item.kind, entry: item.entry }), item]),
  );
  const passphrase = list?.passphrase;
  const hasEntries = !!list && list.sites.length + list.categories.length > 0;
  const at = now();

  const askingFor = (target: Entry) =>
    asking?.kind === "remove" && keyOf(asking.target) === keyOf(target);

  /** The status, actions and removal form shared by a site's row and a category's. */
  const entryControls = (target: Entry) => {
    const removal = pending.get(keyOf(target));
    const name = nameOf(target);
    return {
      status: (
        <>
          {removal?.effectiveAt !== undefined && (
            <span className="text-[10px] text-[var(--ink-dim)]">
              Pending Removal · unblocked in {formatWait(removal.effectiveAt - at)}
            </span>
          )}
          {removal && removal.effectiveAt === undefined && (
            <span className="text-[10px] text-[var(--ink-dim)]">
              Removed from Core/Blocklist.md, still blocked · awaiting the Lock Passphrase
            </span>
          )}
          {removal?.effectiveAt === undefined && passphrase?.set && !askingFor(target) && (
            <button
              type="button"
              className="ghost-button compact"
              aria-label={`Remove ${name}`}
              disabled={busy || asking !== undefined}
              onClick={() => setAsking({ kind: "remove", target })}
            >
              {removal ? "Enter passphrase" : "Remove"}
            </button>
          )}
          {removal && (
            <button
              type="button"
              className="ghost-button compact"
              aria-label={`Cancel removal of ${name}`}
              disabled={busy}
              onClick={() => void run(() => client.cancel(targetOf(target)))}
            >
              Cancel
            </button>
          )}
        </>
      ),
      form: askingFor(target) && (
        <RemoveEntry
          target={target}
          awaiting={removal !== undefined}
          busy={busy}
          onSubmit={(typed) => void run(() => client.remove(targetOf(target), typed))}
          onCancel={() => setAsking(undefined)}
        />
      ),
    };
  };

  return (
    <section aria-labelledby="focus-always-blocked" className="focus-settings-always flex flex-col gap-1.5">
      <h3
        id="focus-always-blocked"
        className="text-[10px] uppercase tracking-wide text-[var(--ink-dim)] inline-flex items-center gap-1"
      >
        <ShieldBan className="w-3.5 h-3.5" /> Always-Blocked List
      </h3>
      <p className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
        Sites and categories blocked at all times, in or out of a Dungeon. No Preset or Realm allowlist reopens
        them. Adding applies at once; removing needs the Lock Passphrase and waits 24 hours. Kept in
        Core/Blocklist.md.
      </p>

      {error && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {error}
        </p>
      )}

      {list && !hasEntries && <p className="text-[11px] text-[var(--ink-dim)]">Nothing is always blocked yet.</p>}
      {list && list.sites.length > 0 && (
        <ul aria-label="Always-blocked sites" className="flex flex-col gap-1">
          {list.sites.map((site) => {
            const controls = entryControls({ kind: "site", entry: site });
            return (
              <li key={site} className="flex flex-col gap-1">
                <div className="flex items-baseline gap-2">
                  <span className="flex-1 min-w-0 truncate font-mono text-xs text-[var(--ink)]">{site}</span>
                  {controls.status}
                </div>
                {controls.form}
              </li>
            );
          })}
        </ul>
      )}

      {list && (
        <ul aria-label="Always-blocked categories" className="flex flex-col gap-1">
          {ALWAYS_BLOCKED_CATEGORIES.map((category) => {
            const target: Entry = { kind: "category", entry: category };
            const enforced = list.categories.includes(category);
            const controls = entryControls(target);
            return (
              <li key={category} className="flex flex-col gap-1">
                <div className="flex items-baseline gap-2">
                  <span className="flex-1 min-w-0 text-xs text-[var(--ink)]">
                    <span className="font-medium">Category: {category}</span>
                    <span className="text-[var(--ink-dim)]"> · {CATEGORY_DESCRIPTIONS[category]}</span>
                  </span>
                  {enforced ? (
                    <>
                      <span className="text-[10px] text-[var(--ink-dim)]">Blocked</span>
                      {controls.status}
                    </>
                  ) : (
                    !asking && (
                      <button
                        type="button"
                        className="ghost-button compact"
                        aria-label={`Always block the ${category} category`}
                        disabled={busy}
                        onClick={() => setAsking({ kind: "add", target })}
                      >
                        Block
                      </button>
                    )
                  )}
                </div>
                {enforced && controls.form}
              </li>
            );
          })}
        </ul>
      )}

      {passphrase && (
        <div className="flex flex-col gap-1">
          <p aria-label="Lock Passphrase status" className="text-[11px] text-[var(--ink-dim)] leading-relaxed">
            {passphrase.set
              ? `Lock Passphrase: held by ${passphrase.holder === "trusted" ? "a trusted person" : "you"}.`
              : hasEntries
                ? "No Lock Passphrase is set, so nothing can be removed yet."
                : "The Lock Passphrase is set when you add the first site or category."}
            {passphrase.recoveryEndsAt !== undefined &&
              ` Recovery under way: it clears in ${formatWait(passphrase.recoveryEndsAt - at)}, on ${when.format(
                new Date(passphrase.recoveryEndsAt),
              )}.`}
          </p>
          {!asking && passphrase.set && passphrase.recoveryEndsAt === undefined && (
            <button
              type="button"
              className="ghost-button compact self-start"
              disabled={busy}
              onClick={() => setAsking({ kind: "recover" })}
            >
              Forgot the passphrase?
            </button>
          )}
          {!asking && !passphrase.set && hasEntries && (
            <button
              type="button"
              className="ghost-button compact self-start"
              disabled={busy}
              onClick={() => setAsking({ kind: "setup" })}
            >
              Set the Lock Passphrase
            </button>
          )}
        </div>
      )}

      {asking?.kind === "recover" && (
        <form
          aria-label="Recover the Lock Passphrase"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => client.recoverPassphrase());
          }}
          className={formClass}
        >
          <p className={noteClass}>
            Recovering starts a 7-day wait. When it ends the passphrase is cleared and you can set a new one. Nothing
            is unblocked by it: removing a site or category still takes the new passphrase and 24 hours.
          </p>
          <div className="flex gap-1.5 justify-end">
            <button type="button" className="ghost-button compact" onClick={() => setAsking(undefined)} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="primary-button compact" disabled={busy}>
              Start the 7-day wait
            </button>
          </div>
        </form>
      )}

      {asking?.kind === "setup" && (
        <PassphraseSetup
          label="Set the Lock Passphrase"
          intro={
            <p className={noteClass}>Removing a site or category from the Always-Blocked List will need this passphrase.</p>
          }
          submitLabel="Set passphrase"
          busy={busy}
          onSubmit={(typed, holder) => void run(() => client.setPassphrase(typed, holder))}
          onCancel={() => setAsking(undefined)}
        />
      )}

      {asking?.kind === "add" && passphrase && !passphrase.set && (
        <PassphraseSetup
          label={`Always block ${nameOf(asking.target)}`}
          intro={
            <p className={noteClass}>
              Block {blocksWhat(asking.target)} at all times. First, set the Lock Passphrase: removing it will need the
              passphrase, and then a 24-hour wait.
            </p>
          }
          submitLabel="Set passphrase and block it"
          busy={busy}
          onSubmit={(typed, holder) => void setupThenAdd(asking.target, typed, holder)}
          onCancel={() => setAsking(undefined)}
        />
      )}
      {asking?.kind === "add" && passphrase?.set && (
        <form
          onSubmit={(event) => void confirmAdd(event, asking.target)}
          aria-label={`Always block ${nameOf(asking.target)}`}
          className={formClass}
        >
          <p className={noteClass}>
            Block {blocksWhat(asking.target)} at all times? Removing it later will need the Lock Passphrase and a
            24-hour wait.
          </p>
          <div className="flex gap-1.5 justify-end">
            <button type="button" className="ghost-button compact" onClick={() => setAsking(undefined)} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="primary-button compact" disabled={busy}>
              Block it
            </button>
          </div>
        </form>
      )}
      {!asking && (
        <AddSite
          label="Always block a site"
          disabled={busy || list === undefined}
          onAdd={(host) => {
            // A site with a Pending Removal may be added again: that writes it
            // back and drops the removal.
            const target: Entry = { kind: "site", entry: host };
            if (list?.sites.includes(host) && !pending.has(keyOf(target))) return false;
            setAsking({ kind: "add", target });
            return true;
          }}
        />
      )}
    </section>
  );
}
