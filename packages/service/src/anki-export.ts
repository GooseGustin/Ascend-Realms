import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cardLineContent, type IndexedCard } from "@ascend/shared";
import type { Database } from "bun:sqlite";
import { deriveBlockId, exportGuid } from "./anki-import.js";
import { imageReferences, markdownToAnkiHtml } from "./anki-export-html.js";
import { buildApkg, NOTE_TYPE_NAMES, type ExportKind, type PackageMedia, type PackageNote } from "./anki-package.js";
import { MAX_MEDIA_BYTES } from "./anki-source.js";
import { imageCandidates } from "./attachments.js";
import { queryCards, queryRealms, scanVault } from "./indexer.js";
import { OperationError } from "./operations.js";
import { resolveVaultEntry } from "./vault-path.js";
import { resolveRealmSource } from "./widgets.js";

/**
 * Anki export (#81): a Realm's Cards, a folder's or a note's, as an `.apkg`
 * or a CSV.
 *
 * Read-only by construction: it reads the index and the notes' embedded
 * images, and returns bytes. Nothing is written into the vault, and no state
 * is kept about what was exported, so an export can be run any number of
 * times and a second one is the same as the first.
 *
 * Identity. Each Anki note's `guid` is `asc-<blockid>`, the Card line's own
 * six-character block id, so importing the file back (`anki-import.ts`
 * recognises the form) writes the same `^blockid` on the same line and finds
 * the lines already there. A Card with no block id yet gets a stable stand-in
 * derived from its note path and text.
 */

/** What the route hands over: the query string as given. */
export interface AnkiExportInput {
  scope: unknown;
  path: unknown;
  format: unknown;
}

/** What an export needs: the vault, and the index to read Cards from. */
export interface AnkiExportContext {
  vault: string;
  database: Database;
  /** Milliseconds since the epoch; tests fix it so an `.apkg` is the same bytes each time. */
  now?: number | undefined;
}

/** The finished download. */
export interface AnkiExport {
  bytes: Uint8Array;
  contentType: string;
  /** A plain ASCII file name, `ascend-<name>.apkg` or `.csv`. */
  filename: string;
  /** Anki notes written. */
  notes: number;
  /** Cards those notes make: two for a reversible line, one per cloze number. */
  cards: number;
  /** Images that were embedded in the `.apkg`, or referenced by name in a CSV. */
  media: number;
}

const invalid = (message: string) => new OperationError("invalid_export", message, 400);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"]);

interface ExportLine {
  path: string;
  line: number;
  text: string;
  blockId: string | undefined;
  kind: ExportKind;
  front: string;
  back: string;
  /** Template indexes: `[0]`, `[0, 1]` or the cloze numbers minus one. */
  ords: number[];
}

/** The Realm and the index `source` an export names, or a 400 saying why not. */
async function resolveScope(
  context: AnkiExportContext,
  input: AnkiExportInput,
): Promise<{ realm: string; source: string | undefined; label: string }> {
  const { scope } = input;
  if (scope !== "realm" && scope !== "folder" && scope !== "note") throw invalid("scope must be realm, folder or note.");
  if (typeof input.path !== "string" || input.path.trim() === "") throw invalid("A path is required.");
  const requested = input.path.trim();
  const realms = queryRealms(context.database).filter((entry) => entry.path !== "Core");
  const realmOf = (value: string): string => {
    const name = value.split("/")[0] ?? "";
    if (!realms.some((entry) => entry.path === name)) throw invalid(`"${value}" is not inside a Realm that holds Cards.`);
    return name;
  };
  if (scope === "realm") {
    const realm = realmOf(requested.replace(/\/+$/, ""));
    if (requested.replace(/\/+$/, "") !== realm) throw invalid(`"${requested}" is not a Realm.`);
    return { realm, source: undefined, label: realm };
  }
  const realm = realmOf(requested);
  let source: string;
  try {
    source = await resolveRealmSource(context.vault, realm, requested);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : "That path is not inside a Realm.");
  }
  if (scope === "folder" && !source.endsWith("/")) throw invalid(`"${requested}" is a note, not a folder.`);
  if (scope === "note" && source.endsWith("/")) throw invalid(`"${requested}" is a folder, not a note.`);
  const label = source.replace(/\/$/, "").split("/").pop()?.replace(/\.md$/i, "") ?? realm;
  return { realm, source, label };
}

/** Groups the index's Cards, one row per side, back into the lines they came from. */
function groupLines(cards: readonly IndexedCard[]): ExportLine[] {
  const lines = new Map<string, IndexedCard[]>();
  for (const card of cards) {
    const key = `${card.path}\0${card.line}`;
    const list = lines.get(key);
    if (list) list.push(card);
    else lines.set(key, [card]);
  }
  const result: ExportLine[] = [];
  for (const sides of lines.values()) {
    const first = sides[0];
    if (!first) continue;
    const clozes = sides.filter((card) => card.side.startsWith("c"));
    const base = { path: first.path, line: first.line, text: first.text, blockId: first.blockId };
    if (clozes.length > 0) {
      const ords = clozes.map((card) => Number(card.side.slice(1)) - 1).sort((a, b) => a - b);
      result.push({ ...base, kind: "cloze", front: cardLineContent(first.text), back: "", ords });
      continue;
    }
    const forward = sides.find((card) => card.side === "fwd");
    if (!forward) continue;
    const reversed = sides.some((card) => card.side === "rev");
    result.push({
      ...base,
      kind: reversed ? "reversed" : "basic",
      front: forward.front,
      back: forward.back,
      ords: reversed ? [0, 1] : [0],
    });
  }
  return result;
}

interface ReadImage {
  name: string;
  bytes: Uint8Array;
}

/** Reads each image a line embeds, once per distinct file, named by its content hash. */
async function readImages(
  vault: string,
  lines: readonly ExportLine[],
): Promise<{ named: Map<string, string>; files: Map<string, ReadImage> }> {
  const named = new Map<string, string>();
  const files = new Map<string, ReadImage>();
  const byFile = new Map<string, ReadImage | null>();
  for (const line of lines) {
    for (const reference of new Set([...imageReferences(line.front), ...imageReferences(line.back)])) {
      const key = `${line.path}\0${reference}`;
      if (named.has(key) || /^[a-z][a-z0-9+.-]*:/i.test(reference)) continue;
      for (const candidate of imageCandidates(reference, line.path)) {
        const extension = path.posix.extname(candidate).slice(1).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) continue;
        const known = byFile.get(candidate);
        if (known !== undefined) {
          if (known) named.set(key, known.name);
          if (known) break;
          continue;
        }
        const resolved = await resolveVaultEntry(vault, candidate, "entry").catch(() => undefined);
        const info = resolved ? await stat(resolved.absolute).catch(() => undefined) : undefined;
        if (!resolved || !info?.isFile() || info.size > MAX_MEDIA_BYTES) {
          byFile.set(candidate, null);
          continue;
        }
        const bytes = new Uint8Array(await readFile(resolved.absolute));
        const name = `${createHash("sha256").update(bytes).digest("hex")}.${extension}`;
        const image = { name, bytes };
        byFile.set(candidate, image);
        files.set(name, image);
        named.set(key, name);
        break;
      }
    }
  }
  return { named, files };
}

/** The guid for each line: its block id, or a stand-in that no other line in the export shares. */
function assignGuids(lines: readonly ExportLine[]): string[] {
  const used = new Set<string>();
  return lines.map((line) => {
    let id = line.blockId;
    for (let attempt = 0; id === undefined || used.has(id); attempt += 1) {
      id = deriveBlockId("export", `${line.path}\0${line.text}`, attempt);
    }
    used.add(id);
    return exportGuid(id);
  });
}

/** A deck name from a note path: `Studying/Lectures/Cells.md` is `Studying::Lectures::Cells`. */
export function deckName(notePath: string): string {
  return notePath
    .replace(/\.md$/i, "")
    .split("/")
    .map((segment) => segment.replace(/[:\u0000-\u001f]+/g, "-").trim() || "Untitled")
    .join("::");
}

const csvCell = (value: string): string => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const csvTag = (notePath: string): string => notePath.replace(/\s+/g, "_");

function buildCsv(notes: readonly PackageNote[], paths: readonly string[]): string {
  const kinds = new Set(notes.map((note) => note.kind));
  const single = kinds.size === 1 ? [...kinds][0] : undefined;
  const header = ["#separator:Comma", "#html:true"];
  if (single) header.push(`#notetype:${NOTE_TYPE_NAMES[single]}`);
  else header.push("#notetype column:4");
  header.push("#tags column:3");
  const rows = notes.map((note, index) => {
    const cells = [note.fields[0], note.fields[1], csvTag(paths[index] ?? "")];
    if (!single) cells.push(NOTE_TYPE_NAMES[note.kind]);
    return cells.map(csvCell).join(",");
  });
  return `${[...header, ...rows].join("\n")}\n`;
}

/** `ascend-<name>` as a file name that is the same on every filesystem and safe in a header. */
function fileSlug(label: string): string {
  const slug = label.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60);
  return slug === "" ? "ascend-cards" : `ascend-${slug}`;
}

/**
 * Exports the Cards in a scope.
 *
 * Throws an `OperationError`: a 400 for a bad scope, format or path (outside
 * the vault, outside every Realm, or in Core), and a 404 `no_cards` when the
 * scope holds no Card, so the caller never gets an empty file.
 */
export async function exportAnki(context: AnkiExportContext, input: AnkiExportInput): Promise<AnkiExport> {
  const { format } = input;
  if (format !== "apkg" && format !== "csv") throw invalid("format must be apkg or csv.");
  const { realm, source, label } = await resolveScope(context, input);
  // A note edited a moment ago, or in Obsidian, is in the export. The scan
  // writes only to the cache.
  await scanVault(context.database, context.vault);
  const lines = groupLines(queryCards(context.database, { realm, ...(source ? { source } : {}) }));
  if (lines.length === 0) throw new OperationError("no_cards", "No Cards in that scope.", 404);

  const images = await readImages(context.vault, lines);
  const guids = assignGuids(lines);
  const notes: PackageNote[] = lines.map((line, index) => {
    const linker = (reference: string) => images.named.get(`${line.path}\0${reference}`);
    return {
      guid: guids[index] ?? "",
      kind: line.kind,
      fields: [markdownToAnkiHtml(line.front, linker), markdownToAnkiHtml(line.back, linker)],
      deck: deckName(line.path),
      tags: [csvTag(line.path)],
      ords: line.ords,
    };
  });
  const cards = notes.reduce((sum, note) => sum + note.ords.length, 0);
  const filename = `${fileSlug(label)}.${format}`;
  const usedMedia = new Set<string>();
  for (const note of notes) for (const match of note.fields.join(" ").matchAll(/<img src="([^"]+)">/g)) usedMedia.add(match[1] ?? "");
  const media: PackageMedia[] = [...usedMedia]
    .map((name) => images.files.get(name))
    .filter((file): file is ReadImage => file !== undefined);

  if (format === "csv") {
    return {
      bytes: new TextEncoder().encode(buildCsv(notes, lines.map((line) => line.path))),
      contentType: "text/csv; charset=utf-8",
      filename,
      notes: notes.length,
      cards,
      media: media.length,
    };
  }
  return {
    bytes: buildApkg(notes, media, context.now ?? Date.now()),
    contentType: "application/octet-stream",
    filename,
    notes: notes.length,
    cards,
    media: media.length,
  };
}
