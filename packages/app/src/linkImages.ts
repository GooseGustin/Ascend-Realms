import type { EditorState } from "@codemirror/state";
import { EditorView, type KeyBinding } from "@codemirror/view";
import { codeRanges, overlaps, type TextSpan } from "./markup";

/**
 * Links that should have been images.
 *
 * An AI answer pasted as Markdown often carries an image as `[alt](https://…/pic.png)`
 * where `![alt](…)` was meant, and the editor then shows a link, not a picture.
 * This module adds the missing `!`, on paste and on demand, but only where the
 * destination is plainly an image by its spelling. It never asks the network:
 * fetching a pasted address to see what it is would leak that the user pasted it
 * and open the editor to server-side request tricks, and the spelling is enough.
 * A link that is not obviously an image is left alone; the command that toggles
 * the `!` on the link under the cursor is for the ones that are.
 */

/** File endings that make a destination an image. */
const IMAGE_ENDING = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i;

/**
 * A Markdown link, with or without the `!`. The label holds no `[`, so the
 * outer link of `[![alt](img)](page)` is not mistaken for one that starts at
 * the inner image's bracket. Group 1 is the `!` when there is one, 2 the label,
 * 3 the destination (angle brackets allowed, so a path may hold spaces).
 */
const MARKDOWN_LINK = /(!?)\[([^[\]\n]*)\]\(\s*(<[^>\n]+>|[^\s)]*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;

/** An Obsidian attachment link, `[[pic.png]]`, which embeds only with the `!`. */
const ATTACHMENT_LINK = /(!?)\[\[([^\]|\n]+\.(?:png|jpe?g|gif|webp|svg|avif|bmp))(?:\|[^\]\n]*)?\]\]/gi;

/** A link in a piece of text, and where its `!` would go. */
export interface LinkSpan {
  from: number;
  to: number;
  /** Whether the link already has its leading `!`. */
  image: boolean;
  /** The destination as written, without angle brackets. Empty for an attachment link. */
  destination: string;
  /** True for `[[pic.png]]`, whose destination is its name. */
  attachment: boolean;
  /** Where the label text sits, between the brackets; empty for an attachment link. */
  labelFrom: number;
  labelTo: number;
}

/**
 * Whether a link destination is plainly an image: a `data:image/` URI, or a
 * path (ignoring any query or fragment) that ends in a known image extension,
 * on the web or in the vault. Any other scheme, such as `javascript:` or
 * `mailto:`, is not.
 */
export function isImageDestination(destination: string): boolean {
  const target = destination.trim().replace(/^<|>$/g, "").trim();
  if (target === "") return false;
  if (/^data:image\//i.test(target)) return true;
  let path: string;
  if (/^(?:https?:)?\/\//i.test(target)) {
    try {
      path = new URL(target, "https://placeholder.invalid").pathname;
    } catch {
      return false;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    // Some other scheme: not something this can call an image.
    return false;
  } else {
    path = target.split(/[?#]/)[0] ?? "";
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // A stray `%` is not an escape; the raw spelling is still checked.
  }
  return IMAGE_ENDING.test(path);
}

/**
 * The code in a pasted piece of text: fenced blocks and inline code spans.
 * Pasted text has no syntax tree yet, so the two forms that matter are found
 * by hand. A fence runs to a closing fence of the same character, or to the end.
 */
export function plainCodeSpans(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  let offset = 0;
  let fence: { from: number; character: string; length: number } | null = null;
  const inline: TextSpan[] = [];
  for (const line of text.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const closing = marker?.[1];
      if (closing && closing[0] === fence.character && closing.length >= fence.length && line.trim() === closing) {
        spans.push({ from: fence.from, to: Math.min(text.length, lineStart + line.length) });
        fence = null;
      }
      continue;
    }
    if (marker?.[1]) {
      fence = { from: lineStart, character: marker[1][0] ?? "`", length: marker[1].length };
      continue;
    }
    // Inline code: a run of n backticks closes at the next run of exactly n.
    for (let index = 0; index < line.length; ) {
      if (line[index] !== "`") {
        index += 1;
        continue;
      }
      let run = 0;
      while (line[index + run] === "`") run += 1;
      let search = index + run;
      let closed = -1;
      while (search < line.length) {
        if (line[search] !== "`") {
          search += 1;
          continue;
        }
        let candidate = 0;
        while (line[search + candidate] === "`") candidate += 1;
        if (candidate === run) {
          closed = search + candidate;
          break;
        }
        search += candidate;
      }
      if (closed === -1) {
        index += run;
      } else {
        inline.push({ from: lineStart + index, to: lineStart + closed });
        index = closed;
      }
    }
  }
  if (fence) spans.push({ from: fence.from, to: text.length });
  return [...spans, ...inline];
}

/** Every Markdown and attachment link in `text` outside `excluded`, with or without its `!`. */
export function findLinks(text: string, excluded: readonly TextSpan[] = []): LinkSpan[] {
  const found: LinkSpan[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const from = match.index;
    const to = from + match[0].length;
    if (overlaps(excluded, from, to)) continue;
    found.push({
      from,
      to,
      image: match[1] === "!",
      destination: (match[3] ?? "").replace(/^<|>$/g, ""),
      attachment: false,
      labelFrom: from + (match[1] === "!" ? 2 : 1),
      labelTo: from + (match[1] === "!" ? 2 : 1) + (match[2] ?? "").length,
    });
  }
  for (const match of text.matchAll(ATTACHMENT_LINK)) {
    const from = match.index;
    const to = from + match[0].length;
    if (overlaps(excluded, from, to)) continue;
    found.push({ from, to, image: match[1] === "!", destination: "", attachment: true, labelFrom: from, labelTo: from });
  }
  return found.sort((a, b) => a.from - b.from);
}

/**
 * `text` with a `!` added before every link that is plainly an image and does
 * not have one, and how many were marked. Everything else, including the
 * spelling of the links it changes, is untouched, so running it twice marks
 * nothing the second time.
 */
export function markImageLinks(
  text: string,
  excluded: readonly TextSpan[] = plainCodeSpans(text),
): { text: string; count: number } {
  const targets = findLinks(text, excluded).filter(
    (link) => !link.image && (link.attachment || isImageDestination(link.destination)),
  );
  let result = "";
  let cursor = 0;
  for (const link of targets) {
    result += `${text.slice(cursor, link.from)}!`;
    cursor = link.from;
  }
  return { text: result + text.slice(cursor), count: targets.length };
}

/** Whether `pos` is inside code, where a paste or a command must leave links as they are. */
function insideCode(state: EditorState, pos: number): boolean {
  return codeRanges(state).some((range) => pos > range.from && pos < range.to);
}

/**
 * Pasting plain text with image links marks them as images, as part of the
 * paste itself: one transaction, so one undo takes the whole paste back. A
 * paste with nothing to mark, any file in the clipboard (the image paste
 * handler's business), or a cursor inside code is left to CodeMirror, which
 * keeps the paste byte for byte.
 */
export const markPastedImageLinks = EditorView.domEventHandlers({
  paste(event, view) {
    const data = event.clipboardData;
    if (view.state.readOnly || !data || data.files.length > 0) return false;
    const pasted = data.getData("text/plain");
    if (!pasted.includes("](") && !pasted.includes("[[")) return false;
    if (view.state.selection.ranges.some((range) => insideCode(view.state, range.from) || insideCode(view.state, range.to))) {
      return false;
    }
    const marked = markImageLinks(pasted);
    if (marked.count === 0) return false;
    event.preventDefault();
    view.dispatch(view.state.replaceSelection(marked.text), { userEvent: "input.paste", scrollIntoView: true });
    return true;
  },
});

/**
 * Adds the missing `!` to every plainly-image link in the selection, or in the
 * whole note when nothing is selected. False when there was nothing to mark, so
 * the key falls through and the caller can say so.
 */
export function markLinksAsImages(view: EditorView): boolean {
  const { state } = view;
  const text = state.doc.toString();
  const ranges = state.selection.ranges.filter((range) => !range.empty);
  const areas: TextSpan[] = ranges.length > 0 ? ranges.map((r) => ({ from: r.from, to: r.to })) : [{ from: 0, to: text.length }];
  const excluded = codeRanges(state);
  const inserts: number[] = [];
  for (const area of areas) {
    for (const link of findLinks(text, excluded)) {
      if (link.image || link.from < area.from || link.to > area.to) continue;
      if (link.attachment || isImageDestination(link.destination)) inserts.push(link.from);
    }
  }
  const unique = [...new Set(inserts)].sort((a, b) => a - b);
  if (unique.length === 0) return false;
  view.dispatch({ changes: unique.map((at) => ({ from: at, insert: "!" })), userEvent: "input" });
  return true;
}

/**
 * The Markdown link the cursor is on, or null: what the toolbar's toggle
 * button needs to know to enable itself, and what the command acts on. Links
 * in code and `[[attachment]]` links never count.
 */
export function linkUnderCursor(state: EditorState): LinkSpan | null {
  const head = state.selection.main.head;
  return (
    findLinks(state.doc.toString(), codeRanges(state)).find(
      (candidate) => !candidate.attachment && head >= candidate.from && head <= candidate.to,
    ) ?? null
  );
}

/**
 * Adds or removes the `!` on the Markdown link under the cursor, whatever its
 * destination looks like: the way to force a link the spelling check would not
 * call an image, and to undo one it did. False when the cursor is not in one.
 */
export function toggleLinkImage(view: EditorView): boolean {
  const link = linkUnderCursor(view.state);
  if (!link) return false;
  view.dispatch({
    changes: link.image ? { from: link.from, to: link.from + 1 } : { from: link.from, insert: "!" },
    userEvent: "input",
  });
  return true;
}

/** Mod-Alt-i marks the plain image links; Mod-Alt-Shift-i toggles the one under the cursor. */
export const linkImageKeys: KeyBinding[] = [
  { key: "Mod-Alt-i", run: markLinksAsImages },
  { key: "Mod-Alt-Shift-i", run: toggleLinkImage },
];
