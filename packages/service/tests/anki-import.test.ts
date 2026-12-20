/**
 * Anki import (#80): the HTML converter, the `.apkg` and CSV readers, and the
 * import itself against a vault. The `.apkg` fixtures are built here with
 * `bun:sqlite` and `fflate`, so no binary fixture sits in the repository.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { zipSync, strToU8 } from "fflate";
import { createEmptyCard, fsrs, generatorParameters, Rating, type Grade } from "ts-fsrs";
import type { AnkiImportReport } from "@ascend/shared";
import { handleRequest, type RequestContext } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { deckNotePath, deriveBlockId, importAnki, sanitizeSegment, type AnkiImportContext } from "../src/anki-import.js";
import { htmlToMarkdown } from "../src/anki-html.js";
import { MAX_MEDIA_BYTES, parseDelimited } from "../src/anki-source.js";
import { rebuildIndex, scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { queryScheduledCards } from "../src/reviews.js";
import { reviewLogPath, toLoggedMinute } from "../src/review-log.js";
import { bootstrapVault, createRealm } from "../src/vault.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const APP_AUTH = createAuthState("app-test-token");
const PORT = 45990;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;

let root: string;
let vault: string;
let database: Database;
let changes: string[][];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-anki-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  await createRealm(vault, "Studying");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  changes = [];
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

const context = (extra: Partial<AnkiImportContext> = {}): AnkiImportContext => ({
  vault,
  database,
  onChange: (paths) => changes.push(paths),
  ...extra,
});

const read = (relative: string): Promise<string> => readFile(path.join(vault, relative), "utf8");

/** Every file under the vault (the cache folder aside) with its bytes, for a byte-identical comparison. */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.name.startsWith(".ascend")) continue;
      if (entry.isDirectory()) {
        out.set(`${path.relative(vault, full)}/`, "");
        await walk(full);
      } else out.set(path.relative(vault, full), (await readFile(full)).toString("base64"));
    }
  };
  await walk(vault);
  return out;
}

// --- Fixture --------------------------------------------------------------

interface FixtureNote {
  id: number;
  guid: string;
  mid: number;
  fields: string[];
  deck: number;
  /** Card ords; defaults to `[0]`. */
  ords?: number[];
}
interface FixtureReview {
  id: number;
  cid: number;
  ease: number;
  type: number;
}
interface Fixture {
  decks?: Record<string, string>;
  notes: FixtureNote[];
  revlog?: FixtureReview[];
  media?: Record<string, Uint8Array>;
  /** Collection file name inside the zip. */
  collection?: string;
  extraEntries?: Record<string, Uint8Array>;
}

const MODELS = {
  "1": { name: "Basic", type: 0, flds: [{ name: "Front" }, { name: "Back" }], tmpls: [{ qfmt: "{{Front}}" }] },
  "2": {
    name: "Basic (and reversed card)",
    type: 0,
    flds: [{ name: "Front" }, { name: "Back" }],
    tmpls: [{ qfmt: "{{Front}}" }, { qfmt: "{{Back}}" }],
  },
  "3": { name: "Cloze", type: 1, flds: [{ name: "Text" }, { name: "Back Extra" }], tmpls: [{ qfmt: "{{cloze:Text}}" }] },
  "4": {
    name: "Basic (optional reversed card)",
    type: 0,
    flds: [{ name: "Front" }, { name: "Back" }, { name: "Add Reverse" }],
    tmpls: [{ qfmt: "{{Front}}" }, { qfmt: "{{#Add Reverse}}{{Back}}{{/Add Reverse}}" }],
  },
};

function makeApkg(fixture: Fixture): Uint8Array {
  const db = new Database(":memory:");
  db.run("CREATE TABLE col (models TEXT, decks TEXT)");
  db.run("CREATE TABLE notes (id INTEGER, guid TEXT, mid INTEGER, flds TEXT)");
  db.run("CREATE TABLE cards (id INTEGER, nid INTEGER, did INTEGER, odid INTEGER, ord INTEGER)");
  db.run("CREATE TABLE revlog (id INTEGER, cid INTEGER, ease INTEGER, type INTEGER)");
  const decks = Object.fromEntries(Object.entries(fixture.decks ?? { "1": "Default" }).map(([id, name]) => [id, { name }]));
  db.run("INSERT INTO col VALUES (?, ?)", [JSON.stringify(MODELS), JSON.stringify(decks)]);
  for (const note of fixture.notes) {
    db.run("INSERT INTO notes VALUES (?, ?, ?, ?)", [note.id, note.guid, note.mid, note.fields.join("\u001f")]);
    for (const ord of note.ords ?? [0]) db.run("INSERT INTO cards VALUES (?, ?, ?, 0, ?)", [note.id * 10 + ord, note.id, note.deck, ord]);
  }
  for (const review of fixture.revlog ?? []) {
    db.run("INSERT INTO revlog VALUES (?, ?, ?, ?)", [review.id, review.cid, review.ease, review.type]);
  }
  const collection = db.serialize();
  db.close();
  const files: Record<string, Uint8Array> = { [fixture.collection ?? "collection.anki21"]: new Uint8Array(collection) };
  const mediaIndex: Record<string, string> = {};
  let index = 0;
  for (const [name, bytes] of Object.entries(fixture.media ?? {})) {
    files[String(index)] = bytes;
    mediaIndex[String(index)] = name;
    index += 1;
  }
  files["media"] = strToU8(JSON.stringify(mediaIndex));
  return zipSync({ ...files, ...fixture.extraEntries });
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A revlog id: epoch milliseconds of a local date and time. */
const at = (year: number, month: number, day: number, hour = 10, minute = 0) =>
  new Date(year, month - 1, day, hour, minute, 7).getTime();

const STUDY_FIXTURE: Fixture = {
  decks: { "1": "Default", "2": "Medicine::Anatomy", "3": "Medicine" },
  notes: [
    { id: 1001, guid: "g-basic", mid: 1, fields: ["Capital of <b>France</b>?", "Paris"], deck: 2 },
    { id: 1002, guid: "g-rev", mid: 2, fields: ["heart", "pump"], deck: 2, ords: [0, 1] },
    { id: 1003, guid: "g-cloze", mid: 3, fields: ["The {{c1::axillary}} nerve and {{c2::radial}} nerve", ""], deck: 3, ords: [0, 1] },
    { id: 1004, guid: "g-other", mid: 4, fields: ["term", "meaning", ""], deck: 3 },
  ],
  revlog: [
    { id: at(2026, 1, 5), cid: 10010, ease: 3, type: 0 },
    { id: at(2026, 1, 6), cid: 10010, ease: 3, type: 1 },
    { id: at(2026, 1, 16), cid: 10010, ease: 1, type: 1 },
    { id: at(2026, 1, 5, 11), cid: 10020, ease: 4, type: 0 },
    { id: at(2026, 1, 5, 12), cid: 10021, ease: 2, type: 0 },
    { id: at(2026, 1, 5, 13), cid: 10030, ease: 3, type: 0 },
    { id: at(2026, 1, 5, 14), cid: 10031, ease: 3, type: 0 },
    { id: at(2026, 1, 7), cid: 10010, ease: 0, type: 4 },
    { id: at(2026, 1, 8), cid: 99999, ease: 3, type: 1 },
  ],
};

// --- HTML ----------------------------------------------------------------

describe("htmlToMarkdown", () => {
  const none = () => undefined;
  const convert = (html: string) => htmlToMarkdown(html, none);

  test("converts bold, italic and links and strips the rest", () => {
    expect(convert("<b>bold</b> and <i>it</i> and <strong>s</strong> <em>e</em>")).toBe("**bold** and *it* and **s** *e*");
    expect(convert('<a href="https://example.com/a b">site</a>')).toBe("[site](https://example.com/a%20b)");
    expect(convert('<span style="color:red">plain</span> <u>under</u> <font size=3>f</font>')).toBe("plain under f");
  });

  test("a javascript link keeps its text and loses the link", () => {
    expect(convert('<a href="javascript:alert(1)">click</a>')).toBe("click");
  });

  test("keeps <br> and turns block edges into one break", () => {
    expect(convert("a<br>b<br><br>c")).toBe("a<br>b<br><br>c");
    expect(convert("<div>one</div><div>two</div>")).toBe("one<br>two");
    expect(convert("<br>lead and trail<br>")).toBe("lead and trail");
  });

  test("decodes entities after tags, so escaped markup stays text", () => {
    expect(convert("a&nbsp;&amp;&nbsp;b &lt;i&gt; &#233;")).toBe("a & b <i> é");
  });

  test("moves emphasis padding outside the markers and drops empty emphasis", () => {
    expect(convert("<b> padded </b>x")).toBe(" **padded** x".trim());
    expect(convert("<b></b>text<i> </i>")).toBe("text");
  });

  test("math becomes dollars, with its entities decoded", () => {
    expect(convert("so \\(x &lt; 2\\) and \\[\\frac{a}{b}\\]")).toBe("so $x < 2$ and $$\\frac{a}{b}$$");
  });

  test("an image or sound resolves through the media linker, and an unknown one disappears", () => {
    const link = (name: string) => (name === "pic.png" ? "../../attachments/h.png" : undefined);
    expect(htmlToMarkdown('<img src="pic.png"> <img src="other.png"> [sound:pic.png]', link)).toBe(
      "![](../../attachments/h.png) [pic.png](../../attachments/h.png)",
    );
  });

  test("escapes a spaced separator and a leading heading marker so the line stays one Card", () => {
    expect(convert("a :: b")).toBe("a \\:: b");
    expect(convert("# not a heading")).toBe("\\# not a heading");
    expect(htmlToMarkdown("{{c1::a :: b}}", none, false)).toBe("{{c1::a :: b}}");
  });

  test("scripts, styles and comments are dropped with their content", () => {
    expect(convert("a<script>alert(1)</script><style>b{}</style><!-- c -->d")).toBe("ad");
  });
});

describe("deck names and block ids", () => {
  test("a name is one safe segment: no traversal, device name, dot, separator or wiki character", () => {
    expect(sanitizeSegment("../../etc/passwd")).not.toContain("/");
    expect(sanitizeSegment("..")).toBe("Untitled");
    expect(sanitizeSegment(".git")).toBe("git");
    expect(sanitizeSegment("CON")).toBe("_CON");
    expect(sanitizeSegment("nul.txt")).toBe("_nul.txt");
    expect(sanitizeSegment("trailing. ")).toBe("trailing");
    expect(sanitizeSegment("a:b*c?d[e]#f^g|h")).toBe("a-b-c-d-e--f-g-h");
    expect(sanitizeSegment("x".repeat(300)).length).toBe(100);
  });

  test("Parent::Child makes folders", () => {
    expect(deckNotePath("Studying", "Medicine::Anatomy::Arm")).toBe("Studying/Decks/Medicine/Anatomy/Arm.md");
    expect(deckNotePath("Studying", "../x::..")).toBe("Studying/Decks/-x/Untitled.md");
  });

  test("a block id is six alphanumerics, stable for a guid and different per Realm and attempt", () => {
    const id = deriveBlockId("Studying", "guid", 0);
    expect(id).toMatch(/^[A-Za-z0-9]{6}$/);
    expect(deriveBlockId("Studying", "guid", 0)).toBe(id);
    expect(deriveBlockId("Coding", "guid", 0)).not.toBe(id);
    expect(deriveBlockId("Studying", "guid", 1)).not.toBe(id);
  });
});

describe("parseDelimited", () => {
  test("honours quotes, escaped quotes and embedded newlines", () => {
    expect(parseDelimited('a,"b,1","say ""hi""\nthere"\nc,d\n', ",")).toEqual([
      ["a", "b,1", 'say "hi"\nthere'],
      ["c", "d"],
    ]);
  });
});

// --- Import ----------------------------------------------------------------

describe("importing an .apkg", () => {
  test("writes one note per deck, nested decks as folders, one line per Anki note", async () => {
    const report = await importAnki(context(), {
      realm: "Studying",
      filename: "Medicine.apkg",
      bytes: makeApkg(STUDY_FIXTURE),
    });
    const anatomy = await read("Studying/Decks/Medicine/Anatomy.md");
    const medicine = await read("Studying/Decks/Medicine.md");

    const id = (guid: string) => deriveBlockId("Studying", guid, 0);
    expect(anatomy).toContain(`Capital of **France**? :: Paris ^${id("g-basic")}`);
    expect(anatomy).toContain(`heart ::: pump ^${id("g-rev")}`);
    expect(medicine).toContain(`The {{c1::axillary}} nerve and {{c2::radial}} nerve ^${id("g-cloze")}`);
    expect(medicine).toContain(`term :: meaning ^${id("g-other")}`);
    expect(anatomy).toMatch(/^---\nid: [0-9a-f-]+\ncreated: .+\n---\n\n# Anatomy\n/);

    expect(report.format).toBe("apkg");
    expect(report.decks.map((deck) => deck.path)).toEqual([
      "Studying/Decks/Medicine.md",
      "Studying/Decks/Medicine/Anatomy.md",
    ]);
    expect(report.notes).toBe(4);
    // basic 1 + reversed 2 + cloze 2 + other 1
    expect(report.cards).toBe(6);
    expect(report.otherNoteTypes).toEqual([{ name: "Basic (optional reversed card)", count: 1 }]);
    expect(report.skippedNotes).toEqual([]);
    expect(changes.flat()).toContain("Studying/Decks/Medicine.md");
  });

  test("the lines are Cards the indexer finds, with their sides", async () => {
    await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(STUDY_FIXTURE) });
    const cards = queryScheduledCards(database, { realm: "Studying" }, Date.now());
    expect(cards.map((card) => `${card.side}`).sort()).toEqual(["c1", "c2", "fwd", "fwd", "fwd", "rev"]);
    expect(cards.every((card) => card.blockId !== undefined)).toBe(true);
  });

  test("importing the same file twice adds no lines and no Review Log entries", async () => {
    const bytes = makeApkg(STUDY_FIXTURE);
    const first = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes });
    const before = await snapshot();
    const second = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes });

    expect(await snapshot()).toEqual(before);
    expect(second.notes).toBe(0);
    expect(second.existing).toBe(first.notes);
    expect(second.reviews).toBe(0);
    expect(second.reviewsExisting).toBe(first.reviews);
    expect(second.decks).toEqual([]);
  });

  test("a re-import with the cache wiped still finds its lines, and a moved line is not duplicated", async () => {
    const bytes = makeApkg(STUDY_FIXTURE);
    await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes });
    // The user moves a deck note; its lines keep their ids.
    const target = path.join(vault, "Studying/Decks/Medicine/Anatomy.md");
    await mkdir(path.join(vault, "Studying/Anatomy"), { recursive: true });
    await writeFile(path.join(vault, "Studying/Anatomy/Moved.md"), await readFile(target));
    await rm(target);
    await rebuildIndex(database, vault);
    const second = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes });
    expect(second.notes).toBe(0);
    expect(second.reviews).toBe(0);
    await expect(readFile(target)).rejects.toThrow();
  });

  test("a re-import appends only new notes to an existing deck note, leaving what the user wrote", async () => {
    const small: Fixture = { ...STUDY_FIXTURE, notes: STUDY_FIXTURE.notes.slice(0, 1), revlog: [] };
    await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(small) });
    const file = path.join(vault, "Studying/Decks/Medicine/Anatomy.md");
    await writeFile(file, `${await readFile(file, "utf8")}\r\nMy own remark\r\n`);
    const second = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(STUDY_FIXTURE) });
    const text = await read("Studying/Decks/Medicine/Anatomy.md");
    expect(text).toContain("My own remark");
    expect(text.match(/Capital of/g)?.length).toBe(1);
    expect(text).toContain("heart ::: pump");
    expect(second.notes).toBe(3);
    expect(second.existing).toBe(1);
  });

  test("reviews land on their original dates, ease 1-4 mapped, manual entries skipped and reported", async () => {
    const report = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(STUDY_FIXTURE) });
    const day = await read(reviewLogPath(toLoggedMinute(at(2026, 1, 5))));
    const id = (guid: string) => deriveBlockId("Studying", guid, 0);
    expect(day).toContain(`- 10:00 good fwd [[Studying/Decks/Medicine/Anatomy#^${id("g-basic")}]]`);
    expect(day).toContain(`- 11:00 easy fwd [[Studying/Decks/Medicine/Anatomy#^${id("g-rev")}]]`);
    expect(day).toContain(`- 12:00 hard rev [[Studying/Decks/Medicine/Anatomy#^${id("g-rev")}]]`);
    expect(day).toContain(`- 13:00 good c1 [[Studying/Decks/Medicine#^${id("g-cloze")}]]`);
    expect(day).toContain(`- 14:00 good c2 [[Studying/Decks/Medicine#^${id("g-cloze")}]]`);
    expect(await read(reviewLogPath(toLoggedMinute(at(2026, 1, 16))))).toContain("- 10:00 again fwd");

    expect(report.reviews).toBe(7);
    expect(report.reviewsSkipped).toEqual([
      { name: "manual or rescheduled", count: 1 },
      { name: "no matching card", count: 1 },
    ]);
  });

  test("the entries replay to the due dates the revlog implies, within a day", async () => {
    await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(STUDY_FIXTURE) });
    // The reference: the same three real reviews of the first card through FSRS directly.
    const scheduler = fsrs(generatorParameters({ request_retention: 0.9, enable_fuzz: false }));
    let card = createEmptyCard(new Date(toLoggedMinute(at(2026, 1, 5))));
    const history: Array<[number, Grade]> = [
      [at(2026, 1, 5), Rating.Good],
      [at(2026, 1, 6), Rating.Good],
      [at(2026, 1, 16), Rating.Again],
    ];
    for (const [when, rating] of history) card = scheduler.next(card, new Date(toLoggedMinute(when)), rating).card;

    // A fresh cache replays the log from nothing, as a new machine would.
    database.run("DELETE FROM card_schedule");
    database.run("DELETE FROM card_replay");
    const scheduled = queryScheduledCards(database, { realm: "Studying" }, at(2026, 2, 1));
    const first = scheduled.find((entry) => entry.front.startsWith("Capital of"));
    expect(first?.state).toBe("learning");
    expect(Math.abs(Date.parse(first?.due ?? "") - card.due.getTime())).toBeLessThan(24 * 60 * 60 * 1000);
    const easy = scheduled.find((entry) => entry.front === "heart" && entry.side === "fwd");
    expect(easy?.state).toBe("review");
  });

  test("media is stored under its content hash, embedded relative to the note, and shared by name-different copies", async () => {
    const fixture: Fixture = {
      decks: { "1": "Default", "2": "Medicine::Anatomy" },
      notes: [
        { id: 2001, guid: "m1", mid: 1, fields: ['Who? <img src="a.png">', "Him"], deck: 2 },
        { id: 2002, guid: "m2", mid: 1, fields: ['Again <img src="b%20copy.png">', "Same [sound:a.png]"], deck: 2 },
      ],
      media: { "a.png": PNG, "b copy.png": PNG, "unused.png": new Uint8Array([9, 9]) },
    };
    const report = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(fixture) });
    const hash = sha(PNG);
    expect(new Uint8Array(await readFile(path.join(vault, `Studying/attachments/${hash}.png`)))).toEqual(PNG);
    expect((await readdir(path.join(vault, "Studying/attachments"))).sort()).toEqual([`${hash}.png`]);
    expect(await read("Studying/Decks/Medicine/Anatomy.md")).toContain(`![](../../attachments/${hash}.png)`);
    expect(report.media).toBe(1);

    const again = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(fixture) });
    expect(again.media).toBe(0);
  });

  test("an unsafe media name, a wrong type and an oversize file are skipped and counted, never written outside the Realm", async () => {
    const fixture: Fixture = {
      notes: [{ id: 3001, guid: "u1", mid: 1, fields: ['<img src="../evil.png"> q', "a"], deck: 1 }],
      media: {
        "../evil.png": PNG,
        "sub/dir.png": PNG,
        "script.exe": PNG,
        "huge.png": new Uint8Array(MAX_MEDIA_BYTES + 1),
      },
    };
    const report = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(fixture) });
    expect(report.media).toBe(0);
    expect(report.mediaSkipped).toBe(4);
    const written = [...(await snapshot()).keys()];
    expect(written.some((file) => file.includes("evil"))).toBe(false);
    await expect(readFile(path.join(root, "evil.png"))).rejects.toThrow();
    expect(await read("Studying/Decks/Default.md")).toContain("q :: a");
    expect(await read("Studying/Decks/Default.md")).not.toContain("evil");
  });

  test("hostile deck names stay inside the Realm's Decks folder", async () => {
    const fixture: Fixture = {
      decks: { "2": "../../../outside", "3": "CON::.hidden", "4": "A\\B:C" },
      notes: [
        { id: 4001, guid: "t1", mid: 1, fields: ["q1", "a1"], deck: 2 },
        { id: 4002, guid: "t2", mid: 1, fields: ["q2", "a2"], deck: 3 },
        { id: 4003, guid: "t3", mid: 1, fields: ["q3", "a3"], deck: 4 },
      ],
    };
    const report = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(fixture) });
    for (const deck of report.decks) {
      expect(deck.path.startsWith("Studying/Decks/")).toBe(true);
      expect(deck.path).not.toContain("..");
    }
    expect(report.decks.map((deck) => deck.path).sort()).toEqual([
      "Studying/Decks/-.-.-outside.md",
      "Studying/Decks/A-B-C.md",
      "Studying/Decks/_CON/hidden.md",
    ].sort());
    await expect(readFile(path.join(root, "outside.md"))).rejects.toThrow();
  });

  test("an anki21b export is refused with the re-export instruction, as a 400, and writes nothing", async () => {
    const before = await snapshot();
    const bytes = zipSync({
      "collection.anki21b": new Uint8Array([40, 181, 47, 253, 0]),
      "collection.anki2": new Uint8Array([1]),
      media: new Uint8Array([0]),
    });
    const error = await importAnki(context(), { realm: "Studying", filename: "new.apkg", bytes }).catch((caught) => caught);
    expect(error.status).toBe(400);
    expect(error.message).toContain('"Support older Anki versions"');
    expect(await snapshot()).toEqual(before);
  });

  test("refuses what is not an Anki export: no zip, no collection, a wrong Realm, a Core target", async () => {
    const run = (bytes: Uint8Array, name: string, realm = "Studying") =>
      importAnki(context(), { realm, filename: name, bytes }).catch((caught) => caught);
    expect((await run(new Uint8Array([1, 2, 3, 4, 5, 6]), "x.apkg")).status).toBe(400);
    expect((await run(zipSync({ "readme.txt": strToU8("hi") }), "x.apkg")).message).toContain("no Anki collection");
    expect((await run(zipSync({ "collection.anki2": strToU8("not sqlite") }), "x.apkg")).status).toBe(400);
    expect((await run(makeApkg(STUDY_FIXTURE), "x.apkg", "Nowhere")).status).toBe(404);
    expect((await run(makeApkg(STUDY_FIXTURE), "x.apkg", "Core")).status).toBe(404);
    expect((await run(new Uint8Array(), "x.apkg")).status).toBe(400);
    expect((await run(strToU8("a,b"), "x.pdf")).status).toBe(400);
  });

  test("an archive that unpacks past the cap is refused before anything is unpacked", async () => {
    // A small archive whose headers claim 300 MB: the sizes are read from the directory, so nothing is unpacked.
    const bomb = zipSync({ "collection.anki21": new Uint8Array(1000) }, { level: 0 });
    const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength);
    for (let offset = 0; offset < bomb.length - 30; offset += 1) {
      if (view.getUint32(offset, true) === 0x02014b50) view.setUint32(offset + 24, 300 * 1024 * 1024, true);
    }
    const error = await importAnki(context(), { realm: "Studying", filename: "b.apkg", bytes: bomb }).catch((caught) => caught);
    expect(error.status).toBe(413);
    expect(error.message).toContain("256 MB");
  });

  test("a failure part-way leaves the vault byte-identical, including notes that already existed", async () => {
    const small: Fixture = { ...STUDY_FIXTURE, notes: STUDY_FIXTURE.notes.slice(0, 1), revlog: STUDY_FIXTURE.revlog?.slice(0, 2) ?? [] };
    await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(small) });
    const bigger: Fixture = {
      ...STUDY_FIXTURE,
      notes: [...STUDY_FIXTURE.notes, { id: 1005, guid: "g-img", mid: 1, fields: ['<img src="a.png"> q', "a"], deck: 2 }],
      media: { "a.png": PNG },
    };
    const before = await snapshot();
    const writes: string[] = [];
    for (const failAt of [0, 1, 3, 4]) {
      const error = await importAnki(
        context({
          beforeWrite: (relative, index) => {
            writes.push(relative);
            if (index === failAt) throw new Error("disk full");
          },
        }),
        { realm: "Studying", filename: "m.apkg", bytes: makeApkg(bigger) },
      ).catch((caught) => caught);
      expect(error.message).toBe("disk full");
      expect(await snapshot()).toEqual(before);
    }
    expect(writes.length).toBeGreaterThanOrEqual(4);
    // The same import then succeeds in full: nothing half-done blocked it.
    const report = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(bigger) });
    expect(report.media).toBe(1);
    expect(report.notes).toBe(4);
  });

  test("a failed import on a fresh vault leaves no folders behind", async () => {
    const before = await snapshot();
    await importAnki(
      context({
        beforeWrite: (_relative, index) => {
          if (index === 2) throw new Error("boom");
        },
      }),
      { realm: "Studying", filename: "m.apkg", bytes: makeApkg(STUDY_FIXTURE) },
    ).catch(() => undefined);
    expect(await snapshot()).toEqual(before);
  });

  test("notes that cannot be a line are skipped and counted", async () => {
    const fixture: Fixture = {
      notes: [
        { id: 5001, guid: "s1", mid: 1, fields: ["front only", "<br>"], deck: 1 },
        { id: 5002, guid: "s2", mid: 3, fields: ["no deletions here", ""], deck: 1 },
        { id: 5003, guid: "s3", mid: 1, fields: ["ok", "fine"], deck: 1 },
      ],
    };
    const report = await importAnki(context(), { realm: "Studying", filename: "m.apkg", bytes: makeApkg(fixture) });
    expect(report.notes).toBe(1);
    expect(report.skippedNotes).toEqual([
      { name: "Basic: empty front or back", count: 1 },
      { name: "Cloze: cloze without a deletion", count: 1 },
    ]);
  });

  test("the legacy collection.anki2 is read when there is no anki21", async () => {
    const report = await importAnki(context(), {
      realm: "Studying",
      filename: "old.apkg",
      bytes: makeApkg({ ...STUDY_FIXTURE, collection: "collection.anki2" }),
    });
    expect(report.notes).toBe(4);
  });
});

describe("importing a CSV", () => {
  const CSV = 'front,back,tags\nWhat is 2+2?,4,math easy\n"Line one\nline two",<b>x</b>,\nName :: odd,y,\n';

  test("makes a deck note named for the file, with tags in frontmatter and no review history", async () => {
    const report = await importAnki(context(), { realm: "Studying", filename: "Maths.csv", bytes: new TextEncoder().encode(CSV) });
    const text = await read("Studying/Decks/Maths.md");
    const id = (front: string, back: string) =>
      deriveBlockId("Studying", createHash("sha256").update(`csv\0Maths\0${front}\0${back}`).digest("hex").slice(0, 32), 0);
    expect(text).toContain("tags:\n  - math\n  - easy\n");
    expect(text).toContain(`What is 2+2? :: 4 ^${id("What is 2+2?", "4")}`);
    expect(text).toContain("Line one<br>line two :: <b>x</b>");
    expect(text).toContain("Name \\:: odd :: y");
    expect(report.format).toBe("csv");
    expect(report.notes).toBe(3);
    expect(report.reviews).toBe(0);
  });

  test("importing it twice changes nothing", async () => {
    const bytes = new TextEncoder().encode(CSV);
    await importAnki(context(), { realm: "Studying", filename: "Maths.csv", bytes });
    const before = await snapshot();
    const second = await importAnki(context(), { realm: "Studying", filename: "Maths.csv", bytes });
    expect(await snapshot()).toEqual(before);
    expect(second.notes).toBe(0);
    expect(second.existing).toBe(3);
  });

  test("reads an Anki text export: separator and html headers, nested deck from the option", async () => {
    const text = "#separator:tab\n#html:true\nx <b>y</b>\tz\n";
    const report = await importAnki(context(), {
      realm: "Studying",
      filename: "export.txt",
      bytes: new TextEncoder().encode(text),
      deck: "Lang::French",
    });
    expect(report.decks.map((deck) => deck.path)).toEqual(["Studying/Decks/Lang/French.md"]);
    expect(await read("Studying/Decks/Lang/French.md")).toContain("x **y** :: z ^");
  });
});

describe("POST /api/import/anki", () => {
  function requestContext(): RequestContext {
    return {
      config: { environment: "development" as const, vault, portPreferences: [] },
      vault,
      database,
      cacheDirectory: path.join(vault, ".ascend-dev"),
      configDir: path.join(vault, "config"),
      logger: { tail: async () => "" },
      auth: APP_AUTH,
      startedAt: Date.now(),
      appDistDirectory: path.join(vault, "dist"),
      extensions: createExtensionRegistry(),
      getPort: () => PORT,
      stop: async () => {},
    };
  }
  function upload(bytes: Uint8Array, name: string, realm: string): Promise<Response> {
    const form = new FormData();
    form.set("realm", realm);
    form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name));
    return handleRequest(
      new Request(`${APP_ORIGIN}/api/import/anki`, {
        method: "POST",
        headers: { origin: APP_ORIGIN, cookie: `ascend_session=${APP_AUTH.sessionSecret}` },
        body: form,
      }),
      requestContext(),
    );
  }

  test("takes a multipart upload and answers with the report", async () => {
    const response = await upload(makeApkg(STUDY_FIXTURE), "m.apkg", "Studying");
    expect(response.status).toBe(200);
    const report = (await response.json()) as AnkiImportReport;
    expect(report.notes).toBe(4);
    await scanVault(database, vault);
  });

  test("answers an anki21b upload with a 400 and the instruction", async () => {
    const response = await upload(zipSync({ "collection.anki21b": new Uint8Array([1]) }), "n.apkg", "Studying");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toContain("Support older Anki versions");
  });

  test("a missing file is a 400", async () => {
    const form = new FormData();
    form.set("realm", "Studying");
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/api/import/anki`, {
        method: "POST",
        headers: { origin: APP_ORIGIN, cookie: `ascend_session=${APP_AUTH.sessionSecret}` },
        body: form,
      }),
      requestContext(),
    );
    expect(response.status).toBe(400);
  });
});
