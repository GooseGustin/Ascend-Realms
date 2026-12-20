/**
 * Anki export (#81): the Markdown-to-HTML converter, the `.apkg` and CSV
 * builders, the route, and the round trip through the #80 importer.
 *
 * There is no Anki here to open an `.apkg`, so `validateLegacyPackage` reads
 * the produced collection and checks every table, column, index and JSON key
 * that a legacy reader needs. It proves the structure, not that Anki accepts it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { strFromU8, unzipSync } from "fflate";
import { handleRequest, type RequestContext } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { exportAnki, deckName } from "../src/anki-export.js";
import { markdownToAnkiHtml } from "../src/anki-export-html.js";
import { importAnki } from "../src/anki-import.js";
import { noteChecksum } from "../src/anki-package.js";
import { queryCards, rebuildIndex, scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault, createRealm } from "../src/vault.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const APP_AUTH = createAuthState("app-test-token");
const PORT = 45991;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const NOW = 1_800_000_000_000;

let root: string;
let vault: string;
let database: Database;

async function freshVault(name: string): Promise<{ vault: string; database: Database }> {
  const directory = path.join(root, name);
  await bootstrapVault(directory);
  await createRealm(directory, "Studying");
  const db = new Database(":memory:");
  await migrateDatabase(db, SCHEMA_DIR);
  await rebuildIndex(db, directory);
  return { vault: directory, database: db };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-export-"));
  ({ vault, database } = await freshVault("vault"));
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function put(relative: string, content: string | Uint8Array): Promise<void> {
  const file = path.join(vault, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_NAME = `${createHash("sha256").update(PNG).digest("hex")}.png`;

const CELLS = [
  "# Cells",
  "",
  "Mitochondria :: powerhouse of the **cell** ^aaaaaa",
  "Cell wall ::: rigid outer layer ^bbbbbb",
  "- The {{c1::nucleus}} holds {{c2::DNA::what?}} and uses $E=mc^2$ ^cccccc",
  "Plain q with no id :: plain a",
  "",
  "A passage about ATP.[^c1]",
  "",
  "---",
  "",
  "[^c1]: What stores energy? :: ATP, see ![](../attachments/" + PNG_NAME + ") ^dddddd",
  "",
].join("\n");

async function seed(): Promise<void> {
  await put("Studying/Biology/Cells.md", CELLS);
  await put(`Studying/attachments/${PNG_NAME}`, PNG);
  await put("Studying/Languages/French.md", "# French\n\nbonjour :: hello\n");
  await put("Core/Notes.md", "# Core\n\nignored :: not a card\n");
  await scanVault(database, vault);
}

/** Every file under the vault, with its bytes, the cache folder aside. */
async function snapshot(directory = vault): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.name.startsWith(".ascend")) continue;
      if (entry.isDirectory()) {
        out.set(`${path.relative(directory, full)}/`, "");
        await walk(full);
      } else out.set(path.relative(directory, full), (await readFile(full)).toString("base64"));
    }
  };
  await walk(directory);
  return out;
}

const context = () => ({ vault, database, now: NOW });

// --- The structural validator ---------------------------------------------

const COLUMNS: Record<string, Array<[string, string]>> = {
  col: [["id", "INTEGER"], ["crt", "INTEGER"], ["mod", "INTEGER"], ["scm", "INTEGER"], ["ver", "INTEGER"], ["dty", "INTEGER"], ["usn", "INTEGER"], ["ls", "INTEGER"], ["conf", "TEXT"], ["models", "TEXT"], ["decks", "TEXT"], ["dconf", "TEXT"], ["tags", "TEXT"]],
  notes: [["id", "INTEGER"], ["guid", "TEXT"], ["mid", "INTEGER"], ["mod", "INTEGER"], ["usn", "INTEGER"], ["tags", "TEXT"], ["flds", "TEXT"], ["sfld", "INTEGER"], ["csum", "INTEGER"], ["flags", "INTEGER"], ["data", "TEXT"]],
  cards: [["id", "INTEGER"], ["nid", "INTEGER"], ["did", "INTEGER"], ["ord", "INTEGER"], ["mod", "INTEGER"], ["usn", "INTEGER"], ["type", "INTEGER"], ["queue", "INTEGER"], ["due", "INTEGER"], ["ivl", "INTEGER"], ["factor", "INTEGER"], ["reps", "INTEGER"], ["lapses", "INTEGER"], ["left", "INTEGER"], ["odue", "INTEGER"], ["odid", "INTEGER"], ["flags", "INTEGER"], ["data", "TEXT"]],
  revlog: [["id", "INTEGER"], ["cid", "INTEGER"], ["usn", "INTEGER"], ["ease", "INTEGER"], ["ivl", "INTEGER"], ["lastIvl", "INTEGER"], ["factor", "INTEGER"], ["time", "INTEGER"], ["type", "INTEGER"]],
  graves: [["usn", "INTEGER"], ["oid", "INTEGER"], ["type", "INTEGER"]],
};
const INDEXES = ["ix_notes_usn", "ix_cards_usn", "ix_revlog_usn", "ix_cards_nid", "ix_cards_sched", "ix_revlog_cid", "ix_notes_csum"];
const MODEL_KEYS = ["id", "name", "type", "mod", "usn", "sortf", "did", "tmpls", "flds", "css", "latexPre", "latexPost", "latexsvg", "req", "tags", "vers"];
const FIELD_KEYS = ["name", "ord", "sticky", "rtl", "font", "size", "media"];
const TEMPLATE_KEYS = ["name", "ord", "qfmt", "afmt", "bqfmt", "bafmt", "did", "bfont", "bsize"];
const DECK_KEYS = ["id", "mod", "name", "usn", "lrnToday", "revToday", "newToday", "timeToday", "collapsed", "browserCollapsed", "desc", "dyn", "conf", "extendNew", "extendRev"];
const CONF_KEYS = ["activeDecks", "curDeck", "newSpread", "collapseTime", "timeLim", "estTimes", "dueCounts", "curModel", "nextPos", "sortType", "sortBackwards", "addToCur"];
const DCONF_KEYS = ["id", "mod", "name", "usn", "maxTaken", "autoplay", "timer", "replayq", "new", "rev", "lapse"];

function hasKeys(label: string, value: unknown, keys: string[]): Record<string, unknown> {
  expect(typeof value, label).toBe("object");
  const record = value as Record<string, unknown>;
  for (const key of keys) expect(Object.keys(record), `${label} lacks ${key}`).toContain(key);
  return record;
}

interface Validated {
  notes: Array<{ guid: string; model: string; fields: string[]; tags: string; did: number }>;
  decks: string[];
  cards: Array<{ guid: string; ord: number }>;
  media: Record<string, string>;
}

/** Reads a produced `.apkg` and checks everything a legacy Anki reader requires of it. */
function validateLegacyPackage(bytes: Uint8Array): Validated {
  const entries = unzipSync(bytes);
  expect(Object.keys(entries)).toContain("collection.anki2");
  expect(Object.keys(entries)).toContain("media");
  expect(Object.keys(entries)).not.toContain("collection.anki21b");
  const media = JSON.parse(strFromU8(entries["media"] as Uint8Array)) as Record<string, string>;
  for (const [key, name] of Object.entries(media)) {
    expect(key).toMatch(/^\d+$/);
    expect(entries[key], `media ${key}`).toBeDefined();
    expect(name).toMatch(/^[A-Za-z0-9._-]+$/);
  }
  expect(Object.keys(entries).filter((name) => name !== "collection.anki2" && name !== "media").sort()).toEqual(Object.keys(media).sort());

  const db = Database.deserialize(entries["collection.anki2"] as Uint8Array, true);
  try {
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
    expect(tables).toEqual(Object.keys(COLUMNS).sort());
    for (const [table, expected] of Object.entries(COLUMNS)) {
      const info = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
      expect(info.map((column) => [column.name, column.type.toUpperCase()]), table).toEqual(expected);
      for (const column of info) expect(column.notnull, `${table}.${column.name} not null`).toBe(column.name === "id" && table !== "graves" ? 0 : 1);
      if (table !== "graves") expect(info.find((column) => column.name === "id")?.pk, `${table} key`).toBe(1);
    }
    const indexes = (db.query("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_%'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(indexes.sort()).toEqual([...INDEXES].sort());

    const col = db.query("SELECT * FROM col").all() as Array<Record<string, unknown>>;
    expect(col.length).toBe(1);
    const row = col[0] as Record<string, unknown>;
    expect(row["id"]).toBe(1);
    expect(row["ver"]).toBe(11);
    for (const key of ["crt", "mod", "scm", "dty", "usn", "ls"]) expect(Number.isInteger(row[key]), key).toBe(true);
    expect(row["tags"]).toBe("{}");
    hasKeys("conf", JSON.parse(row["conf"] as string), CONF_KEYS);

    const dconf = JSON.parse(row["dconf"] as string) as Record<string, unknown>;
    const defaults = hasKeys("dconf.1", dconf["1"], DCONF_KEYS);
    for (const [group, keys] of [["new", ["bury", "delays", "initialFactor", "ints", "order", "perDay"]], ["rev", ["bury", "ease4", "ivlFct", "maxIvl", "perDay", "hardFactor"]], ["lapse", ["delays", "leechAction", "leechFails", "minInt", "mult"]]] as const) {
      hasKeys(`dconf.1.${group}`, defaults[group], [...keys]);
    }

    const models = JSON.parse(row["models"] as string) as Record<string, Record<string, unknown>>;
    expect(Object.keys(models).length).toBe(3);
    const modelInfo = new Map<number, { name: string; cloze: boolean; fields: number; templates: number }>();
    for (const [key, raw] of Object.entries(models)) {
      const model = hasKeys(`model ${key}`, raw, MODEL_KEYS);
      expect(String(model["id"])).toBe(key);
      expect([0, 1].includes(Number(model["type"]))).toBe(true);
      expect(typeof model["css"]).toBe("string");
      expect(model["sortf"]).toBe(0);
      const fields = model["flds"] as unknown[];
      const templates = model["tmpls"] as unknown[];
      fields.forEach((field, ord) => expect(hasKeys("field", field, FIELD_KEYS)["ord"]).toBe(ord));
      templates.forEach((template, ord) => {
        const checked = hasKeys("template", template, TEMPLATE_KEYS);
        expect(checked["ord"]).toBe(ord);
        const names = fields.map((field) => (field as { name: string }).name);
        for (const reference of String(checked["qfmt"]).matchAll(/\{\{(?:cloze:)?([^}]+)\}\}/g)) expect(names).toContain(reference[1] ?? "");
      });
      expect((model["req"] as unknown[]).length).toBe(templates.length);
      if (model["type"] === 1) {
        expect(String((templates[0] as { qfmt: string }).qfmt)).toContain("{{cloze:");
        expect(String(model["css"])).toContain(".cloze");
      }
      modelInfo.set(Number(key), { name: String(model["name"]), cloze: model["type"] === 1, fields: fields.length, templates: templates.length });
    }
    expect([...modelInfo.values()].map((model) => model.name).sort()).toEqual(["Basic", "Basic (and reversed card)", "Cloze"]);

    const decks = JSON.parse(row["decks"] as string) as Record<string, Record<string, unknown>>;
    expect(Object.keys(decks)).toContain("1");
    const names = new Set<string>();
    for (const [key, raw] of Object.entries(decks)) {
      const deck = hasKeys(`deck ${key}`, raw, DECK_KEYS);
      expect(String(deck["id"])).toBe(key);
      expect(dconf[String(deck["conf"])]).toBeDefined();
      expect(names.has(String(deck["name"]))).toBe(false);
      names.add(String(deck["name"]));
    }
    for (const name of names) {
      const parts = name.split("::");
      for (let length = 1; length < parts.length; length += 1) expect(names.has(parts.slice(0, length).join("::")), `parent of ${name}`).toBe(true);
    }

    const noteRows = db.query("SELECT * FROM notes ORDER BY id").all() as Array<Record<string, unknown>>;
    const cardRows = db.query("SELECT * FROM cards ORDER BY id").all() as Array<Record<string, unknown>>;
    expect(new Set(noteRows.map((note) => note["guid"])).size).toBe(noteRows.length);
    const noteById = new Map(noteRows.map((note) => [note["id"], note]));
    const seen = new Set<string>();
    const usedMedia = new Set<string>();
    const cards: Validated["cards"] = [];
    for (const card of cardRows) {
      expect(Object.keys(card).sort()).toEqual(COLUMNS["cards"]?.map(([name]) => name).sort() ?? []);
      const note = noteById.get(card["nid"]);
      expect(note, "card has a note").toBeDefined();
      const model = modelInfo.get(Number(note?.["mid"]));
      expect(model).toBeDefined();
      expect(decks[String(card["did"])]).toBeDefined();
      expect(card["type"]).toBe(0);
      expect(card["queue"]).toBe(0);
      expect([card["ivl"], card["reps"], card["lapses"], card["odid"], card["odue"]]).toEqual([0, 0, 0, 0, 0]);
      const ord = Number(card["ord"]);
      expect(seen.has(`${card["nid"]}/${ord}`)).toBe(false);
      seen.add(`${card["nid"]}/${ord}`);
      if (model?.cloze) expect(String(note?.["flds"]).split("\u001f")[0]).toContain(`{{c${ord + 1}::`);
      else expect(ord).toBeLessThan(model?.templates ?? 0);
      cards.push({ guid: String(note?.["guid"]), ord });
    }
    expect(new Set(cardRows.map((card) => card["id"])).size).toBe(cardRows.length);
    expect(db.query("SELECT count(*) AS n FROM revlog").get()).toEqual({ n: 0 });
    expect(db.query("SELECT count(*) AS n FROM graves").get()).toEqual({ n: 0 });

    const notes = noteRows.map((note) => {
      const model = modelInfo.get(Number(note["mid"]));
      expect(model, "note type exists").toBeDefined();
      const fields = String(note["flds"]).split("\u001f");
      expect(fields.length).toBe(model?.fields ?? -1);
      expect(note["csum"]).toBe(noteChecksum(fields[0] ?? ""));
      expect(String(note["tags"])).toMatch(/^(?: [^\s]+)* ?$/);
      expect(cardRows.some((card) => card["nid"] === note["id"]), "note has a card").toBe(true);
      for (const match of fields.join(" ").matchAll(/<img src="([^"]+)">/g)) usedMedia.add(match[1] ?? "");
      const first = cardRows.find((card) => card["nid"] === note["id"]);
      return { guid: String(note["guid"]), model: model?.name ?? "", fields, tags: String(note["tags"]), did: Number(first?.["did"]) };
    });
    for (const name of usedMedia) expect(Object.values(media), `media ${name}`).toContain(name);
    return { notes, decks: [...names], cards, media };
  } finally {
    db.close();
  }
}

// --- The converter ---------------------------------------------------------

const noMedia = () => undefined;

describe("markdownToAnkiHtml", () => {
  test("converts emphasis, links, code and breaks", () => {
    expect(markdownToAnkiHtml("a **b** and *c* and __d__ and _e_", noMedia)).toBe("a <b>b</b> and <i>c</i> and <b>d</b> and <i>e</i>");
    expect(markdownToAnkiHtml("see [docs](https://x.org/a?b=1&c=2)", noMedia)).toBe('see <a href="https://x.org/a?b=1&amp;c=2">docs</a>');
    expect(markdownToAnkiHtml("use `a < b` here", noMedia)).toBe("use <code>a &lt; b</code> here");
    expect(markdownToAnkiHtml("one<br>two", noMedia)).toBe("one<br>two");
    expect(markdownToAnkiHtml("1 < 2 & 3 > 2", noMedia)).toBe("1 &lt; 2 &amp; 3 &gt; 2");
  });

  test("converts math and leaves prices alone", () => {
    expect(markdownToAnkiHtml("$E=mc^2$ and $$x_1 + x_2$$", noMedia)).toBe("\\(E=mc^2\\) and \\[x_1 + x_2\\]");
    expect(markdownToAnkiHtml("costs $5 and $6", noMedia)).toBe("costs $5 and $6");
    expect(markdownToAnkiHtml("$a<b$", noMedia)).toBe("\\(a&lt;b\\)");
  });

  test("strips block ids and footnote markers, and unescapes the importer's backslashes", () => {
    expect(markdownToAnkiHtml("text[^c1] more ^abc123", noMedia)).toBe("text more");
    expect(markdownToAnkiHtml("a \\:: b", noMedia)).toBe("a :: b");
  });

  test("passes a cloze through and converts around it", () => {
    expect(markdownToAnkiHtml("The {{c1::**nucleus**::hint}} holds DNA", noMedia)).toBe("The {{c1::<b>nucleus</b>::hint}} holds DNA");
  });

  test("turns embeds into img tags when the media is known, and text when not", () => {
    const linker = (reference: string) => (reference === "a.png" ? "h.png" : undefined);
    expect(markdownToAnkiHtml("![[a.png]] ![](a.png) ![alt](b.png) [[Note|alias]] [x](Note.md)", linker)).toBe(
      '<img src="h.png"> <img src="h.png"> alt alias x',
    );
  });

  test("never leaves a script or an unsafe link", () => {
    expect(markdownToAnkiHtml('<script>alert(1)</script> [x](javascript:alert(1))', noMedia)).toBe("&lt;script&gt;alert(1)&lt;/script&gt; x");
  });
});

// --- The export ------------------------------------------------------------

describe("exportAnki apkg", () => {
  test("a Realm exports one deck per note, with the three note types", async () => {
    await seed();
    const before = await snapshot();
    const result = await exportAnki(context(), { scope: "realm", path: "Studying", format: "apkg" });
    expect(result.filename).toBe("ascend-Studying.apkg");
    const parsed = validateLegacyPackage(result.bytes);
    expect(parsed.decks.filter((name) => name !== "Default").sort()).toEqual([
      "Studying",
      "Studying::Biology",
      "Studying::Biology::Cells",
      "Studying::Languages",
      "Studying::Languages::French",
    ]);
    const byModel = (name: string) => parsed.notes.filter((note) => note.model === name);
    expect(byModel("Basic").map((note) => note.fields[0])).toEqual(["Mitochondria", "Plain q with no id", "What stores energy?", "bonjour"]);
    expect(byModel("Basic (and reversed card)").map((note) => note.fields)).toEqual([["Cell wall", "rigid outer layer"]]);
    const cloze = byModel("Cloze")[0];
    expect(cloze?.fields).toEqual(["The {{c1::nucleus}} holds {{c2::DNA::what?}} and uses \\(E=mc^2\\)", ""]);
    expect(parsed.cards.length).toBe(8);
    expect(result.cards).toBe(8);
    expect(result.notes).toBe(6);
    // The image is stored under its content hash and the field points at it.
    expect(parsed.media["0"]).toBe(PNG_NAME);
    expect(byModel("Basic").find((note) => note.fields[0] === "What stores energy?")?.fields[1]).toBe(`ATP, see <img src="${PNG_NAME}">`);
    expect(parsed.notes.find((note) => note.fields[0] === "Mitochondria")?.fields[1]).toBe("powerhouse of the <b>cell</b>");
    expect(parsed.notes.find((note) => note.fields[0] === "Mitochondria")?.tags).toBe(" Studying/Biology/Cells.md ");
    expect(parsed.notes.map((note) => note.guid).slice(0, 2)).toEqual(["asc-aaaaaa", "asc-bbbbbb"]);
    // Core's lines are never Cards.
    expect(parsed.notes.some((note) => note.fields[0]?.includes("ignored"))).toBe(false);
    expect(await snapshot()).toEqual(before);
  });

  test("a folder and a note narrow the scope; guids are stable across exports", async () => {
    await seed();
    const folder = validateLegacyPackage((await exportAnki(context(), { scope: "folder", path: "Studying/Languages/", format: "apkg" })).bytes);
    expect(folder.notes.map((note) => note.fields[0])).toEqual(["bonjour"]);
    const noteFile = await exportAnki(context(), { scope: "note", path: "Studying/Biology/Cells.md", format: "apkg" });
    expect(noteFile.filename).toBe("ascend-Cells.apkg");
    const once = validateLegacyPackage(noteFile.bytes);
    const again = validateLegacyPackage((await exportAnki({ ...context(), now: NOW + 5000 }, { scope: "note", path: "Studying/Biology/Cells.md", format: "apkg" })).bytes);
    expect(again.notes.map((note) => note.guid)).toEqual(once.notes.map((note) => note.guid));
    expect(new Set(once.notes.map((note) => note.guid)).size).toBe(once.notes.length);
  });

  test("same input and clock give the same bytes", async () => {
    await seed();
    const one = await exportAnki(context(), { scope: "realm", path: "Studying", format: "apkg" });
    const two = await exportAnki(context(), { scope: "realm", path: "Studying", format: "apkg" });
    expect(Buffer.from(one.bytes).equals(Buffer.from(two.bytes))).toBe(true);
  });

  test("refuses paths outside a Realm, Core, bad scopes and bad formats; an empty scope is its own error", async () => {
    await seed();
    await put("Studying/Empty/Nothing.md", "# Nothing\n\nno cards here\n");
    await scanVault(database, vault);
    const attempt = (scope: unknown, target: unknown, format: unknown = "apkg") => exportAnki(context(), { scope, path: target, format }).catch((error: { status: number; message: string }) => error);
    for (const [scope, target] of [
      ["realm", "Core"], ["folder", "Core/"], ["note", "Core/Notes.md"], ["realm", "Nope"], ["realm", ""], ["realm", undefined],
      ["note", "../outside.md"], ["note", "Studying/../Core/Notes.md"], ["folder", "Studying/../../"], ["note", "/etc/passwd"],
      ["note", "Studying/.realm.md"], ["folder", "Studying/Missing/"], ["note", "Studying/Biology/Cells.md\\x"], ["folder", "Studying/Biology/Cells.md"],
      ["note", "Studying/Biology/"], ["realm", "Studying/Biology"], ["file", "Studying"],
    ] as const) {
      const error = (await attempt(scope, target)) as { status: number; message: string };
      expect(error.status, `${scope} ${String(target)}`).toBe(400);
    }
    expect(((await attempt("realm", "Studying", "pdf")) as { status: number }).status).toBe(400);
    const empty = (await attempt("folder", "Studying/Empty/")) as { status: number; message: string };
    expect(empty.status).toBe(404);
    expect(empty.message).toBe("No Cards in that scope.");
  });

  test("a note with cards: false exports none", async () => {
    await put("Studying/Off.md", "---\ncards: false\n---\n# Off\n\na :: b\n");
    await scanVault(database, vault);
    const error = (await exportAnki(context(), { scope: "note", path: "Studying/Off.md", format: "apkg" }).catch((caught: unknown) => caught)) as { status: number };
    expect(error.status).toBe(404);
  });

  test("deck names are folder-nested and colon-free", () => {
    expect(deckName("Studying/A: b/Note.md")).toBe("Studying::A- b::Note");
  });
});

describe("exportAnki csv", () => {
  test("a mixed Realm carries a note type column and the directives Anki reads", async () => {
    await seed();
    const result = await exportAnki(context(), { scope: "realm", path: "Studying", format: "csv" });
    expect(result.filename).toBe("ascend-Studying.csv");
    const text = new TextDecoder().decode(result.bytes);
    expect(text.split("\n").slice(0, 4)).toEqual(["#separator:Comma", "#html:true", "#notetype column:4", "#tags column:3"]);
    expect(text).toContain("Mitochondria,powerhouse of the <b>cell</b>,Studying/Biology/Cells.md,Basic\n");
    expect(text).toContain("Cell wall,rigid outer layer,Studying/Biology/Cells.md,Basic (and reversed card)\n");
    expect(text).toContain('The {{c1::nucleus}} holds {{c2::DNA::what?}} and uses \\(E=mc^2\\),,Studying/Biology/Cells.md,Cloze\n');
    expect(text).toContain(`"ATP, see <img src=""${PNG_NAME}"">"`);
  });

  test("a single-type scope uses the file-wide #notetype header", async () => {
    await seed();
    const cloze = new TextDecoder().decode((await exportAnki(context(), { scope: "folder", path: "Studying/Biology/", format: "csv" })).bytes);
    expect(cloze).toContain("#notetype column:4");
    await put("Studying/OnlyCloze.md", "# C\n\n{{c1::a}} b ^zzzzzz\n");
    await scanVault(database, vault);
    const only = new TextDecoder().decode((await exportAnki(context(), { scope: "note", path: "Studying/OnlyCloze.md", format: "csv" })).bytes);
    expect(only).toBe("#separator:Comma\n#html:true\n#notetype:Cloze\n#tags column:3\n{{c1::a}} b,,Studying/OnlyCloze.md\n");
  });

  test("quotes commas, quotes and keeps spaces in a path as underscores", async () => {
    await put("Studying/My Note.md", '# N\n\nsay "hi", then :: go\n');
    await scanVault(database, vault);
    const text = new TextDecoder().decode((await exportAnki(context(), { scope: "note", path: "Studying/My Note.md", format: "csv" })).bytes);
    expect(text).toContain('"say ""hi"", then",go,Studying/My_Note.md\n');
  });
});

// --- The round trip --------------------------------------------------------

async function cardsOf(db: Database, directory: string) {
  await scanVault(db, directory);
  return queryCards(db, { realm: "Studying" })
    .map((card) => `${card.side}|${card.front}|${card.back}`)
    .sort();
}

describe("round trip through the importer", () => {
  test("apkg: export, import into a fresh vault, the same Cards and the same block ids", async () => {
    await seed();
    const original = await cardsOf(database, vault);
    expect(original.length).toBe(8);
    const exported = await exportAnki(context(), { scope: "realm", path: "Studying", format: "apkg" });

    const other = await freshVault("other");
    try {
      const report = await importAnki({ vault: other.vault, database: other.database }, { realm: "Studying", filename: "x.apkg", bytes: exported.bytes });
      expect(report.notes).toBe(6);
      expect(report.cards).toBe(8);
      expect(report.media).toBe(1);
      const back = await cardsOf(other.database, other.vault);
      // The math and bold survive the trip; only the image link's path is the importer's own.
      const normalise = (cards: string[]) => cards.map((card) => card.replace(/\(\.\.\/attachments\//g, "(").replace(/\(\.\.\/\.\.\/attachments\//g, "(").replace(/\(\.\.\/\.\.\/\.\.\/attachments\//g, "("));
      expect(normalise(back)).toEqual(normalise(original));
      const ids = queryCards(other.database, { realm: "Studying" }).map((card) => card.blockId).filter(Boolean);
      for (const id of ["aaaaaa", "bbbbbb", "cccccc", "dddddd"]) expect(ids).toContain(id);

      // Importing into the Realm the Cards came from finds every line already there.
      const same = await importAnki({ vault, database }, { realm: "Studying", filename: "x.apkg", bytes: exported.bytes });
      // Only the two lines that had no block id come back; the four with one are found.
      expect(same.notes).toBe(2);
      expect(same.existing).toBe(4);
    } finally {
      other.database.close();
    }
  });

  test("csv: the Cards survive, reversibility and clozes included", async () => {
    await seed();
    const original = (await cardsOf(database, vault)).filter((card) => !card.includes("![]("));
    const exported = await exportAnki(context(), { scope: "realm", path: "Studying", format: "csv" });
    const other = await freshVault("other-csv");
    try {
      await importAnki({ vault: other.vault, database: other.database }, { realm: "Studying", filename: "x.csv", bytes: exported.bytes, deck: "Cards" });
      const back = (await cardsOf(other.database, other.vault)).filter((card) => !card.includes("<img"));
      expect(back.filter((card) => !card.includes("ATP"))).toEqual(original.filter((card) => !card.includes("ATP")));
    } finally {
      other.database.close();
    }
  });
});

// --- The route -------------------------------------------------------------

describe("GET /api/export/anki", () => {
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
  const get = (query: string) =>
    handleRequest(
      new Request(`${APP_ORIGIN}/api/export/anki?${query}`, { headers: { origin: APP_ORIGIN, cookie: `ascend_session=${APP_AUTH.sessionSecret}` } }),
      requestContext(),
    );

  test("answers a download with a filename, and a 400 or 404 as JSON", async () => {
    await seed();
    const before = await snapshot();
    const ok = await get("scope=realm&path=Studying&format=apkg");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-disposition")).toBe('attachment; filename="ascend-Studying.apkg"');
    expect(ok.headers.get("x-ascend-cards")).toBe("8");
    validateLegacyPackage(new Uint8Array(await ok.arrayBuffer()));
    const csv = await get("scope=note&path=Studying/Languages/French.md&format=csv");
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("bonjour,hello,Studying/Languages/French.md");
    expect((await get("scope=realm&path=Core&format=csv")).status).toBe(400);
    expect((await get("scope=note&path=..%2Fx.md&format=csv")).status).toBe(400);
    expect((await get("scope=folder&path=Studying%2FBiology%2F&format=zip")).status).toBe(400);
    await put("Studying/Blank.md", "# Blank\n");
    expect((await get("scope=note&path=Studying/Blank.md&format=csv")).status).toBe(404);
    const unauthenticated = await handleRequest(new Request(`${APP_ORIGIN}/api/export/anki?scope=realm&path=Studying&format=csv`), requestContext());
    expect(unauthenticated.status).toBeGreaterThanOrEqual(400);
    const after = await snapshot();
    after.delete(path.join("Studying", "Blank.md"));
    expect(after).toEqual(before);
  });
});
