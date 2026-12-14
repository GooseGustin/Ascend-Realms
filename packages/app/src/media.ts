import { Facet } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";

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

/** Builds the `<img>` for a target, with a readable stand-in when it cannot load. */
export function imageElement(src: string, target: string, alt: string, width: number | undefined): HTMLElement {
  const image = document.createElement("img");
  image.className = "cm-image";
  image.src = src;
  image.alt = alt;
  image.loading = "lazy";
  image.draggable = false;
  if (width) image.style.width = `${width}px`;
  image.addEventListener("error", () => {
    const missing = document.createElement("span");
    missing.className = "cm-image-missing";
    // An online image fails when the machine is offline; say which it was.
    missing.textContent = isExternal(target)
      ? `Image could not load (offline?): ${target}`
      : `Image not found: ${target}`;
    image.replaceWith(missing);
  });
  return image;
}

/** A rendered image. Clicking it moves the cursor there, which shows the source. */
export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly target: string,
    readonly alt: string,
    readonly width: number | undefined,
  ) {
    super();
  }

  override eq(other: ImageWidget): boolean {
    return other.src === this.src && other.width === this.width && other.alt === this.alt;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-image-wrap";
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
  if (!upload) return;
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
    if (files.length === 0 || !view.state.facet(imageUploader)) return false;
    event.preventDefault();
    void insertImages(view, files, view.state.selection.main.head);
    return true;
  },
  drop(event, view) {
    const files = imageFiles(event.dataTransfer);
    if (files.length === 0 || !view.state.facet(imageUploader)) return false;
    event.preventDefault();
    const position = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
    void insertImages(view, files, position);
    return true;
  },
});
