import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AnkiImportReport, AnkiImportTally } from "@ascend/shared";
import { BLOCK_ID_PATTERN, findClozeSpans } from "@ascend/shared";
import { htmlToMarkdown } from "./anki-html.js";
import {
  MAX_ARCHIVE_BYTES,
  MAX_CSV_BYTES,
  readApkg,
  readCsv,
  type SourceMedia,
  type SourceNote,
  type SourceSet,
} from "./anki-source.js";
import { queryRealms, reindexNote, scanVault } from "./indexer.js";
import { OperationError, type OperationContext } from "./operations.js";
import {
  formatReviewEntry,
  parseReviewLog,
  reviewLogPath,
  toLoggedMinute,
  type ReviewEntry,
} from "./review-log.js";
import { appendLine } from "./reviews.js";
import { ensureNoteIdentity, readTextIfExists, writeFileAtomic } from "./vault.js";
import { resolveVaultEntry } from "./vault-path.js";
import { withFileLocks } from "./write-lock.js";

/**
 * Anki import (#80): decks and their review history into a Realm.
 *
 * The note stays the truth, so an import writes only what Ascend already
 * reads: Card lines in `<Realm>/Decks/<Deck>.md`, content-addressed media in
 * `<Realm>/attachments/`, and Review Log entries in `Core/Reviews/`. Nothing
 * about Anki is stored beside them.
 *
 * Idempotency without a table. Each Anki note's `^blockid` is derived from its
 * guid (see `deriveBlockId`), so importing the same export again recomputes the
 * same ids and finds those lines already in the Realm. Review entries are
 * compared by their rendered log line, with multiplicity, so a re-import adds
 * none. The id survives the user moving or editing the line, which is the same
 * identity rule Cards already follow (ADR-0034); only a line deleted from the
 * Realm comes back.
 *
 * Atomicity: the whole import is planned in memory under the file locks of
 * every note it may touch, then written in one pass that records how to undo
 * each step, so a failure part-way restores every byte (HANDOFF.md §8).
 */

/** What an import needs: the operation context, plus a hook tests use to inject a failure. */
export interface AnkiImportContext extends OperationContext {
  /** Called before each file is written, with its vault-relative path; throwing aborts and rolls back. */
  beforeWrite?: ((relative: string, index: number) => void | Promise<void>) | undefined;
}

/** What the route hands over after reading the upload. */
export interface AnkiImportInput {
  /** The Realm to import into; must exist and not be Core. */
  realm: unknown;
  /** The uploaded file's name, used to tell `.apkg` from CSV and to name a CSV's deck. */
  filename: string;
  bytes: Uint8Array;
  /** Overrides a CSV's deck name, which is otherwise the file name. */
  deck?: string | undefined;
}

const BASE62 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/**
 * The `^blockid` for an Anki note: six base-62 characters of a SHA-256 over
 * the Realm, the note's guid and an attempt number. Mixed case gives 5.7e10
 * ids, so a collision with the vault's few thousand other blocks is rare, and
 * the attempt number lets the importer step past one deterministically.
 */
export function deriveBlockId(realm: string, guid: string, attempt: number): string {
  const digest = createHash("sha256").update(`anki\0${realm}\0${guid}\0${attempt}`).digest();
  let value = BigInt(`0x${digest.subarray(0, 8).toString("hex")}`) % 62n ** 6n;
  let id = "";
  for (let index = 0; index < 6; index += 1) {
    id = (BASE62[Number(value % 62n)] ?? "0") + id;
    value /= 62n;
  }
  return id;
}

const EXPORT_GUID = /^asc-([A-Za-z0-9]{6})$/;

/**
 * The Anki guid an Ascend export gives a Card line: `asc-` and its block id
 * (#81). Reading it back (`blockIdOfGuid`) is what makes an export imported
 * into a fresh vault write the same `^blockid` on the same line.
 */
export function exportGuid(blockId: string): string {
  return `asc-${blockId}`;
}

/** The block id an Ascend export's guid carries, or `undefined` for any other guid. */
export function blockIdOfGuid(guid: string): string | undefined {
  return EXPORT_GUID.exec(guid)?.[1];
}

/**
 * One deck-name segment as a file or folder name that is safe on every
 * filesystem and inside the vault's path rules: no separator, colon, wiki-link
 * character, control character, leading dot (which would hide it or name
 * `.git`), trailing dot or space (which Windows strips) or reserved Windows
 * device name, and at most 100 characters.
 */
export function sanitizeSegment(name: string): string {
  let segment = name
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\/:*?"<>|#^[\]]/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim();
  segment =Array.from(segment.replace(/^\.+/, "")).slice(0, 100).join("").replace(/[. ]+$/, "").trim();
  if (segment === "") return "Untitled";
  return WINDOWS_RESERVED.test(segment) ? `_${segment}` : segment;
}

/** The deck note's path: `Parent::Child` becomes `<Realm>/Decks/Parent/Child.md`. */
export function deckNotePath(realm: string, deck: string): string {
  const segments = deck.split("::").map(sanitizeSegment);
  return `${realm}/Decks/${segments.join("/")}.md`;
}

const invalid = (message: string, status = 400) => new OperationError("invalid_import", message, status);

function tally(counts: Map<string, number>): AnkiImportTally[] {
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}

function bump(counts: Map<string, number>, name: string, by = 1): void {
  counts.set(name, (counts.get(name) ?? 0) + by);
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");

/** The Markdown link from a note to an attachment, each segment percent-encoded. */
function relativeLink(fromNote: string, target: string): string {
  return path.posix
    .relative(path.posix.dirname(fromNote), target)
    .split("/")
    .map((segment) => (segment === ".." ? segment : encodeURIComponent(segment)))
    .join("/");
}

interface Line {
  text: string;
  blockId: string;
  guid: string;
}

/** A Card line made from one note, and the Anki template indexes it answers for. */
interface Converted {
  text: string;
  sides: Map<number, string>;
}

/** The clozed number set `{{cN::}}` names, in order. */
function clozeNumbers(text: string): number[] {
  return [...new Set(findClozeSpans(text).map((span) => span.number))].sort((a, b) => a - b);
}

function convert(
  note: SourceNote,
  link: (name: string) => string | undefined,
): { converted: Converted } | { skip: string } {
  const field = (index: number, escape: boolean): string => {
    const raw = note.fields[index] ?? "";
    return htmlToMarkdown(note.html ? raw : escapeHtml(raw), link, escape);
  };
  if (note.kind === "cloze") {
    const text = field(0, false);
    const numbers = clozeNumbers(text);
    if (numbers.length === 0) return { skip: "cloze without a deletion" };
    return { converted: { text, sides: new Map(numbers.map((number) => [number - 1, `c${number}`])) } };
  }
  if (note.fields.length < 2) return { skip: "fewer than two fields" };
  const front = field(0, true);
  const back = field(1, true);
  if (front === "" || back === "") return { skip: "empty front or back" };
  if (note.kind === "reversed") {
    return { converted: { text: `${front} ::: ${back}`, sides: new Map([[0, "fwd"], [1, "rev"]]) } };
  }
  return { converted: { text: `${front} :: ${back}`, sides: new Map([[0, "fwd"]]) } };
}

interface Located {
  notePath: string;
  blockId: string;
  sides: Map<number, string>;
}

/**
 * What makes a review the same review: when, how it was graded, and which
 * Card side. The note path is left out on purpose, so a deck note the user
 * has since moved (whose log links were rewritten, or not) is not imported
 * again as a second history.
 */
const identity = (entry: ReviewEntry): string => `${entry.at}|${entry.grade}|${entry.side}|${entry.blockId}`;

const GRADES =["again", "hard", "good", "easy"] as const;

interface FileWrite {
  relative: string;
  absolute: string;
  content: string | Uint8Array;
}

async function readBytesIfExists(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeBytesAtomic(file: string, bytes: Uint8Array | string): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

/**
 * Writes every file, and on any failure puts every file, and every folder this
 * created, back as it was. The undo for a file is its previous bytes, read
 * before it is replaced, so even a note with a byte-order mark or CRLF returns
 * byte for byte.
 */
async function commit(context: AnkiImportContext, writes: FileWrite[]): Promise<void> {
  const undo: Array<() => Promise<void>> = [];
  try {
    for (const [index, write] of writes.entries()) {
      await context.beforeWrite?.(write.relative, index);
      const directory = path.dirname(write.absolute);
      const missing: string[] = [];
      for (let probe = directory; !(await stat(probe).catch(() => undefined)); probe = path.dirname(probe)) {
        missing.push(probe);
      }
      const before = await readBytesIfExists(write.absolute);
      await mkdir(directory, { recursive: true });
      undo.push(async () => {
        for (const created of missing) await rmdir(created).catch(() => undefined);
      });
      undo.push(async () => {
        if (before === undefined) await unlink(write.absolute).catch(() => undefined);
        else await writeBytesAtomic(write.absolute, before);
      });
      if (typeof write.content === "string") await writeFileAtomic(write.absolute, write.content);
      else await writeBytesAtomic(write.absolute, write.content);
    }
  } catch (error) {
    for (const step of undo.reverse()) await step().catch(() => undefined);
    throw error;
  }
}

async function realmExists(context: AnkiImportContext, realm: string): Promise<boolean> {
  if (realm === "Core" || realm.includes("/")) return false;
  return queryRealms(context.database).some((entry) => entry.path === realm);
}

function readSource(input: AnkiImportInput): SourceSet {
  const { bytes, filename } = input;
  if (bytes.length === 0) throw invalid("That file is empty.");
  if (bytes.length > MAX_ARCHIVE_BYTES) throw invalid("That file is larger than 128 MB.", 413);
  const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip) return readApkg(bytes);
  if (/\.apkg$/i.test(filename)) throw invalid("That .apkg is not a zip archive.");
  if (!/\.(?:csv|tsv|txt)$/i.test(filename)) throw invalid("Choose an .apkg or a .csv file.");
  if (bytes.length > MAX_CSV_BYTES) throw invalid("That CSV is larger than 20 MB.", 413);
  const deck = input.deck?.trim() || filename.replace(/\.[^.]*$/, "");
  return readCsv(new TextDecoder("utf-8").decode(bytes), deck);
}

/**
 * Imports an Anki export into a Realm and reports what happened.
 *
 * Throws an `OperationError` (a 400, or 413 for a size cap, 404 for an unknown
 * Realm) before anything is written; once writing starts, a failure undoes
 * itself and rethrows.
 */
export async function importAnki(context: AnkiImportContext, input: AnkiImportInput): Promise<AnkiImportReport> {
  if (typeof input.realm !== "string" || input.realm.trim() === "") throw invalid("A Realm is required.");
  const realm = input.realm.trim();
  if (!(await realmExists(context, realm))) {
    throw new OperationError("unknown_realm", `No Realm called "${realm}" can take cards.`, 404);
  }
  const source = readSource(input);
  // Reading the index fresh means a card the user moved by hand, or added in
  // Obsidian a moment ago, is found rather than imported a second time.
  await scanVault(context.database, context.vault);

  const sorted = [...source.notes].sort((a, b) => a.order - b.order);
  const decksOf = new Map<string, SourceNote[]>();
  for (const note of sorted) {
    const key = deckNotePath(realm, note.deck);
    const list = decksOf.get(key.toLowerCase());
    if (list) list.push(note);
    else decksOf.set(key.toLowerCase(), [note]);
  }
  const deckPaths = new Map<string, string>();
  for (const [key, notes] of decksOf) deckPaths.set(key, deckNotePath(realm, notes[0]?.deck ?? ""));

  // Every file the import may write is resolved through the path guard and
  // locked up front, in one sorted acquisition (HANDOFF.md §8 trap 16).
  const resolve = async (relative: string) => {
    try {
      return await resolveVaultEntry(context.vault, relative, "note");
    } catch {
      throw invalid(`The import would write outside the Realm (${relative}); it was refused.`);
    }
  };
  const deckFiles = new Map<string, { relative: string; absolute: string }>();
  for (const [key, relative] of deckPaths) deckFiles.set(key, await resolve(relative));
  const logPaths = [...new Set(source.reviews.map((review) => reviewLogPath(toLoggedMinute(review.at))))];
  const logFiles = new Map<string, { relative: string; absolute: string }>();
  for (const relative of logPaths) logFiles.set(relative, await resolve(relative));

  const lockPaths = [...deckFiles.values(), ...logFiles.values()].map((file) => file.absolute);
  const report = await withFileLocks(lockPaths, async () => {
    const existingText = new Map<string, string | undefined>();
    for (const [key, file] of deckFiles) existingText.set(key, await readTextIfExists(file.absolute));

    // Block ids already in the Realm: in the deck notes just read, and anywhere
    // in the Realm's index. An id under another Realm is taken, not ours.
    const idsInDeckNotes = new Map<string, string>();
    for (const [key, text] of existingText) {
      for (const line of (text ?? "").split(/\r?\n/)) {
        const id = BLOCK_ID_PATTERN.exec(line)?.[1];
        if (id) idsInDeckNotes.set(id, deckFiles.get(key)?.relative ?? "");
      }
    }
    const lookup = context.database.query("SELECT note_path FROM blocks WHERE block_id = ?");
    const claimed = new Set<string>();
    const claim = (guid: string): { blockId: string; existingPath: string | undefined } => {
      // An Ascend export carries its own block id; it is tried first, and a
      // clash with another Realm's id steps on to the derived ones.
      const carried = blockIdOfGuid(guid);
      for (let attempt = 0; ; attempt += 1) {
        const blockId = carried !== undefined && attempt === 0 ? carried : deriveBlockId(realm, guid, carried === undefined ? attempt : attempt - 1);
        if (claimed.has(blockId)) continue;
        const inDeck = idsInDeckNotes.get(blockId);
        const rows = lookup.all(blockId) as Array<{ note_path: string }>;
        const inRealm = inDeck ?? rows.find((row) => row.note_path.startsWith(`${realm}/`))?.note_path;
        if (inRealm !== undefined) {
          claimed.add(blockId);
          return { blockId, existingPath: inRealm };
        }
        if (rows.length > 0) continue;
        claimed.add(blockId);
        return { blockId, existingPath: undefined };
      }
    };

    const mediaUsed = new Map<string, SourceMedia>();
    const otherTypes = new Map<string, number>();
    const skippedNotes = new Map<string, number>();
    const located = new Map<string, Located>();
    const newLines = new Map<string, Line[]>();
    let notesAdded = 0;
    let cardsAdded = 0;
    let existing = 0;

    for (const [key, notes] of decksOf) {
      const notePath = deckFiles.get(key)?.relative ?? "";
      const link = (name: string): string | undefined => {
        const candidates = [name];
        try {
          candidates.push(decodeURIComponent(name));
        } catch {
          // A stray `%` is part of the name.
        }
        for (const candidate of candidates) {
          const file = source.media.get(candidate);
          if (!file) continue;
          mediaUsed.set(file.hash, file);
          return relativeLink(notePath, `${realm}/attachments/${file.hash}.${file.extension}`);
        }
        return undefined;
      };
      for (const note of notes) {
        const result = convert(note, link);
        if ("skip" in result) {
          bump(skippedNotes, `${note.typeName}: ${result.skip}`);
          continue;
        }
        const { blockId, existingPath } = claim(note.guid);
        located.set(note.guid, { notePath: existingPath ?? notePath, blockId, sides: result.converted.sides });
        if (existingPath !== undefined) {
          existing += 1;
          continue;
        }
        if (note.kind === "other") bump(otherTypes, note.typeName);
        notesAdded += 1;
        cardsAdded += result.converted.sides.size;
        const lines = newLines.get(key) ?? [];
        lines.push({ text: `${result.converted.text} ^${blockId}`, blockId, guid: note.guid });
        newLines.set(key, lines);
      }
    }

    // Deck notes: a new one gets identity and a heading; an existing one only
    // has lines appended, in its own line ending, so nothing the user wrote moves.
    const writes: FileWrite[] = [];
    const decks: AnkiImportReport["decks"] = [];
    for (const [key, lines] of newLines) {
      const file = deckFiles.get(key);
      if (!file) continue;
      const previous = existingText.get(key);
      let content: string;
      if (previous === undefined) {
        const tags = [...new Set((decksOf.get(key) ?? []).flatMap((note) => note.tags))]
          .map((tag) => tag.replace(/[^\p{L}\p{N}_/-]+/gu, "-").replace(/^-+|-+$/g, ""))
          .filter(Boolean);
        const title = (decksOf.get(key)?.[0]?.deck.split("::").pop() ?? "Deck").replace(/\s+/g, " ").trim() || "Deck";
        const frontmatter = tags.length > 0 ? `---\ntags:\n${tags.map((tag) => `  - ${tag}`).join("\n")}\n---\n\n` : "";
        content = ensureNoteIdentity(`${frontmatter}# ${title}\n\n${lines.map((line) => line.text).join("\n")}\n`);
      } else {
        content = lines.reduce((text, line) => appendLine(text, "", line.text), previous);
      }
      writes.push({ relative: file.relative, absolute: file.absolute, content });
      decks.push({ path: file.relative, notes: lines.length });
    }

    // Review history: each revlog row becomes the Review Log line a live
    // review would have written, then only the lines not already in the log
    // are appended (compared with multiplicity, so a re-import adds none).
    const skippedReviews = new Map<string, number>();
    const byDay = new Map<string, ReviewEntry[]>();
    for (const review of source.reviews) {
      if (review.type >= 4 || review.ease < 1 || review.ease > 4) {
        bump(skippedReviews, "manual or rescheduled");
        continue;
      }
      const card = source.cards.get(review.cardId);
      const where = card ? located.get(card.guid) : undefined;
      const side = card ? where?.sides.get(card.ord) : undefined;
      if (!card || !where) {
        bump(skippedReviews, card ? "note not imported" : "no matching card");
        continue;
      }
      if (side === undefined) {
        bump(skippedReviews, "card has no matching line");
        continue;
      }
      const at = toLoggedMinute(review.at);
      const entry: ReviewEntry = {
        at,
        grade: GRADES[review.ease - 1] ?? "good",
        side: side as ReviewEntry["side"],
        notePath: where.notePath,
        blockId: where.blockId,
      };
      const day = reviewLogPath(at);
      const list = byDay.get(day) ?? [];
      list.push(entry);
      byDay.set(day, list);
    }
    let reviewsAdded = 0;
    let reviewsExisting = 0;
    for (const [day, entries] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) {
      const file = logFiles.get(day);
      if (!file) continue;
      const previous = await readTextIfExists(file.absolute);
      const have = new Map<string, number>();
      for (const entry of parseReviewLog(day, previous ?? "")) {
        const key = identity(entry);
        have.set(key, (have.get(key) ?? 0) + 1);
      }
      let content = previous;
      const heading = `# ${path.posix.basename(day, ".md")}`;
      let wrote = false;
      for (const entry of entries) {
        const key = identity(entry);
        const present = have.get(key) ?? 0;
        if (present > 0) {
          have.set(key, present - 1);
          reviewsExisting += 1;
          continue;
        }
        content = appendLine(content, heading, formatReviewEntry(entry));
        reviewsAdded += 1;
        wrote = true;
      }
      if (wrote && content !== undefined) writes.push({ relative: file.relative, absolute: file.absolute, content });
    }

    // Media goes first in the write order and is skipped when the same hash is
    // already stored: content addressing makes the write idempotent.
    const mediaWrites: FileWrite[] = [];
    let mediaReused = 0;
    for (const file of mediaUsed.values()) {
      const target = await resolveVaultEntry(context.vault, `${realm}/attachments/${file.hash}.${file.extension}`, "entry").catch(() => {
        throw invalid("The import would write outside the Realm; it was refused.");
      });
      if (await stat(target.absolute).catch(() => undefined)) mediaReused += 1;
      else mediaWrites.push({ relative: target.relative, absolute: target.absolute, content: file.bytes });
    }

    const all = [...mediaWrites, ...writes];
    await commit(context, all);

    const written = all.map((write) => write.relative);
    const result: AnkiImportReport = {
      format: source.format,
      realm,
      decks: decks.sort((a, b) => a.path.localeCompare(b.path)),
      notes: notesAdded,
      cards: cardsAdded,
      existing,
      otherNoteTypes: tally(otherTypes),
      skippedNotes: tally(skippedNotes),
      media: mediaWrites.length,
      mediaReused,
      mediaSkipped: source.mediaSkipped,
      reviews: reviewsAdded,
      reviewsExisting,
      reviewsSkipped: tally(skippedReviews),
    };
    return { result, written: written.filter((relative) => relative.endsWith(".md")), all: written };
  });

  // The vault is committed by now. A reindex failure must not read as a failed
  // import; the next rescan picks the notes up.
  for (const relative of report.written) await reindexNote(context.database, context.vault, relative).catch(() => undefined);
  if (report.all.length > 0) context.onChange?.(report.all);
  return report.result;
}

