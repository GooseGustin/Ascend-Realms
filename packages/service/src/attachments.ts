import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { type OperationContext, OperationError } from "./operations.js";
import { resolveVaultEntry } from "./vault-path.js";

/**
 * Images in the vault: reading one for a note's embed, and storing one the
 * user pasted, dropped or picked.
 *
 * Stored images follow ADR-0007: the app re-encodes to WebP (at most 1600px
 * on the longest edge, quality about 80) before upload, and the Service names
 * the file by the SHA-256 of its bytes under `<Realm>/attachments/`. The same
 * image pasted twice is one file. The note links to it with an ordinary
 * relative Markdown link, so Obsidian shows it too.
 */

/** The image types an embed may name, by extension, with the type they are served as. */
const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

/** The largest upload accepted. A re-encoded 1600px WebP is far below it. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** An image read from the vault, ready to send. */
export interface VaultImage {
  bytes: Uint8Array;
  type: string;
  relative: string;
}

/**
 * The vault-relative places an embed's target may mean, most specific first,
 * the way Obsidian looks: beside the note, from the vault root, then in the
 * note's Realm's `attachments/` and in Core's. A target that climbs out of
 * the vault is dropped here; every survivor still goes through the path guard.
 */
export function imageCandidates(reference: string, from: string | undefined): string[] {
  let target = reference.trim();
  try {
    target = decodeURIComponent(target);
  } catch {
    // A stray `%` is part of the name, not an escape.
  }
  target = target.replace(/^<|>$/g, "");
  const candidates: string[] = [];
  const add = (value: string) => {
    const normalised = path.posix.normalize(value).replace(/^\.\//, "");
    if (normalised.startsWith("..") || normalised.startsWith("/") || normalised === ".") return;
    if (!candidates.includes(normalised)) candidates.push(normalised);
  };
  if (target.startsWith("/")) {
    add(target.slice(1));
    return candidates;
  }
  if (from) add(path.posix.join(path.posix.dirname(from), target));
  add(target);
  const name = path.posix.basename(target);
  const realm = from?.split("/")[0];
  if (realm) add(`${realm}/attachments/${name}`);
  add(`Core/attachments/${name}`);
  return candidates;
}

/**
 * Reads the image an embed names, or throws a 404. Only image types are
 * served, so this route cannot be used to read notes, config or anything
 * else in the vault.
 */
export async function readVaultImage(
  vault: string,
  reference: unknown,
  from: unknown,
): Promise<VaultImage> {
  if (typeof reference !== "string" || reference.trim() === "") {
    throw new OperationError("invalid_payload", "An image reference is required");
  }
  for (const candidate of imageCandidates(reference, typeof from === "string" ? from : undefined)) {
    const type = IMAGE_TYPES[path.posix.extname(candidate).toLowerCase()];
    if (!type) continue;
    const resolved = await resolveVaultEntry(vault, candidate, "entry").catch(() => undefined);
    if (!resolved) continue;
    const info = await stat(resolved.absolute).catch(() => undefined);
    if (!info?.isFile()) continue;
    return { bytes: await readFile(resolved.absolute), type, relative: resolved.relative };
  }
  throw new OperationError("not_found", `No image at ${reference}`, 404);
}

/** Whether `bytes` is a WebP file: `RIFF`, a length, then `WEBP`. */
export function isWebp(bytes: Uint8Array): boolean {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  return bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
}

/**
 * Stores an uploaded WebP under `<realm>/attachments/<sha256>.webp` and
 * returns its vault-relative path. An identical image is already there, so it
 * is not written again.
 */
export async function saveAttachment(
  context: OperationContext,
  realm: unknown,
  bytes: Uint8Array,
): Promise<{ path: string }> {
  if (typeof realm !== "string" || realm.trim() === "") {
    throw new OperationError("invalid_payload", "A Realm is required");
  }
  if (bytes.length === 0 || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new OperationError("invalid_payload", "An image must be between 1 byte and 10 MB", 413);
  }
  if (!isWebp(bytes)) throw new OperationError("invalid_payload", "Images are stored as WebP");

  const config = await resolveVaultEntry(context.vault, `${realm}/.realm.md`, "note").catch(() => undefined);
  if (!config || !(await stat(config.absolute).catch(() => undefined))?.isFile()) {
    throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  const target = await resolveVaultEntry(context.vault, `${realm}/attachments/${hash}.webp`, "entry");
  if (!(await stat(target.absolute).catch(() => undefined))) {
    await mkdir(path.dirname(target.absolute), { recursive: true });
    // Written beside the target and renamed into place, so a reader never
    // sees half an image.
    const temporary = `${target.absolute}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, bytes);
    await rename(temporary, target.absolute);
    context.onChange?.([target.relative]);
  }
  return { path: target.relative };
}
