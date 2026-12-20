import { createHash } from "node:crypto";
import path from "node:path";
import { Database } from "bun:sqlite";
import { unzipSync } from "fflate";
import { OperationError } from "./operations.js";

/**
 * Reading what an Anki export holds (#80): a `.apkg` (a zip around a legacy
 * SQLite collection plus media) or a CSV. Nothing here touches the vault; it
 * turns bytes into plain data the importer plans from, and refuses what it
 * cannot read with a message the user can act on.
 */

/** Largest upload accepted, which is also Bun's own default request-body cap. */
export const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
/** Most the archive may claim to unpack to, summed over every entry: the zip-bomb guard. */
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
/** Largest `collection` database accepted. */
export const MAX_COLLECTION_BYTES = 128 * 1024 * 1024;
/** Largest single media file kept; a bigger one is skipped and counted, not a failure. */
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
/** Most entries an archive may hold. */
export const MAX_ENTRIES = 100_000;
/** Largest CSV accepted. */
export const MAX_CSV_BYTES = 20 * 1024 * 1024;

/** The media types a note may embed, by extension. Anything else is left out. */
export const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "mp3", "ogg", "wav", "m4a", "mp4", "webm",
]);

/** How a note type maps to a Card line. */
export type NoteKind = "basic" | "reversed" | "cloze" | "other";

/** One Anki note, as the importer needs it. */
export interface SourceNote {
  /** Stable identity across exports: Anki's `guid`, or a content hash for CSV. */
  guid: string;
  /** Anki's note id, which orders notes so a re-import claims block ids in the same order. */
  order: number;
  /** The deck the note's first Card sits in, `Parent::Child`. */
  deck: string;
  kind: NoteKind;
  /** The note type's name, for the report. */
  typeName: string;
  /** Raw HTML fields. */
  fields: string[];
  /** Tags, for the deck note's frontmatter (CSV only). */
  tags: string[];
  /** Whether fields are HTML, as Anki's are; false for plain-text CSV. */
  html: boolean;
}

/** One Card: which note and which of its templates. */
export interface SourceCard {
  guid: string;
  /** Anki's template index: 0 is the front, 1 the reverse, and a cloze's is `N - 1`. */
  ord: number;
}

/** One revlog row. */
export interface SourceReview {
  /** Epoch milliseconds of the review. */
  at: number;
  cardId: number;
  ease: number;
  type: number;
}

/** A media file the archive carries. */
export interface SourceMedia {
  name: string;
  bytes: Uint8Array;
  hash: string;
  extension: string;
}

/** Everything read from one export. */
export interface SourceSet {
  format: "apkg" | "csv";
  notes: SourceNote[];
  cards: Map<number, SourceCard>;
  reviews: SourceReview[];
  /** By the name a field refers to the file by. */
  media: Map<string, SourceMedia>;
  /** Media left out for an unsafe name or a size over the cap. */
  mediaSkipped: number;
}

const bad = (message: string, status = 400) => new OperationError("invalid_import", message, status);

const REEXPORT =
  "This deck was exported in Anki's newer format, which Ascend cannot read. In Anki choose Export, tick \"Support older Anki versions\", and export again.";

interface ArchiveEntry {
  name: string;
  size: number;
}

/** Every entry of a zip with its declared unpacked size, without unpacking any. */
function listEntries(bytes: Uint8Array): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  try {
    unzipSync(bytes, {
      filter: (file) => {
        entries.push({ name: file.name, size: file.originalSize });
        return false;
      },
    });
  } catch {
    throw bad("That file is not a readable .apkg (it is not a zip archive).");
  }
  return entries;
}

/** Unpacks only the named entries. A header that understates its size truncates at that size, so the cap holds. */
function unpack(bytes: Uint8Array, wanted: ReadonlySet<string>): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, { filter: (file) => wanted.has(file.name) });
  } catch {
    throw bad("That .apkg could not be unpacked; it may be damaged.");
  }
}

/** Whether `name` is a plain file name safe to read a media file by: no separator, no traversal, no control characters. */
export function isSafeMediaName(name: string): boolean {
  return (
    name !== "" &&
    name.length <= 255 &&
    name !== "." &&
    name !== ".." &&
    !/[\\/:\u0000-\u001f]/.test(name) &&
    !name.includes("..")
  );
}

interface ModelJson {
  name?: unknown;
  type?: unknown;
  flds?: unknown;
  tmpls?: unknown;
}

function classify(model: ModelJson): NoteKind {
  if (model.type === 1) return "cloze";
  const fields = Array.isArray(model.flds) ? (model.flds as Array<{ name?: unknown }>) : [];
  const templates = Array.isArray(model.tmpls) ? (model.tmpls as Array<{ qfmt?: unknown }>) : [];
  if (fields.length !== 2) return "other";
  const [front, back] = fields.map((field) => `{{${String(field.name)}}}`);
  const asks = (index: number, field: string | undefined, other: string | undefined) => {
    const question = String(templates[index]?.qfmt ?? "");
    return field !== undefined && question.includes(field) && !(other !== undefined && question.includes(other));
  };
  if (templates.length === 1 && asks(0, front, back)) return "basic";
  if (templates.length === 2 && asks(0, front, back) && asks(1, back, front)) return "reversed";
  return "other";
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Reads a `.apkg`: refuses the newer zstd collection (`collection.anki21b`)
 * with the re-export instruction, reads the legacy SQLite one from memory, and
 * loads the media the archive names.
 */
export function readApkg(bytes: Uint8Array): SourceSet {
  if (bytes.length > MAX_ARCHIVE_BYTES) throw bad("That file is larger than 128 MB.", 413);
  const entries = listEntries(bytes);
  if (entries.length > MAX_ENTRIES) throw bad("That archive holds too many files.", 413);
  if (entries.reduce((sum, entry) => sum + entry.size, 0) > MAX_UNPACKED_BYTES) {
    throw bad("That archive unpacks to more than 256 MB, which Ascend will not import.", 413);
  }
  const names = new Set(entries.map((entry) => entry.name));
  // The newer export also carries a stub `collection.anki2`, so the zstd file
  // is looked for first: the stub would import as an empty deck.
  if (names.has("collection.anki21b")) throw bad(REEXPORT);
  const collectionName = names.has("collection.anki21") ? "collection.anki21" : names.has("collection.anki2") ? "collection.anki2" : undefined;
  if (!collectionName) throw bad("That archive holds no Anki collection. Is it an .apkg export?");
  if ((entries.find((entry) => entry.name === collectionName)?.size ?? 0) > MAX_COLLECTION_BYTES) {
    throw bad("That collection is larger than Ascend will read.", 413);
  }

  const mediaIndex = parseJsonObject(
    new TextDecoder().decode(unpack(bytes, new Set(["media"]))["media"] ?? new Uint8Array()),
  );
  const database = readCollection(unpack(bytes, new Set([collectionName]))[collectionName]);
  const set = readLegacyCollection(database);
  database.close();

  // Media: only well-named, reasonably sized files are kept.
  const sizeOf = new Map(entries.map((entry) => [entry.name, entry.size]));
  const wanted = new Set<string>();
  const nameByEntry = new Map<string, string>();
  let skipped = 0;
  for (const [entry, value] of Object.entries(mediaIndex)) {
    const name = typeof value === "string" ? value : "";
    const extension = path.posix.extname(name).slice(1).toLowerCase();
    if (!sizeOf.has(entry)) continue;
    if (!isSafeMediaName(name) || !MEDIA_EXTENSIONS.has(extension) || (sizeOf.get(entry) ?? 0) > MAX_MEDIA_BYTES) {
      skipped += 1;
      continue;
    }
    wanted.add(entry);
    nameByEntry.set(entry, name);
  }
  const unpacked = unpack(bytes, wanted);
  const media = new Map<string, SourceMedia>();
  for (const [entry, content] of Object.entries(unpacked)) {
    const name = nameByEntry.get(entry);
    if (name === undefined) continue;
    media.set(name, {
      name,
      bytes: content,
      hash: createHash("sha256").update(content).digest("hex"),
      extension: path.posix.extname(name).slice(1).toLowerCase(),
    });
  }
  return { ...set, media, mediaSkipped: skipped };
}

function readCollection(bytes: Uint8Array | undefined): Database {
  if (!bytes || bytes.length === 0) throw bad("That archive's collection is empty.");
  try {
    // From memory, so the archive's database never touches the disk.
    return Database.deserialize(bytes, true);
  } catch {
    throw bad("That archive's collection is not a readable Anki database.");
  }
}

interface NoteRow {
  id: number;
  guid: string;
  mid: number;
  flds: string;
}
interface CardRow {
  id: number;
  nid: number;
  did: number;
  odid: number;
  ord: number;
}
interface RevlogRow {
  id: number;
  cid: number;
  ease: number;
  type: number;
}

function readLegacyCollection(database: Database): Omit<SourceSet, "media" | "mediaSkipped"> {
  let col: { models: string; decks: string } | null;
  try {
    col = database.query("SELECT models, decks FROM col LIMIT 1").get() as { models: string; decks: string } | null;
  } catch {
    throw bad("That archive's collection is not a readable Anki database.");
  }
  const models = parseJsonObject(col?.models ?? "");
  const decks = parseJsonObject(col?.decks ?? "");
  if (Object.keys(models).length === 0) {
    throw bad(
      "That collection uses a schema Ascend cannot read. In Anki choose Export, tick \"Support older Anki versions\", and export again.",
    );
  }
  const modelOf = new Map<number, { kind: NoteKind; name: string }>();
  for (const [id, value] of Object.entries(models)) {
    const model = (typeof value === "object" && value !== null ? value : {}) as ModelJson;
    modelOf.set(Number(id), { kind: classify(model), name: typeof model.name === "string" ? model.name : "Unnamed note type" });
  }
  const deckName = (id: number): string => {
    const deck = decks[String(id)] as { name?: unknown } | undefined;
    return typeof deck?.name === "string" ? deck.name.replaceAll("\u001f", "::") : "Default";
  };

  try {
    const rawCards = database.query("SELECT id, nid, did, odid, ord FROM cards ORDER BY nid, ord").all() as CardRow[];
    const firstCard = new Map<number, CardRow>();
    for (const card of rawCards) if (!firstCard.has(card.nid)) firstCard.set(card.nid, card);
    const rawNotes = database.query("SELECT id, guid, mid, flds FROM notes ORDER BY id").all() as NoteRow[];
    const guidOf = new Map<number, string>();
    const notes: SourceNote[] = [];
    for (const note of rawNotes) {
      guidOf.set(note.id, note.guid);
      const first = firstCard.get(note.id);
      if (!first) continue;
      const model = modelOf.get(note.mid) ?? { kind: "other" as const, name: "Unknown note type" };
      notes.push({
        guid: note.guid,
        order: note.id,
        // A card parked in a filtered deck is still the original deck's.
        deck: deckName(first.odid ? first.odid : first.did),
        kind: model.kind,
        typeName: model.name,
        fields: note.flds.split("\u001f"),
        tags: [],
        html: true,
      });
    }
    const cards = new Map<number, SourceCard>();
    for (const card of rawCards) {
      const guid = guidOf.get(card.nid);
      if (guid !== undefined) cards.set(card.id, { guid, ord: card.ord });
    }
    const reviews = (database.query("SELECT id, cid, ease, type FROM revlog ORDER BY id").all() as RevlogRow[]).map((row) => ({
      at: row.id,
      cardId: row.cid,
      ease: row.ease,
      type: row.type,
    }));
    return { format: "apkg", notes, cards, reviews };
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw bad("That archive's collection is not a readable Anki database.");
  }
}

/** Splits CSV text into rows, honouring quotes (a quoted field may hold the delimiter, a quote as `""` and newlines). */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += character;
    } else if (character === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (character === delimiter) {
      row.push(field);
      field = "";
      started = true;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      if (started || field !== "") {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = "";
      started = false;
    } else field += character;
  }
  if (started || field !== "") {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const SEPARATORS: Record<string, string> = { tab: "\t", comma: ",", semicolon: ";", pipe: "|", space: " " };

/** The Card shape a CSV's `#notetype` names: cloze, or reversed, else a plain front and back. */
function kindOfTypeName(name: string): NoteKind {
  if (/cloze/i.test(name)) return "cloze";
  return /revers/i.test(name) ? "reversed" : "basic";
}

/**
 * Reads a CSV: front, back and an optional tags column, no history. Anki's own
 * text export opens with `#separator:` and `#html:` lines, which are honoured;
 * a plain file's delimiter is guessed from its first line.
 */
export function readCsv(text: string, deck: string): SourceSet {
  if (text.length > MAX_CSV_BYTES) throw bad("That CSV is larger than 20 MB.", 413);
  let body = text.startsWith("﻿") ? text.slice(1) : text;
  let delimiter: string | undefined;
  let html = false;
  let fileKind: NoteKind = "basic";
  let typeColumn: number | undefined;
  // Header lines are `#key:value`; they end at the first line that is not one.
  for (;;) {
    const match = /^#([A-Za-z ]+):([^\r\n]*)(?:\r?\n|$)/.exec(body);
    if (!match) break;
    const key = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim();
    if (key === "separator") delimiter = SEPARATORS[value.toLowerCase()] ?? (value.length === 1 ? value : undefined);
    if (key === "html") html = value.toLowerCase() === "true";
    // The note type, for the whole file or per row from a column (what an
    // Ascend export writes, #81); anything else is a plain front and back.
    if (key === "notetype") fileKind = kindOfTypeName(value);
    if (key === "notetype column") typeColumn = Number.parseInt(value, 10) - 1;
    body = body.slice(match[0].length);
  }
  if (delimiter === undefined) {
    const first = body.split(/\r?\n/, 1)[0] ?? "";
    delimiter = first.includes("\t") ? "\t" : [",", ";", "|"].map((candidate) => [candidate, first.split(candidate).length] as const).sort((left, right) => right[1] - left[1])[0]?.[0] ?? ",";
  }
  let rows = parseDelimited(body, delimiter);
  const head = rows[0]?.map((cell) => cell.trim().toLowerCase());
  if (head && ["front", "question"].includes(head[0] ?? "") && ["back", "answer"].includes(head[1] ?? "")) rows = rows.slice(1);

  const notes: SourceNote[] = rows.map((row, index) => {
    const [front = "", back = "", tags = ""] = row;
    const kind = typeColumn !== undefined && typeColumn >= 0 ? kindOfTypeName(row[typeColumn] ?? "") : fileKind;
    return {
      // A row has no guid, so its identity is its deck and text: the same row
      // in the same deck is the same Card on every import.
      guid: createHash("sha256").update(`csv\0${deck}\0${front}\0${back}`).digest("hex").slice(0, 32),
      order: index,
      deck,
      kind,
      typeName: "CSV row",
      fields: [front, back],
      tags: tags.split(/[\s,]+/).filter(Boolean),
      html,
    };
  });
  return { format: "csv", notes, cards: new Map(), reviews: [], media: new Map(), mediaSkipped: 0 };
}
