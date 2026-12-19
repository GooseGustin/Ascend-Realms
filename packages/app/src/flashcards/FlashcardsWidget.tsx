import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { CardGrade, CardQueue, CardReviewRequest, CardReviewResult, CardStats, ScheduledCard } from "@ascend/shared";
import { CARD_GRADES } from "@ascend/shared";
import { ArrowUpRight, Folder } from "lucide-react";
import { api, describeError } from "../api";
import { CardText } from "../cardText";
import type { Span } from "../layout";
import {
  cardOrigin,
  formatInterval,
  formatRetention,
  GRADE_KEYS,
  GRADE_LABELS,
  gradeKey,
  sourceLabel,
  sourceOptions,
} from "./model";

/**
 * The Flashcards widget (ADR-0034, ADR-0023, #76): a summary of what is due
 * and, in the same frame, the review itself. It never opens an overlay.
 *
 * Keyboard ownership. Space and 1 to 4 are handled by this widget's own
 * `onKeyDown`, so they act only while focus is inside it. Nothing listens on
 * the window, which is what keeps a digit typed in the editor, or in another
 * Flashcards widget, from grading a Card here. Esc leaves the review and lets
 * go of focus.
 */

/** The three calls the widget makes; a test passes its own. */
export interface CardsClient {
  stats: (realm: string, source: string | undefined) => Promise<CardStats>;
  queue: (realm: string, source: string | undefined) => Promise<CardQueue>;
  review: (request: CardReviewRequest) => Promise<CardReviewResult>;
}

/**
 * What the source picker needs from the page: the vault's files, a way to
 * list the Realm's folders, and a way to save the choice into this
 * instance's layout entry. Without it the widget shows no picker.
 */
export interface SourcePicker {
  files: readonly string[];
  /** Every folder in the Realm, empty ones included. */
  loadFolders: (realm: string) => Promise<string[]>;
  /** Saves the new source (undefined for the whole Realm); rejects with the reason when refused. */
  onChange: (source: string | undefined) => Promise<void>;
}

/** The Service-backed client. */
export const serviceCards: CardsClient = {
  stats: (realm, source) => api.cardStats(realm, source),
  queue: (realm, source) => api.cardQueue(realm, source),
  review: (request) => api.reviewCard(request),
};

export function FlashcardsWidget({
  realm,
  source,
  span,
  revision,
  onReviewed,
  onOpenCard,
  sourcePicker,
  client = serviceCards,
}: {
  realm: string;
  /** A folder or note inside the Realm; the whole Realm when absent. */
  source: string | undefined;
  span: Span;
  /**
   * Changes whenever a review was logged anywhere (this widget, another
   * Flashcards widget, or a write the Service pushed), so every instance
   * reads its counts again and two widgets over one deck agree.
   */
  revision: number;
  /** Called after each review is logged, so the page can tell the other widgets. */
  onReviewed: () => void;
  /** Opens the Card's note with its line highlighted. */
  onOpenCard: (path: string, line: number) => void;
  /** Lets the user choose the source here, in the summary; omitted, the source is read-only. */
  sourcePicker?: SourcePicker;
  client?: CardsClient;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  const [stats, setStats] = useState<CardStats | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [queue, setQueue] = useState<ScheduledCard[] | undefined>(undefined);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(0);
  const [empty, setEmpty] = useState(false);
  // A second key press before the first review has answered must not grade
  // the same Card twice, and state updates are too late to say so.
  const grading = useRef(false);
  const [folders, setFolders] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const loadFolders = sourcePicker?.loadFolders;

  const fail = useCallback((caught: unknown, what: string) => setError(describeError(caught, what).message), []);

  useEffect(() => {
    let current = true;
    client
      .stats(realm, source)
      .then((next) => {
        if (!current) return;
        setStats(next);
        setError(undefined);
      })
      .catch((caught: unknown) => current && fail(caught, "Unable to read the Cards"));
    return () => {
      current = false;
    };
  }, [client, realm, source, revision, fail]);

  useEffect(() => {
    if (!loadFolders) return;
    let current = true;
    loadFolders(realm)
      .then((list) => {
        if (current) setFolders(list);
      })
      // Without the list the picker still offers every note and the folders
      // that hold one; only the empty folders are lost.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [loadFolders, realm]);

  const chooseSource = (next: string) => {
    if (!sourcePicker) return;
    setSaving(true);
    sourcePicker
      .onChange(next === "" ? undefined : next)
      .then(() => setError(undefined))
      // The select is controlled by the saved `source`, so a refused save
      // leaves the previous one showing.
      .catch((caught: unknown) => fail(caught, "Unable to change the source"))
      .finally(() => setSaving(false));
  };

  const card = queue?.[index];
  const reviewing = queue !== undefined;

  const leave = useCallback(() => {
    setQueue(undefined);
    setIndex(0);
    setRevealed(false);
  }, []);

  const start = () => {
    root.current?.focus({ preventScroll: true });
    setEmpty(false);
    setDone(0);
    client
      .queue(realm, source)
      .then((next) => {
        if (next.cards.length === 0) {
          setEmpty(true);
          return;
        }
        setQueue(next.cards);
        setIndex(0);
        setRevealed(false);
        setError(undefined);
      })
      .catch((caught: unknown) => fail(caught, "Unable to load today's Cards"));
  };

  const grade = (given: CardGrade) => {
    if (!card || !revealed || grading.current) return;
    grading.current = true;
    // The grade button under the pointer is about to be replaced by the next
    // Card's; focus stays on the widget so the keys keep working.
    root.current?.focus({ preventScroll: true });
    client
      .review({
        path: card.path,
        side: card.side,
        grade: given,
        ...(card.blockId ? { blockId: card.blockId } : {}),
        text: card.text,
        line: card.line,
      })
      .then(() => {
        onReviewed();
        setDone((count) => count + 1);
        setRevealed(false);
        if (queue && index + 1 < queue.length) setIndex(index + 1);
        else leave();
      })
      .catch((caught: unknown) => fail(caught, "Unable to record that review"))
      .finally(() => {
        grading.current = false;
      });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") {
      leave();
      if (root.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      return;
    }
    if (!reviewing) return;
    // A focused button acts on Space itself; handling it here too would
    // reveal and then click.
    if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      setRevealed(true);
      return;
    }
    const given = GRADE_KEYS[event.key];
    if (given && revealed) {
      event.preventDefault();
      grade(given);
    }
  };

  const total = stats ? stats.due + stats.new : 0;

  return (
    <div
      ref={root}
      className="flashcards"
      data-span={span}
      tabIndex={0}
      role="group"
      aria-label="Flashcards"
      onKeyDown={onKeyDown}
    >
      {error && (
        <p className="flashcards-error" role="alert">
          {error}
        </p>
      )}
      {reviewing && card ? (
        <Review
          card={card}
          span={span}
          revealed={revealed}
          position={`${index + 1} / ${queue?.length ?? 0}`}
          onReveal={() => {
            root.current?.focus({ preventScroll: true });
            setRevealed(true);
          }}
          onGrade={grade}
          onOpen={() => onOpenCard(card.path, card.refLine ?? card.line)}
        />
      ) : (
        <Summary
          stats={stats}
          total={total}
          done={done}
          empty={empty}
          onReview={start}
          {...(sourcePicker
            ? {
                picker: {
                  realm,
                  source,
                  options: sourceOptions(sourcePicker.files, folders, realm),
                  foldersKnown: folders !== null,
                  disabled: saving,
                  span,
                  onChoose: chooseSource,
                },
              }
            : {})}
        />
      )}
    </div>
  );
}

function Summary({
  stats,
  total,
  done,
  empty,
  onReview,
  picker,
}: {
  stats: CardStats | undefined;
  total: number;
  done: number;
  empty: boolean;
  onReview: () => void;
  picker?: SourceSelectProps;
}) {
  return (
    <div className="flashcards-summary">
      {picker && <SourceSelect {...picker} />}
      <dl className="flashcards-stats">
        <div>
          <dt>Due</dt>
          <dd>{stats?.due ?? "–"}</dd>
        </div>
        <div>
          <dt>New</dt>
          <dd>{stats?.new ?? "–"}</dd>
        </div>
        <div>
          <dt>Retention</dt>
          <dd title="Share of the last 30 days' reviews not graded Again">
            {stats ? formatRetention(stats.retention) : "–"}
          </dd>
        </div>
        <div>
          <dt>Tomorrow</dt>
          <dd>{stats?.tomorrow ?? "–"}</dd>
        </div>
      </dl>
      <div className="flashcards-actions">
        <button className="primary-button compact" type="button" onClick={onReview} disabled={stats === undefined}>
          Review
        </button>
        {done > 0 && <span className="flashcards-note">Reviewed {done} just now.</span>}
        {empty || (stats !== undefined && total === 0 && done === 0) ? (
          <span className="flashcards-note">Nothing is due.</span>
        ) : null}
      </div>
    </div>
  );
}

interface SourceSelectProps {
  realm: string;
  source: string | undefined;
  options: readonly string[];
  /** Whether `options` holds every folder, empty ones included. */
  foldersKnown: boolean;
  disabled: boolean;
  span: Span;
  onChoose: (source: string) => void;
}

/**
 * The source picker: a native select, so it is keyboard accessible for free.
 * It sits in the summary only, so Space and 1 to 4 keep acting solely in a
 * review. At third span it shrinks to an icon and a clipped name.
 */
function SourceSelect({ realm, source, options, foldersKnown, disabled, span, onChoose }: SourceSelectProps) {
  const id = useId();
  const current = source ?? "";
  return (
    <div className="flashcards-source" data-span={span}>
      <label htmlFor={id} className="sr-only">
        Source
      </label>
      <Folder className="w-3.5 h-3.5 flashcards-source-icon" aria-hidden="true" />
      <select
        id={id}
        className="flashcards-source-select"
        value={current}
        disabled={disabled}
        title={`Source: ${sourceLabel(source, realm)}`}
        onChange={(event) => onChoose(event.target.value)}
      >
        <option value="">Whole Realm</option>
        {/* A saved source the picker does not list stays visible, so it never
            quietly shows "Whole Realm" for it. It is called missing only once
            the folders are known: before then, an empty folder would be
            called missing wrongly. */}
        {current !== "" && !options.includes(current) && (
          <option value={current}>{foldersKnown ? `${current} (missing)` : current}</option>
        )}
        {options.map((path) => (
          <option key={path} value={path}>
            {sourceLabel(path, realm)}
          </option>
        ))}
      </select>
    </div>
  );
}

function Review({
  card,
  span,
  revealed,
  position,
  onReveal,
  onGrade,
  onOpen,
}: {
  card: ScheduledCard;
  span: Span;
  revealed: boolean;
  position: string;
  onReveal: () => void;
  onGrade: (grade: CardGrade) => void;
  onOpen: () => void;
}) {
  const origin = cardOrigin(card);
  return (
    <div className="flashcards-review">
      {/* A fixed height, scrolling inside: revealing the back or moving to a
          longer Card never pushes the widgets below it. */}
      <div className="flashcards-card" tabIndex={-1}>
        <p className="flashcards-face flashcards-front"><CardText text={card.front} /></p>
        {revealed ? (
          <p className="flashcards-face flashcards-back"><CardText text={card.back} /></p>
        ) : (
          <button className="ghost-button compact flashcards-reveal" type="button" onClick={onReveal}>
            Show answer <kbd>Space</kbd>
          </button>
        )}
      </div>
      <div className="flashcards-meta">
        {span === "third" ? (
          <button
            className="flashcards-open"
            type="button"
            onClick={onOpen}
            aria-label={`Open ${origin}`}
            title={`from: ${origin}`}
          >
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        ) : (
          <button className="flashcards-origin" type="button" onClick={onOpen} title="Open the note at this Card">
            from: {origin}
          </button>
        )}
        <span className="flashcards-position">{position}</span>
      </div>
      {revealed && (
        <div className="flashcards-grades" role="group" aria-label="Grade">
          {CARD_GRADES.map((grade) => {
            const interval = formatInterval(card.intervals[grade]);
            return (
              <button
                key={grade}
                type="button"
                className="flashcards-grade"
                data-grade={grade}
                onClick={() => onGrade(grade)}
                aria-label={`${GRADE_LABELS[grade]}, ${interval}`}
                title={`${GRADE_LABELS[grade]} (${gradeKey(grade)}) · ${interval}`}
              >
                {span === "third" ? (
                  gradeKey(grade)
                ) : (
                  <>
                    <span className="flashcards-grade-label">
                      <kbd>{gradeKey(grade)}</kbd> {GRADE_LABELS[grade]}
                    </span>
                    {span === "full" && <span className="flashcards-grade-interval">{interval}</span>}
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
