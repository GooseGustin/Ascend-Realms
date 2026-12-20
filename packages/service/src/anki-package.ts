import { createHash } from "node:crypto";
import { Database } from "bun:sqlite";
import { strToU8, zipSync } from "fflate";
import { stripAnkiHtml } from "./anki-export-html.js";

/**
 * The legacy Anki package (#81): a zip holding `collection.anki2`, a SQLite
 * database in schema version 11, a `media` JSON file that maps each numbered
 * entry to its file name, and the media files themselves.
 *
 * Anki 23.10 and later still read this format (what its "Support older Anki
 * versions" export writes), so the package is built the way Anki's own
 * `genanki`-style exporters build it: every table, index and JSON key a
 * legacy reader expects is written, even where this exporter has nothing to
 * put in it. Nothing here reads the vault; it turns plain data into bytes.
 */

/** The three note types an export uses, named as Anki names its stock ones. */
export type ExportKind = "basic" | "reversed" | "cloze";

/** One Anki note to write: its fields are already Anki HTML. */
export interface PackageNote {
  /** Stable across exports; Anki matches an imported note to an existing one by it. */
  guid: string;
  kind: ExportKind;
  /** `Front`, `Back`; or a cloze's `Text`, `Back Extra`. */
  fields: [string, string];
  /** The deck, `Parent::Child`. */
  deck: string;
  tags: string[];
  /** The 0-based template indexes this note makes Cards for: `[0]`, `[0, 1]`, or a cloze's `N - 1`. */
  ords: number[];
}

/** One media file: its name in the package and its bytes. */
export interface PackageMedia {
  name: string;
  bytes: Uint8Array;
}

/** The note type names, as they appear in Anki and in a CSV's `#notetype` header. */
export const NOTE_TYPE_NAMES: Record<ExportKind, string> = {
  basic: "Basic",
  reversed: "Basic (and reversed card)",
  cloze: "Cloze",
};

/** Fixed ids, so every export names the same note types and Anki merges rather than duplicates them. */
const MODEL_IDS: Record<ExportKind, number> = { basic: 1_700_000_000_001, reversed: 1_700_000_000_002, cloze: 1_700_000_000_003 };

const CARD_CSS = `.card {
  font-family: arial;
  font-size: 20px;
  text-align: center;
  color: black;
  background-color: white;
}
`;
const CLOZE_CSS = `${CARD_CSS}
.cloze {
  font-weight: bold;
  color: blue;
}
.nightMode .cloze {
  color: lightblue;
}
`;

const FIELD_SEPARATOR = "\u001f";
const ANSWER = "{{FrontSide}}\n\n<hr id=answer>\n\n";

function field(name: string, ord: number) {
  return { name, ord, sticky: false, rtl: false, font: "Arial", size: 20, media: [] as string[] };
}

function template(name: string, ord: number, question: string, answer: string) {
  return { name, ord, qfmt: question, afmt: answer, bqfmt: "", bafmt: "", did: null, bfont: "", bsize: 0 };
}

/** The note type definitions Anki keeps in `col.models`, as legacy JSON. */
export function buildModels(modified: number, deckId: number): Record<string, unknown> {
  const common = {
    mod: modified,
    usn: -1,
    sortf: 0,
    did: deckId,
    latexPre:
      "\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n",
    latexPost: "\\end{document}",
    latexsvg: false,
    tags: [] as string[],
    vers: [] as number[],
  };
  const basic = {
    ...common,
    id: MODEL_IDS.basic,
    name: NOTE_TYPE_NAMES.basic,
    type: 0,
    css: CARD_CSS,
    flds: [field("Front", 0), field("Back", 1)],
    tmpls: [template("Card 1", 0, "{{Front}}", `${ANSWER}{{Back}}`)],
    req: [[0, "any", [0]]],
  };
  const reversed = {
    ...common,
    id: MODEL_IDS.reversed,
    name: NOTE_TYPE_NAMES.reversed,
    type: 0,
    css: CARD_CSS,
    flds: [field("Front", 0), field("Back", 1)],
    tmpls: [
      template("Card 1", 0, "{{Front}}", `${ANSWER}{{Back}}`),
      template("Card 2", 1, "{{Back}}", `${ANSWER}{{Front}}`),
    ],
    req: [[0, "all", [0]], [1, "all", [1]]],
  };
  const cloze = {
    ...common,
    id: MODEL_IDS.cloze,
    name: NOTE_TYPE_NAMES.cloze,
    type: 1,
    css: CLOZE_CSS,
    flds: [field("Text", 0), field("Back Extra", 1)],
    tmpls: [template("Cloze", 0, "{{cloze:Text}}", "{{cloze:Text}}<br>\n{{Back Extra}}")],
    req: [[0, "all", [1]]],
  };
  return { [String(basic.id)]: basic, [String(reversed.id)]: reversed, [String(cloze.id)]: cloze };
}

function deckEntry(id: number, name: string, modified: number) {
  return {
    id,
    mod: modified,
    name,
    usn: -1,
    lrnToday: [0, 0],
    revToday: [0, 0],
    newToday: [0, 0],
    timeToday: [0, 0],
    collapsed: false,
    browserCollapsed: false,
    desc: "",
    dyn: 0,
    conf: 1,
    extendNew: 0,
    extendRev: 0,
  };
}

function defaultConfiguration() {
  return {
    "1": {
      id: 1,
      mod: 0,
      name: "Default",
      usn: 0,
      maxTaken: 60,
      autoplay: true,
      timer: 0,
      replayq: true,
      new: { bury: true, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20 },
      rev: { bury: true, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
      lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
    },
  };
}

const SCHEMA = `
CREATE TABLE col (
  id integer primary key,
  crt integer not null,
  mod integer not null,
  scm integer not null,
  ver integer not null,
  dty integer not null,
  usn integer not null,
  ls integer not null,
  conf text not null,
  models text not null,
  decks text not null,
  dconf text not null,
  tags text not null
);
CREATE TABLE notes (
  id integer primary key,
  guid text not null,
  mid integer not null,
  mod integer not null,
  usn integer not null,
  tags text not null,
  flds text not null,
  sfld integer not null,
  csum integer not null,
  flags integer not null,
  data text not null
);
CREATE TABLE cards (
  id integer primary key,
  nid integer not null,
  did integer not null,
  ord integer not null,
  mod integer not null,
  usn integer not null,
  type integer not null,
  queue integer not null,
  due integer not null,
  ivl integer not null,
  factor integer not null,
  reps integer not null,
  lapses integer not null,
  left integer not null,
  odue integer not null,
  odid integer not null,
  flags integer not null,
  data text not null
);
CREATE TABLE revlog (
  id integer primary key,
  cid integer not null,
  usn integer not null,
  ease integer not null,
  ivl integer not null,
  lastIvl integer not null,
  factor integer not null,
  time integer not null,
  type integer not null
);
CREATE TABLE graves (
  usn integer not null,
  oid integer not null,
  type integer not null
);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

/** Anki's note checksum: the first 32 bits of the SHA-1 of the first field with its markup stripped. */
export function noteChecksum(firstField: string): number {
  return Number.parseInt(createHash("sha1").update(stripAnkiHtml(firstField)).digest("hex").slice(0, 8), 16);
}

/** A deck id that is the same on every export of the same deck name, and never 1 (the Default deck). */
export function deckId(name: string): number {
  const value = Number.parseInt(createHash("sha256").update(`deck\0${name}`).digest("hex").slice(0, 11), 16);
  return 1_000_000_000_000 + (value % 1_000_000_000_000);
}

/** Every deck name and each of its parents: `A::B::C` is `A`, `A::B` and `A::B::C`. */
function withParents(names: Iterable<string>): string[] {
  const all = new Set<string>();
  for (const name of names) {
    const parts = name.split("::");
    for (let length = 1; length <= parts.length; length += 1) all.add(parts.slice(0, length).join("::"));
  }
  return [...all].sort();
}

/**
 * The `collection.anki2` bytes for a set of notes.
 *
 * Note and card ids count up from `now` (milliseconds), in the order given,
 * so a deck keeps its order when imported. Every card is new and nothing is
 * scheduled: review history is not exported.
 */
export function buildCollection(notes: readonly PackageNote[], now: number): Uint8Array {
  const database = new Database(":memory:");
  try {
    database.exec(SCHEMA);
    const seconds = Math.floor(now / 1000);
    const decks: Record<string, unknown> = {
      "1": deckEntry(1, "Default", seconds),
    };
    const ids = new Map<string, number>();
    for (const name of withParents(notes.map((note) => note.deck))) {
      const id = deckId(name);
      ids.set(name, id);
      decks[String(id)] = deckEntry(id, name, seconds);
    }
    const startOfDay = new Date(now);
    startOfDay.setHours(4, 0, 0, 0);
    const conf = {
      activeDecks: [1],
      curDeck: 1,
      newSpread: 0,
      collapseTime: 1200,
      timeLim: 0,
      estTimes: true,
      dueCounts: true,
      curModel: String(MODEL_IDS.basic),
      nextPos: notes.length + 1,
      sortType: "noteFld",
      sortBackwards: false,
      addToCur: true,
    };
    database
      .query("INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)")
      .run(
        Math.floor(startOfDay.getTime() / 1000),
        now,
        now,
        JSON.stringify(conf),
        JSON.stringify(buildModels(seconds, 1)),
        JSON.stringify(decks),
        JSON.stringify(defaultConfiguration()),
        "{}",
      );

    const insertNote = database.query("INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')");
    const insertCard = database.query("INSERT INTO cards VALUES (?, ?, ?, ?, ?, -1, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, '')");
    let cardId = now + notes.length;
    notes.forEach((note, index) => {
      const noteId = now + index;
      insertNote.run(
        noteId,
        note.guid,
        MODEL_IDS[note.kind],
        seconds,
        note.tags.length > 0 ? ` ${note.tags.join(" ")} ` : "",
        note.fields.join(FIELD_SEPARATOR),
        stripAnkiHtml(note.fields[0]),
        noteChecksum(note.fields[0]),
      );
      const did = ids.get(note.deck) ?? 1;
      for (const ord of note.ords) {
        cardId += 1;
        insertCard.run(cardId, noteId, did, ord, seconds, index + 1);
      }
    });
    return database.serialize();
  } finally {
    database.close();
  }
}

/** The finished `.apkg`: the collection, the `media` map and each media file under its number. */
export function buildApkg(notes: readonly PackageNote[], media: readonly PackageMedia[], now: number): Uint8Array {
  const files: Record<string, Uint8Array> = { "collection.anki2": buildCollection(notes, now) };
  const map: Record<string, string> = {};
  media.forEach((file, index) => {
    map[String(index)] = file.name;
    files[String(index)] = file.bytes;
  });
  files["media"] = strToU8(JSON.stringify(map));
  return zipSync(files);
}
