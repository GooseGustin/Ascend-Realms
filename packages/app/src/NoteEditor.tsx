import { useEffect, useMemo, useRef, useState } from "react";
import {
  Compartment,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type ChangeSpec,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  highlightActiveLine,
  drawSelection,
  type DecorationSet,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";
import { livePreview, reminderHighlights, type LinkTarget, type TaskToggle } from "./decorations";
import { imageDropAndPaste, imageResolver, imageUploader, resolverFor } from "./media";
import { insertFootnote, selectionToolbar, toggleHighlight } from "./annotations";
import { cardKey } from "./cardButton";
import { inTable, insertTable, nextCell, previousCell, tableEnter } from "./tables";
import { InsertBar } from "./InsertBar";
import {
  highlightedSegments,
  readAloudActions,
  readingHighlight,
  segmentsFromHere,
  showReading,
} from "./speech/editorReading";
import { ReadAloudBar } from "./speech/ReadAloudBar";
import type { SpeechEngine } from "./speech/speechEngine";
import { useReadAloud } from "./speech/useReadAloud";
import { linkImageKeys, linkUnderCursor, markPastedImageLinks } from "./linkImages";
import { linkOpening } from "./linkOpen";
import type { ReadingPosition } from "./api";
import { capturePosition, clampPosition, startRestore, type Restore } from "./notes/readingPosition";

/**
 * The note editor.
 *
 * Markdown parsing, syntax highlighting, history and search, plus the live
 * preview decorations in `decorations.ts` — clickable checkboxes, hidden
 * syntax marks, rendered tags. The props match the ported component's exactly,
 * and `decorations` takes any further extensions a caller wants to add.
 *
 * Tables and images render off the cursor (`tables.ts`, `media.ts`), and the
 * insert bar above the editor adds them. Fenced code is coloured by its language (`@codemirror/language-data`), and
 * TeX math renders with KaTeX off the cursor (`math.ts`).
 */

/** Marks a doc change the app made, so it can be told apart from a user edit. */
const programmaticEdit = StateEffect.define<null>();

/**
 * Arriving at a referenced line. Following `[[note#^id]]` scrolls the line into
 * view, which on its own leaves the reader hunting for which line they were
 * sent to — so it is briefly marked, then the mark fades on the next edit or
 * when the timer clears it.
 */
const flashLine = StateEffect.define<number | null>();

const flashedLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(flashLine)) continue;
      if (effect.value === null) return Decoration.none;
      const line = transaction.state.doc.line(
        Math.max(1, Math.min(effect.value, transaction.state.doc.lines)),
      );
      return Decoration.set([Decoration.line({ class: "cm-flash" }).range(line.from)]);
    }
    return transaction.docChanged ? Decoration.none : value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * How Markdown tokens look in the editor. Exported for the test that keeps
 * body text in the body font.
 */
export const markdownHighlighting = HighlightStyle.define([
  {
    tag: tags.heading1,
    fontSize: "1.6em",
    fontWeight: "700",
    color: "var(--accent)",
    lineHeight: "1.5",
  },
  { tag: tags.heading2, fontSize: "1.3em", fontWeight: "700", lineHeight: "1.5" },
  { tag: tags.heading3, fontSize: "1.15em", fontWeight: "600" },
  {
    tag: [tags.heading4, tags.heading5, tags.heading6],
    fontWeight: "600",
    color: "var(--text-dim)",
  },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", opacity: "0.6" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--text-dim)" },
  // Only code is monospace. `tags.content` is every plain paragraph in the
  // Markdown grammar; giving it the code font set all body text in Consolas.
  { tag: tags.monospace, fontFamily: "var(--mono)" },
  { tag: tags.quote, color: "var(--text-dim)", fontStyle: "italic" },
  { tag: tags.list, color: "var(--text)" },
  { tag: tags.processingInstruction, color: "var(--text-dim)", opacity: "0.55" },
  { tag: tags.comment, color: "var(--text-dim)", opacity: "0.7" },
  // Code tokens, from whichever language parser a fenced block nests. The
  // colours are CSS variables so a light Realm can swap in darker ones
  // (styles.css); keywords take the Realm's accent so code still belongs to
  // the room.
  { tag: [tags.keyword, tags.controlKeyword, tags.modifier, tags.operatorKeyword], color: "var(--realm-accent-text)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--code-number)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--code-function)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--code-type)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--code-property)" },
  { tag: [tags.definition(tags.variableName)], color: "var(--code-definition)" },
  { tag: [tags.tagName], color: "var(--code-tag)" },
  { tag: [tags.operator, tags.punctuation], color: "color-mix(in oklab, var(--text) 70%, transparent)" },
  { tag: [tags.meta, tags.annotation], color: "var(--code-meta)" },
]);

const editorTheme = EditorView.theme({
  "&": { height: "100%", background: "transparent", color: "var(--text)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--sans)",
    fontSize: "14px",
    lineHeight: "1.7",
    padding: "18px 22px",
    overflowY: "auto",
  },
  ".cm-content": { padding: "0", caretColor: "var(--text)" },
  ".cm-line": { padding: "1px 0" },
  ".cm-cursor": { borderLeftColor: "var(--text)" },
  ".cm-activeLine": { background: "var(--realm-wash)" },
  // The selection layer's selectors match CodeMirror's own base-theme rule in
  // shape, so this colour wins over its pale default; with the looser
  // selector the default showed, and light text turned white on white.
  "& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    { background: "color-mix(in srgb, var(--accent) 38%, transparent)" },
  ".cm-panels": {
    background: "var(--surface-2)",
    color: "var(--text)",
    border: "1px solid var(--line)",
  },
  ".cm-searchMatch": { background: "color-mix(in srgb, var(--accent) 28%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": {
    background: "color-mix(in srgb, var(--accent) 45%, transparent)",
  },
  ".cm-textfield": {
    background: "var(--bg)",
    border: "1px solid var(--line)",
    color: "var(--text)",
  },
  ".cm-button": {
    background: "var(--surface-2)",
    border: "1px solid var(--line)",
    color: "var(--text)",
  },
  // `dark` makes CodeMirror pick its dark defaults for anything not set here.
}, { dark: true });

/**
 * What a locked note adds to the editor. `readOnly` alone makes the default
 * commands, typing, paste, cut, drop and undo refuse, while selection, copy,
 * search, scrolling and the link popover all keep working (`editable: false`
 * would have taken the caret and the search panel with it). `readOnly` is only
 * advisory to code that dispatches directly, as our widgets and commands do,
 * so the filter is the guarantee: a transaction that changes the document is
 * cancelled unless it is a reload the app made itself, which is how a Flashcards
 * review or a rescan still reaches a locked note.
 */
const lockGuard = EditorState.transactionFilter.of((transaction) =>
  transaction.docChanged && !transaction.effects.some((effect) => effect.is(programmaticEdit)) ? [] : transaction,
);

/** The extension for a note that is locked, or none for one that is not. */
function lockExtensions(locked: boolean): Extension {
  return locked
    ? [EditorState.readOnly.of(true), lockGuard, EditorView.editorAttributes.of({ class: "cm-locked" })]
    : [];
}

/** A command that does nothing, and lets the key through, in a locked note. */
function unlessLocked(run: (view: EditorView) => boolean): (view: EditorView) => boolean {
  return (view) => !view.state.readOnly && run(view);
}

function baseExtensions(
  onChange: (value: string) => void,
  lock: Extension,
  decorations: Extension[],
  onAction?: (change: TaskToggle) => void,
  onFollow?: (link: LinkTarget) => void,
  reminders: Extension = [],
  onToggleLock?: () => void,
  reading: Extension = [],
): Extension[] {
  return [
    reminders,
    history(),
    drawSelection(),
    highlightActiveLine(),
    EditorView.lineWrapping,
    // A fenced block's language name picks its parser, loaded on first use,
    // so ```ts or ```python is coloured as that language.
    markdown({ base: markdownLanguage, extensions: [GFM], codeLanguages: languages }),
    EditorState.tabSize.of(4),
    syntaxHighlighting(markdownHighlighting),
    editorTheme,
    // In a table, Tab, Shift-Tab and Enter move between cells and add rows;
    // everywhere else they fall through to the usual indent and newline.
    Prec.high(
      keymap.of([
        // Every command here writes the note, so in a locked one each steps
        // aside (false) and the key falls through to the default keymap, whose
        // commands already refuse a read-only state.
        { key: "Tab", run: unlessLocked(nextCell), shift: unlessLocked(previousCell) },
        { key: "Enter", run: unlessLocked(tableEnter) },
        { key: "Mod-Alt-t", run: unlessLocked((view) => (insertTable(view, 2, 3), true)) },
        { key: "Mod-Shift-h", run: unlessLocked(toggleHighlight) },
        { key: "Mod-Alt-f", run: unlessLocked(insertFootnote) },
        cardKey,
        ...linkImageKeys.map((binding) => ({ ...binding, run: unlessLocked(binding.run as (view: EditorView) => boolean) })),
        { key: "Mod-Alt-l", run: () => (onToggleLock?.(), true) },
      ]),
    ),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    imageDropAndPaste,
    markPastedImageLinks,
    linkOpening,
    selectionToolbar,
    readingHighlight,
    reading,
    search({ top: true }),
    lock,
    flashedLine,
    livePreview(onAction, onFollow),
    EditorView.updateListener.of((update) => {
      if (
        update.docChanged &&
        !update.transactions.some((tr) => tr.effects.some((e) => e.is(programmaticEdit)))
      ) {
        onChange(update.state.doc.toString());
      }
    }),
    ...decorations,
  ];
}

/**
 * The single replacement that turns `from` into `to`: the span between their
 * common prefix and common suffix. Positions outside it map through unchanged.
 */
function minimalChange(from: string, to: string): ChangeSpec {
  const limit = Math.min(from.length, to.length);
  let start = 0;
  while (start < limit && from.charCodeAt(start) === to.charCodeAt(start)) start += 1;
  let end = 0;
  while (
    end < limit - start &&
    from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)
  ) {
    end += 1;
  }
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

interface Props {
  content: string;
  onChange: (value: string) => void;
  /**
   * Whether the note is locked read-only (see `lockExtensions`). It can change
   * while the editor is open, by reconfiguring, so history and scroll stay.
   */
  locked?: boolean;
  /** Mod-Alt-l: the note was asked to lock or unlock. */
  onToggleLock?: (() => void) | undefined;
  scrollTarget?: number;
  /** Further extensions a caller wants alongside the built-in live preview. */
  decorations?: Extension[];
  /** Fired when a decoration performs a discrete edit, such as ticking a box. */
  onAction?: (change: TaskToggle) => void;
  /** Following a `[[note#^id]]` link out of this note. */
  onFollow?: (link: LinkTarget) => void;
  /** A 1-based line to scroll to and briefly mark, after a link is followed. */
  highlightLine?: number | undefined;
  /** Maximum height in pixels for the editor. If not provided, CSS default applies. */
  maxHeight?: number;
  /** Ref to the editor container for external measurement. */
  containerRef?: React.RefObject<HTMLDivElement | null> | React.RefCallback<HTMLDivElement | null>;
  /** True for today's Daily Note, the one note whose leading task times are Reminders. */
  reminders?: boolean;
  /** The note's vault path, so its relative image paths are read from beside it. */
  notePath?: string | undefined;
  /** Stores a pasted, dropped or picked image and returns the Markdown that embeds it. */
  onUploadImage?: ((file: Blob) => Promise<string>) | undefined;
  /**
   * Where the reader left this note last time. It is read once, when the editor
   * is built, and applied after the first layout; an explicit open-at-line
   * (`highlightLine`, `scrollTarget`) wins over it.
   */
  restore?: ReadingPosition | undefined;
  /**
   * Reports where the reader is: shortly after they scroll or move the cursor
   * (`track`), when the tab is hidden or closed (`hide`) and when the editor
   * is torn down because they switched note or Realm (`leave`).
   */
  onPosition?: ((position: ReadingPosition, why: PositionReport) => void) | undefined;
  /** The speech engine for Read aloud; the browser's by default, a fake in tests, null for none. */
  speech?: SpeechEngine | null | undefined;
}

/** Why the editor is reporting a reading position. */
export type PositionReport = "track" | "hide" | "leave";

/** How long after the last scroll or cursor move a `track` report waits. */
const TRACK_DELAY_MS = 400;

export function NoteEditor({
  content,
  onChange,
  locked,
  onToggleLock,
  scrollTarget,
  decorations,
  onAction,
  onFollow,
  highlightLine,
  maxHeight,
  containerRef: forwardedRef,
  reminders,
  notePath,
  onUploadImage,
  restore,
  onPosition,
  speech,
}: Props) {
  const [cursorInTable, setCursorInTable] = useState(false);
  const [cursorOnLink, setCursorOnLink] = useState(false);
  // Read once, when the editor is built; kept in refs so the build effect,
  // which must not rerun as they change, sees this render's values.
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  const onPositionRef = useRef(onPosition);
  onPositionRef.current = onPosition;
  const openAtRef = useRef({ highlightLine, scrollTarget });
  openAtRef.current = { highlightLine, scrollTarget };
  /** The restore in flight, so an explicit open-at-line can stop it. */
  const restoring = useRef<Restore | null>(null);
  /** Set by the build effect: records the reader's position after a cursor move. */
  const trackSelection = useRef<(() => void) | null>(null);
  const uploadRef = useRef(onUploadImage);
  uploadRef.current = onUploadImage;
  // One compartment per editor, so switching the Reminder highlight is a
  // reconfigure rather than a rebuild that would drop history and selection.
  const remindersCompartment = useRef(new Compartment()).current;
  const remindersRef = useRef(reminders ?? false);
  remindersRef.current = reminders ?? false;
  // Likewise for the lock: a compartment, so locking reconfigures the open
  // editor instead of rebuilding it and losing history, scroll and selection.
  const lockCompartment = useRef(new Compartment()).current;
  const lockedRef = useRef(locked ?? false);
  lockedRef.current = locked ?? false;
  const onToggleLockRef = useRef(onToggleLock);
  onToggleLockRef.current = onToggleLock;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  
  // Forward the ref to the parent if provided
  useEffect(() => {
    if (forwardedRef && containerRef.current) {
      // We can't directly assign to a ref object, but we can use a callback ref pattern
      // For now, the parent will use its own ref via the forwarded ref
    }
  }, [forwardedRef]);
  // Read aloud: the reader highlights each sentence as it starts, and stops
  // when the note is edited, since its offsets would then point elsewhere.
  const reader = useReadAloud(speech, (segment) => {
    const view = viewRef.current;
    if (view) showReading(view, segment);
  });
  const readerRef = useRef(reader);
  readerRef.current = reader;
  const readFromCursor = () => {
    const view = viewRef.current;
    if (view) readerRef.current.start(segmentsFromHere(view));
  };
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onFollowRef = useRef(onFollow);
  onFollowRef.current = onFollow;

  useEffect(() => {
    if (!containerRef.current) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: content,
        extensions: baseExtensions(
          (value) => onChangeRef.current(value),
          lockCompartment.of(lockExtensions(lockedRef.current)),
          decorations ?? [],
          (change) => onActionRef.current?.(change),
          (link) => onFollowRef.current?.(link),
          remindersCompartment.of(reminderHighlights.of(remindersRef.current)),
          () => onToggleLockRef.current?.(),
          readAloudActions.of({
            readHighlighted: (target) => readerRef.current.start(highlightedSegments(target)),
            readFromHere: (target) => readerRef.current.start(segmentsFromHere(target)),
          }),
        ).concat([
          // The editor is keyed by note, so the note's path is fixed for
          // its lifetime and can be read once here.
          ...(notePath ? [imageResolver.of(resolverFor(notePath))] : []),
          imageUploader.of(
            uploadRef.current
              ? (file: Blob) => uploadRef.current?.(file) ?? Promise.reject(new Error("Uploads are off"))
              : null,
          ),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.effects.some((e) => e.is(programmaticEdit)))) {
              readerRef.current.stop();
            }
            if (update.selectionSet || update.docChanged) {
              setCursorInTable(inTable(update.state));
              setCursorOnLink(linkUnderCursor(update.state) !== null);
            }
            if (update.selectionSet) trackSelection.current?.();
          }),
        ]),
      }),
      parent: containerRef.current,
    });
    viewRef.current = view;

    // Reading position: put the reader back, then keep track of where they go.
    const scroller = view.scrollDOM;
    let moved = false;
    const markMoved = () => {
      moved = true;
    };
    const userInput = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const name of userInput) scroller.addEventListener(name, markMoved, { passive: true });

    let latest: ReadingPosition | null = null;
    const saved = restoreRef.current;
    const { highlightLine: openAtLine, scrollTarget: openAtOffset } = openAtRef.current;
    // An explicit open-at-line (a Card, a block link) wins over the memory.
    if (saved && openAtLine === undefined && openAtOffset === undefined) {
      latest = clampPosition(saved, view.state.doc.length);
      restoring.current = startRestore(
        view,
        saved,
        {
          request: (callback) => window.requestAnimationFrame(callback),
          cancel: (id) => window.cancelAnimationFrame(id),
        },
        () => moved,
      );
    }
    // Our own scrolling and selecting while the restore runs is not the
    // reader's, so it is not recorded over what is being restored.
    const settled = () => moved || restoring.current === null || restoring.current.done;
    let reportTimer: number | undefined;
    const report = (why: PositionReport) => {
      if (latest) onPositionRef.current?.(latest, why);
    };
    const track = () => {
      if (!settled()) return;
      latest = capturePosition(view);
      window.clearTimeout(reportTimer);
      reportTimer = window.setTimeout(() => report("track"), TRACK_DELAY_MS);
    };
    scroller.addEventListener("scroll", track, { passive: true });
    trackSelection.current = track;
    const onHidden = () => {
      if (document.visibilityState === "hidden") report("hide");
    };
    const onPageHide = () => report("hide");
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.clearTimeout(reportTimer);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
      scroller.removeEventListener("scroll", track);
      trackSelection.current = null;
      for (const name of userInput) scroller.removeEventListener(name, markMoved);
      restoring.current?.cancel();
      restoring.current = null;
      // `latest` was kept as the reader moved: the scroller of a view being
      // torn down may already read 0, so it is not asked now.
      report("leave");
      view.destroy();
      viewRef.current = null;
    };
    // The document is seeded once; later changes arrive through the effect below,
    // so that typing does not tear the editor down and rebuild it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === content) return;
    // A reload of the open note: the Service rewrote it (a tick's cascade, a
    // rescan) or the app edited it outside the editor. It stays out of undo
    // history, or Ctrl+Z would revert the Service's write as a user edit and
    // autosave would put the old text back, bypassing the completion route
    // (HANDOFF §8 trap 7). Only the changed span is replaced, so the cursor
    // maps through it instead of being thrown to the start. Opening another
    // note does not come through here: the caller keys this component by path,
    // so each note gets a fresh editor and a history of its own (#39).
    view.dispatch({
      changes: minimalChange(current, content),
      effects: programmaticEdit.of(null),
      annotations: Transaction.addToHistory.of(false),
    });
  }, [content]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: remindersCompartment.reconfigure(reminderHighlights.of(reminders ?? false)),
    });
  }, [reminders, remindersCompartment]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: lockCompartment.reconfigure(lockExtensions(locked ?? false)),
    });
  }, [locked, lockCompartment]);

  useEffect(() => {
    if (scrollTarget === undefined) return;
    const view = viewRef.current;
    if (!view) return;
    restoring.current?.cancel();
    const position = Math.min(scrollTarget, view.state.doc.length);
    view.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "start", yMargin: 24 }),
    });
  }, [scrollTarget]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || highlightLine === undefined) return;
    // An explicit open-at-line wins over the remembered position.
    restoring.current?.cancel();
    const line = view.state.doc.line(Math.max(1, Math.min(highlightLine, view.state.doc.lines)));
    view.dispatch({
      effects: [EditorView.scrollIntoView(line.from, { y: "center" }), flashLine.of(highlightLine)],
    });
    const timer = window.setTimeout(
      () => viewRef.current?.dispatch({ effects: flashLine.of(null) }),
      1600,
    );
    return () => window.clearTimeout(timer);
  }, [highlightLine]);

  // Combine refs: use both internal ref and forwarded ref
  const combinedRef = useMemo((): React.RefCallback<HTMLDivElement | null> => {
    return (node: HTMLDivElement | null) => {
      containerRef.current = node;
      if (forwardedRef) {
        if (typeof forwardedRef === "function") {
          forwardedRef(node);
        } else {
          forwardedRef.current = node;
        }
      }
    };
  }, [forwardedRef]);

  return (
    <>
      <InsertBar
        viewRef={viewRef}
        inTable={cursorInTable}
        canUpload={Boolean(onUploadImage)}
        onLink={cursorOnLink}
        locked={locked ?? false}
        canRead={reader.supported}
        onRead={readFromCursor}
      />
      <div
        className="note-editor"
        ref={combinedRef}
        style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      />
      <ReadAloudBar reader={reader} />
    </>
  );
}
