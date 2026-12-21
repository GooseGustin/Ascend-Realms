import { Facet } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { displayTarget, openableHref } from "./linkOpen";

/**
 * Images in a note, in the two spellings a vault uses: Markdown's
 * `![alt](target)` and Obsidian's `![[file.png]]`. A target is a web address
 * (drawn straight from the web) or a path in the vault (drawn through the
 * Service, which finds it the way Obsidian does). A width can follow a pipe,
 * `![alt|300](…)` or `![[file.png|300]]`, as in Obsidian.
 */
export interface ImageSpan {
  from: number;
  to: number;
  target: string;
  alt: string;
  width: number | undefined;
}

const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)/g;
const EMBED_IMAGE = /!\[\[([^\]|\n]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg))(?:\|(\d+)(?:x\d+)?)?\]\]/gi;

/** Splits Obsidian's `alt|300` into the alt text and the width. */
function splitAlt(alt: string): { alt: string; width: number | undefined } {
  const match = alt.match(/^(.*?)\|(\d+)(?:x\d+)?$/);
  return match ? { alt: match[1] ?? "", width: Number(match[2]) } : { alt, width: undefined };
}

/** Every image in `text`, in order. `excluded` are code ranges, where nothing is an image. */
export function findImages(
  text: string,
  excluded: readonly { from: number; to: number }[] = [],
): ImageSpan[] {
  const spans: ImageSpan[] = [];
  const blocked = (from: number, to: number) =>
    excluded.some((range) => from < range.to && to > range.from);
  for (const match of text.matchAll(MARKDOWN_IMAGE)) {
    const from = match.index;
    const to = from + match[0].length;
    if (blocked(from, to)) continue;
    const { alt, width } = splitAlt(match[1] ?? "");
    spans.push({ from, to, target: (match[2] ?? "").replace(/^<|>$/g, ""), alt, width });
  }
  for (const match of text.matchAll(EMBED_IMAGE)) {
    const from = match.index;
    const to = from + match[0].length;
    if (blocked(from, to)) continue;
    const target = (match[1] ?? "").trim();
    spans.push({ from, to, target, alt: target, width: match[2] ? Number(match[2]) : undefined });
  }
  return spans.sort((a, b) => a.from - b.from);
}

/** Whether a target is drawn straight from where it points, not from the vault. */
export function isExternal(target: string): boolean {
  return /^(?:https?:|data:image\/|blob:)/i.test(target);
}

/**
 * Turns an image target into a URL the browser can load. The editor does not
 * know which note it holds, so the caller supplies this through a facet; the
 * default serves vault paths from the vault root.
 */
export const imageResolver = Facet.define<(target: string) => string, (target: string) => string>({
  combine: (values) =>
    values[0] ?? ((target) => (isExternal(target) ? target : `/api/file?ref=${encodeURIComponent(target)}`)),
});

/** A resolver for the note at `notePath`, so relative targets are read from beside it. */
export function resolverFor(notePath: string): (target: string) => string {
  return (target) =>
    isExternal(target)
      ? target
      : `/api/file?ref=${encodeURIComponent(target)}&from=${encodeURIComponent(notePath)}`;
}

/**
 * What stands in for an image that would not load: a link-styled chip with the
 * alt text and, for a web address, its host. A link a paste wrongly marked as
 * an image (`![page](https://example.com/article)`) thus degrades to something
 * that reads and works as a link, not to a broken-image box. A web address can
 * be opened with Ctrl/Cmd+click on the chip or a click on its arrow, through
 * the same question as any link (`linkOpen.ts`); a vault path, which has no
 * host and nowhere to go, is shown as plain text and says so.
 */
export function imageFallback(target: string, alt: string): HTMLElement {
  const href = openableHref(target);
  const chip = document.createElement("span");
  chip.className = href ? "cm-image-chip" : "cm-image-chip cm-image-chip-inert";
  chip.setAttribute("role", "link");

  const label = document.createElement("span");
  label.className = "cm-image-chip-label";
  const name = alt.trim() || target.split(/[\\/]/).pop() || target;
  label.textContent = name;
  chip.append(label);

  if (href) {
    chip.dataset.linkUrl = href;
    chip.title = `${href}\nThe image did not load. Ctrl+click to open the link.`;
    const host = document.createElement("span");
    host.className = "cm-image-chip-host";
    host.textContent = displayTarget(href);
    const arrow = document.createElement("span");
    arrow.className = "cm-link-arrow";
    arrow.textContent = "↗";
    arrow.dataset.linkOpen = href;
    arrow.setAttribute("role", "button");
    arrow.setAttribute("aria-label", "Open link");
    chip.append(host, arrow);
  } else {
    chip.title = isExternal(target) ? `Image could not load: ${target}` : `Image not found: ${target}`;
    const where = document.createElement("span");
    where.className = "cm-image-chip-host";
    where.textContent = isExternal(target) ? "could not load" : "not found";
    chip.append(where);
  }
  return chip;
}

/** Builds the `<img>` for a target, which turns into a link chip if it cannot load. */
export function imageElement(src: string, target: string, alt: string, width: number | undefined): HTMLElement {
  const image = document.createElement("img");
  image.className = "cm-image";
  image.src = src;
  image.alt = alt;
  image.loading = "lazy";
  image.draggable = false;
  if (width) image.style.width = `${width}px`;
  image.addEventListener("error", () => image.replaceWith(imageFallback(target, alt)));
  return image;
}

/** A rendered image. Clicking it moves the cursor there, which shows the source. */
export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly target: string,
    readonly alt: string,
    readonly width: number | undefined,
    /**
     * Set when the picture stands in for a Markdown link whose `!` is missing:
     * the address Ctrl/Cmd+click may ask to open, as it would on the link.
     */
    readonly linkUrl?: string | undefined,
  ) {
    super();
  }

  override eq(other: ImageWidget): boolean {
    return (
      other.src === this.src &&
      other.width === this.width &&
      other.alt === this.alt &&
      other.linkUrl === this.linkUrl
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-image-wrap";
    if (this.linkUrl) {
      wrap.dataset.linkUrl = this.linkUrl;
      wrap.title = `${this.linkUrl}\nCtrl+click to open`;
    }
    wrap.append(imageElement(this.src, this.target, this.alt, this.width));
    return wrap;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * Re-encodes an image as WebP, at most 1600px on its longest edge, quality
 * 0.8 (ADR-0007), so a phone photo does not put megabytes into git history.
 */
export async function toWebp(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot re-encode images");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.8));
  if (!blob || blob.type !== "image/webp") throw new Error("This browser cannot encode WebP");
  return blob;
}

/** The path from the note's folder to `target`, both vault-relative, as a Markdown link spells it. */
export function relativeLink(notePath: string, target: string): string {
  const from = notePath.split("/").slice(0, -1);
  const to = target.split("/");
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared += 1;
  const up = from.slice(shared).map(() => "..");
  return [...up, ...to.slice(shared)].map((part) => encodeURIComponent(part)).join("/");
}

/**
 * Stores an image and returns the Markdown that embeds it. Supplied by the
 * caller, which knows the Realm and the note; null where uploads are off.
 */
export const imageUploader = Facet.define<
  ((file: Blob) => Promise<string>) | null,
  ((file: Blob) => Promise<string>) | null
>({ combine: (values) => values[0] ?? null });

/** Uploads `files` and inserts their embeds at `position`, one per line. */
export async function insertImages(view: EditorView, files: readonly Blob[], position: number): Promise<void> {
  const upload = view.state.facet(imageUploader);
  if (!upload || view.state.readOnly) return;
  const embeds: string[] = [];
  try {
    for (const file of files) embeds.push(await upload(file));
  } catch {
    // The uploader has already told the user what went wrong; whatever
    // stored before the failure is still embedded below.
  }
  if (embeds.length === 0) return;
  const line = view.state.doc.lineAt(Math.min(position, view.state.doc.length));
  const before = line.text.trim() === "" ? "" : "\n";
  const insert = `${before}${embeds.join("\n")}\n`;
  const at = line.text.trim() === "" ? line.from : line.to;
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
  view.focus();
}

function imageFiles(list: DataTransfer | null): File[] {
  return Array.from(list?.files ?? []).filter((file) => file.type.startsWith("image/"));
}

/** Pasting or dropping an image file stores it and embeds it where it landed. */
export const imageDropAndPaste = EditorView.domEventHandlers({
  paste(event, view) {
    const files = imageFiles(event.clipboardData);
    // A locked note stores no image: the upload would reach the Service and the embed could not be written.
    if (view.state.readOnly || files.length === 0 || !view.state.facet(imageUploader)) return false;
    event.preventDefault();
    void insertImages(view, files, view.state.selection.main.head);
    return true;
  },
  drop(event, view) {
    const files = imageFiles(event.dataTransfer);
    // A locked note stores no image: the upload would reach the Service and the embed could not be written.
    if (view.state.readOnly || files.length === 0 || !view.state.facet(imageUploader)) return false;
    event.preventDefault();
    const position = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
    void insertImages(view, files, position);
    return true;
  },
});
