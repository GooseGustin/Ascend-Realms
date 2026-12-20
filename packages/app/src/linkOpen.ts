import { Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";

/**
 * Opening a link from a note, with a question first.
 *
 * A note may hold links the user did not write (a pasted answer, an imported
 * page), and a click that leaves the app on the strength of text they did not
 * read is a poor default. So a link opens only by deliberate act, Ctrl/Cmd+click
 * on its text or a click on its small arrow, and then a popover shows the full
 * address and asks. A plain click still just places the cursor, which turns the
 * line into source for editing. Only `http:`, `https:` and `mailto:` can ever
 * be opened; anything else (`javascript:`, `data:`, `file:`, a vault path) is
 * drawn inert and no gesture opens it.
 *
 * The question is a CodeMirror tooltip, built like the Card popover, never a
 * browser dialog.
 */

/** The schemes a link may open with. */
const OPENABLE_SCHEMES = new Set(["http:", "https:", "mailto:"]);

/** A link the user asked to open, while the popover is up. */
export interface LinkRequest {
  /** The document position the popover hangs from. */
  pos: number;
  /** The normalised address that Open would go to. */
  href: string;
}

/**
 * The address a link would open, or null when it must never open. Only the
 * three schemes above pass; a relative path or anything unparseable does not.
 */
export function openableHref(raw: string): string | null {
  const text = raw.trim().replace(/^<|>$/g, "").trim();
  if (text === "") return null;
  try {
    const url = new URL(text);
    return OPENABLE_SCHEMES.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** The name the question uses for a link: its host, or the address for a mail link. */
export function displayTarget(href: string): string {
  try {
    const url = new URL(href);
    return url.protocol === "mailto:" ? url.pathname : url.host;
  } catch {
    return href;
  }
}

/**
 * Opens `href` in a new tab. It goes through a real anchor with
 * `rel="noopener noreferrer"`, so the new page cannot reach back into the
 * app through `window.opener` and is not told where the link came from.
 * Returns false, opening nothing, for an address that may not open.
 */
export function openInNewTab(href: string): boolean {
  const safe = openableHref(href);
  if (safe === null) return false;
  const anchor = document.createElement("a");
  anchor.href = safe;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.click();
  return true;
}

const showRequest = StateEffect.define<LinkRequest>();
const hideRequest = StateEffect.define<null>();

/**
 * The link being asked about, or null. Any edit or selection change from
 * elsewhere closes it, so the question never outlives the text it is about.
 */
export const linkRequest = StateField.define<LinkRequest | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(showRequest)) return effect.value;
      if (effect.is(hideRequest)) return null;
    }
    if (value && (transaction.docChanged || transaction.selection !== undefined)) return null;
    return value;
  },
  provide: (field) => showTooltip.from(field, (request) => (request ? confirmTooltip(request) : null)),
});

/**
 * Asks whether to open a link. False, and nothing shown, for an address that
 * may not open, so an inert link stays inert whichever way it was clicked.
 */
export function askToOpenLink(view: EditorView, pos: number, raw: string): boolean {
  const href = openableHref(raw);
  if (href === null) return false;
  view.dispatch({ effects: showRequest.of({ pos: Math.min(pos, view.state.doc.length), href }) });
  return true;
}

/** Closes the question and gives the editor its focus back. */
function close(view: EditorView): void {
  view.dispatch({ effects: hideRequest.of(null) });
  view.focus();
}

function confirmTooltip(request: LinkRequest): Tooltip {
  return {
    pos: request.pos,
    above: false,
    create(view) {
      const dom = document.createElement("div");
      dom.className = "cm-tooltip cm-link-popover";
      dom.setAttribute("role", "dialog");
      dom.setAttribute("aria-label", "Open link");

      const question = document.createElement("p");
      question.className = "cm-link-question";
      question.textContent = `Open ${displayTarget(request.href)} in your browser?`;

      const address = document.createElement("code");
      address.className = "cm-link-address";
      address.textContent = request.href;

      const hint = document.createElement("p");
      hint.className = "cm-link-hint";
      hint.textContent = "Tip: Ctrl+click (Cmd+click on a Mac) a link to get here directly.";

      const actions = document.createElement("div");
      actions.className = "cm-link-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.title = "Cancel (Esc)";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "cm-link-open-button";
      open.textContent = "Open";
      actions.append(cancel, open);

      dom.append(question, address, hint, actions);

      // Mousedown, not click: the editor would otherwise take focus and
      // move the selection first, which closes the question before it lands.
      open.addEventListener("mousedown", (event) => {
        event.preventDefault();
        openInNewTab(request.href);
        close(view);
      });
      cancel.addEventListener("mousedown", (event) => {
        event.preventDefault();
        close(view);
      });
      dom.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          // Kept from the workspace's own Escape, which would close the Right Panel too.
          event.preventDefault();
          event.stopPropagation();
          close(view);
        } else if (event.key === "Enter" && event.target === open) {
          event.preventDefault();
          openInNewTab(request.href);
          close(view);
        }
      });
      // Focus waits for the update that mounted the popover to finish: moving
      // focus mid-update makes the browser report a selection change that
      // CodeMirror cannot take while it is still updating.
      return { dom, mount: () => void queueMicrotask(() => open.focus()) };
    },
  };
}

/** Where a click landed, as the link it is on or the arrow beside it. */
function linkAt(target: EventTarget | null): { url: string; arrow: boolean } | null {
  if (!(target instanceof Element)) return null;
  const arrow = target.closest<HTMLElement>("[data-link-open]");
  if (arrow?.dataset.linkOpen !== undefined) return { url: arrow.dataset.linkOpen, arrow: true };
  const link = target.closest<HTMLElement>("[data-link-url]");
  if (link?.dataset.linkUrl !== undefined) return { url: link.dataset.linkUrl, arrow: false };
  return null;
}

/**
 * The gestures. Ctrl/Cmd+click on a rendered link, or a click on its arrow,
 * asks; a plain click on the text is left to CodeMirror, which places the
 * cursor. Esc closes the question wherever focus is. An inert link (no `data-link-url`)
 * has nothing to ask about, so neither gesture does anything.
 */
export const linkOpening: Extension = [
  linkRequest,
  EditorView.domEventHandlers({
    mousedown(event, view) {
      const hit = linkAt(event.target);
      if (!hit) return false;
      if (!hit.arrow && !(event.ctrlKey || event.metaKey)) return false;
      const pos = view.posAtDOM(event.target as Node);
      // Handled even when the address may not open: an inert link must not
      // fall through to a cursor move that a Ctrl+click did not mean.
      event.preventDefault();
      askToOpenLink(view, pos, hit.url);
      return true;
    },
  }),
  Prec.high(
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (!view.state.field(linkRequest, false)) return false;
          close(view);
          return true;
        },
      },
    ]),
  ),
];
