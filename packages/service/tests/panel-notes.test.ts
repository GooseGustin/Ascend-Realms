import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { Note, ProtocolEnvelope } from "@ascend/shared";
import { createExtensionRegistry, type SocketConnection } from "../src/extensions.js";
import { rebuildIndex } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { serviceState } from "../src/operations.js";
import type { PanelNoteEntry } from "../src/panel-notes.js";
import { addPrivate } from "../src/private-notes.js";
import { createDedupCache, createEventLog, handleMessage, type ProtocolContext } from "../src/protocol.js";
import { bootstrapVault } from "../src/vault.js";
import { writeViewState } from "../src/view-state.js";

// Issue #129: the side panel's notes. The Service holds every limit; each test
// speaks to it as the extension's socket would and tries to get past one.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const EXTENSION: SocketConnection = { id: "socket-ext", client: "extension" };
const APP: SocketConnection = { id: "socket-app", client: "app" };
const NOW = new Date(2026, 11, 23, 10, 0, 0).getTime();
const DAILY = "Core/Daily/2026-12-23.md";
const REALM = "---\nrealm: Coding\nkind: realm\nnumber: 2\n---\n\n# Coding\n";

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let counter = 0;

async function put(relative: string, content: string): Promise<void> {
  const file = path.join(vault, ...relative.split("/"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-panelnotes-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  await put("Coding/.realm.md", REALM);
  await put("Writing/.realm.md", REALM.replace(/Coding/g, "Writing").replace("number: 2", "number: 3"));
  await put("Coding/Alpha.md", "# Alpha\n\nzebrafish notes\n");
  await put("Coding/deep/Beta.md", "# Beta\n\nzebrafish too\n");
  await put("Coding/Secret.md", "---\nsteward: never\n---\n\n# Secret\n\nzebrafish hidden\n");
  await put("Coding/vault-private/Hush.md", "# Hush\n\nzebrafish listed private\n");
  await put("Writing/Essay.md", "# Essay\n\nzebrafish elsewhere\n");
  await put(DAILY, "# 2026-12-23\n\nzebrafish daily\n");
  await addPrivate(vault, "Coding/vault-private");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  writeViewState(database, { realm: "Coding" });
  context = {
    vault,
    database,
    onChange: () => {},
    logger: { tail: async () => "" },
    events: createEventLog(),
    dedup: createDedupCache(),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    extensions: createExtensionRegistry(60_000),
    now: () => NOW,
  };
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(
  type: string,
  payload: Record<string, unknown> = {},
  connection: SocketConnection = EXTENSION,
): Promise<ProtocolEnvelope> {
  counter += 1;
  const [reply] = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `p${counter}`, kind: "command", type, payload }),
    connection,
  );
  return reply!;
}

async function ok<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const reply = await send(type, payload);
  if (reply.kind !== "response") throw new Error(`${type} failed: ${JSON.stringify(reply.payload)}`);
  return reply.payload as T;
}

async function code(type: string, payload: Record<string, unknown> = {}): Promise<string> {
  const reply = await send(type, payload);
  expect(reply.kind).toBe("error");
  return (reply.payload as { code: string }).code;
}

const paths = (notes: PanelNoteEntry[]): string[] => notes.map((note) => note.path).sort();

describe("panel.note.list", () => {
  test("lists the Realm's notes and today's Daily Note, flagged, and nothing else", async () => {
    const { realm, notes } = await ok<{ realm: string; notes: PanelNoteEntry[] }>("panel.note.list");
    expect(realm).toBe("Coding");
    expect(paths(notes)).toEqual([DAILY, "Coding/Alpha.md", "Coding/deep/Beta.md"].sort());
    expect(notes.filter((note) => note.daily).map((note) => note.path)).toEqual([DAILY]);
  });

  test("never lists a Private note, by frontmatter or by the private list", async () => {
    const { notes } = await ok<{ notes: PanelNoteEntry[] }>("panel.note.list");
    expect(paths(notes)).not.toContain("Coding/Secret.md");
    expect(paths(notes).some((value) => value.includes("vault-private"))).toBe(false);
  });

  test("puts the most recently edited note first", async () => {
    database.run("UPDATE notes SET mtime = 1 WHERE path != 'Coding/deep/Beta.md'");
    database.run("UPDATE notes SET mtime = 9999999999999 WHERE path = 'Coding/deep/Beta.md'");
    const { notes } = await ok<{ notes: PanelNoteEntry[] }>("panel.note.list");
    expect(notes[0]?.path).toBe("Coding/deep/Beta.md");
  });

  test("a Realm named in the payload is ignored", async () => {
    const { realm, notes } = await ok<{ realm: string; notes: PanelNoteEntry[] }>("panel.note.list", {
      realm: "Writing",
      path: "Writing",
    });
    expect(realm).toBe("Coding");
    expect(paths(notes)).not.toContain("Writing/Essay.md");
  });

  test("is empty while no Realm is in front", async () => {
    writeViewState(database, { realm: null });
    expect(await ok("panel.note.list")).toEqual({ realm: null, notes: [] });
  });

  test("only the extension's socket may ask", async () => {
    const reply = await send("panel.note.list", {}, APP);
    expect((reply.payload as { code: string }).code).toBe("forbidden");
  });
});

describe("panel.note.search", () => {
  test("finds notes of the Realm only", async () => {
    const { notes } = await ok<{ notes: PanelNoteEntry[] }>("panel.note.search", { query: "zebrafish" });
    expect(paths(notes)).toEqual([DAILY, "Coding/Alpha.md", "Coding/deep/Beta.md"].sort());
  });

  test("never returns a Private note", async () => {
    const { notes } = await ok<{ notes: PanelNoteEntry[] }>("panel.note.search", { query: "hidden" });
    expect(notes).toEqual([]);
    const listed = await ok<{ notes: PanelNoteEntry[] }>("panel.note.search", { query: "listed private" });
    expect(listed.notes).toEqual([]);
  });

  test("a Realm named in the payload is ignored", async () => {
    const { notes } = await ok<{ notes: PanelNoteEntry[] }>("panel.note.search", {
      query: "elsewhere",
      realm: "Writing",
    });
    expect(notes).toEqual([]);
  });

  test("a query FTS5 would choke on is just no results", async () => {
    expect(await ok("panel.note.search", { query: '"( AND' })).toEqual({ notes: [] });
  });
});

describe("panel.note.read", () => {
  test("reads a note inside the Realm and today's Daily Note", async () => {
    expect((await ok<Note>("panel.note.read", { path: "Coding/Alpha.md" })).content).toContain("zebrafish");
    expect((await ok<Note>("panel.note.read", { path: DAILY })).path).toBe(DAILY);
  });

  test("refuses a path in another Realm, another day's Daily Note and the vault root", async () => {
    expect(await code("panel.note.read", { path: "Writing/Essay.md" })).toBe("forbidden");
    expect(await code("panel.note.read", { path: "Core/Daily/2026-12-22.md" })).toBe("forbidden");
    expect(await code("panel.note.read", { path: ".gitignore" })).toBe("forbidden");
  });

  test("refuses traversal out of the Realm, absolute paths and a Realm-prefix lookalike", async () => {
    expect(await code("panel.note.read", { path: "Coding/../Writing/Essay.md" })).toBe("forbidden");
    expect(await code("panel.note.read", { path: path.join(vault, "Writing", "Essay.md") })).toBe("forbidden");
    await put("CodingX/Other.md", "# Other\n");
    expect(await code("panel.note.read", { path: "CodingX/Other.md" })).toBe("forbidden");
  });

  test("refuses a link inside the Realm that points outside it", async () => {
    try {
      await symlink(path.join(vault, "Writing"), path.join(vault, "Coding", "link"), "junction");
    } catch {
      return; // no permission to make links here
    }
    expect(await code("panel.note.read", { path: "Coding/link/Essay.md" })).toBe("forbidden");
  });

  test("refuses Private notes, with the same answer as an outside path", async () => {
    expect(await code("panel.note.read", { path: "Coding/Secret.md" })).toBe("forbidden");
    expect(await code("panel.note.read", { path: "Coding/vault-private/Hush.md" })).toBe("forbidden");
  });

  test("a Realm named in the payload does not widen the reach", async () => {
    expect(await code("panel.note.read", { path: "Writing/Essay.md", realm: "Writing" })).toBe("forbidden");
  });

  test("refuses while no Realm is in front", async () => {
    writeViewState(database, { realm: null });
    expect(await code("panel.note.read", { path: "Coding/Alpha.md" })).toBe("no_realm");
  });
});

describe("panel.note.save", () => {
  test("saves with the base version and answers with the new version", async () => {
    const note = await ok<Note>("panel.note.read", { path: "Coding/Alpha.md" });
    const saved = await ok<Note>("panel.note.save", {
      path: "Coding/Alpha.md",
      content: `${note.content}more\n`,
      baseVersion: note.version,
    });
    expect(saved.version).not.toBe(note.version);
    expect(await readFile(path.join(vault, "Coding", "Alpha.md"), "utf8")).toContain("more");
  });

  test("a stale base version is refused as a conflict and the file is untouched", async () => {
    const before = await readFile(path.join(vault, "Coding", "Alpha.md"), "utf8");
    expect(
      await code("panel.note.save", { path: "Coding/Alpha.md", content: "lost", baseVersion: "stale" }),
    ).toBe("note_conflict");
    expect(await readFile(path.join(vault, "Coding", "Alpha.md"), "utf8")).toBe(before);
  });

  test("needs a base version", async () => {
    expect(await code("panel.note.save", { path: "Coding/Alpha.md", content: "x" })).toBe("invalid_payload");
  });

  test("refuses outside the Realm, and Private notes, without writing", async () => {
    const essay = await readFile(path.join(vault, "Writing", "Essay.md"), "utf8");
    const secret = await readFile(path.join(vault, "Coding", "Secret.md"), "utf8");
    expect(await code("panel.note.save", { path: "Writing/Essay.md", content: "x", baseVersion: "v" })).toBe("forbidden");
    expect(await code("panel.note.save", { path: "Coding/Secret.md", content: "x", baseVersion: "v" })).toBe("forbidden");
    expect(await code("panel.note.save", { path: "Coding/../Writing/Essay.md", content: "x", baseVersion: "v" })).toBe("forbidden");
    expect(await readFile(path.join(vault, "Writing", "Essay.md"), "utf8")).toBe(essay);
    expect(await readFile(path.join(vault, "Coding", "Secret.md"), "utf8")).toBe(secret);
  });

  test("never creates a file", async () => {
    expect(await code("panel.note.save", { path: "Coding/New.md", content: "x", baseVersion: "v" })).toBe("not_found");
  });

  test("a Realm named in the payload is ignored", async () => {
    expect(
      await code("panel.note.save", { path: "Writing/Essay.md", content: "x", baseVersion: "v", realm: "Writing" }),
    ).toBe("forbidden");
  });
});

describe("panel.note.create", () => {
  test("creates a note in the Realm, adds .md, opens with a version that saves", async () => {
    const note = await ok<Note>("panel.note.create", { path: "Coding/deep/Fresh" });
    expect(note.path).toBe("Coding/deep/Fresh.md");
    expect(await readFile(path.join(vault, "Coding", "deep", "Fresh.md"), "utf8")).toContain("Fresh");
    const saved = await ok<Note>("panel.note.save", {
      path: note.path,
      content: "typed",
      baseVersion: note.version,
    });
    expect(saved.content).toContain("typed");
    const { notes } = await ok<{ notes: PanelNoteEntry[] }>("panel.note.list");
    expect(paths(notes)).toContain("Coding/deep/Fresh.md");
  });

  test("creates new folders only inside the Realm", async () => {
    expect((await ok<Note>("panel.note.create", { path: "Coding/new/place/Idea.md" })).path).toBe(
      "Coding/new/place/Idea.md",
    );
  });

  test("refuses a path outside the Realm, without writing", async () => {
    for (const bad of ["Writing/Mine.md", "Core/Mine.md", "Mine.md", "Coding/../Writing/Mine.md", "CodingX/Mine.md", "Coding/a//b.md"]) {
      expect(await code("panel.note.create", { path: bad })).toBe("forbidden");
    }
    expect(await Bun.file(path.join(vault, "Writing", "Mine.md")).exists()).toBe(false);
  });

  test("refuses an existing file and leaves it alone, with its own code", async () => {
    const before = await readFile(path.join(vault, "Coding", "Alpha.md"), "utf8");
    expect(await code("panel.note.create", { path: "Coding/Alpha.md" })).toBe("note_exists");
    expect(await code("panel.note.create", { path: "Coding/Alpha" })).toBe("note_exists");
    expect(await readFile(path.join(vault, "Coding", "Alpha.md"), "utf8")).toBe(before);
  });

  test("refuses a Private path, listed or steward: never", async () => {
    expect(await code("panel.note.create", { path: "Coding/vault-private/New.md" })).toBe("forbidden");
    expect(await code("panel.note.create", { path: "Coding/Secret.md" })).toBe("forbidden");
  });

  test("refuses a symlink that leaves the Realm", async () => {
    await symlink(path.join(vault, "Writing"), path.join(vault, "Coding", "link"), "junction");
    expect(await code("panel.note.create", { path: "Coding/link/Mine.md" })).toBe("forbidden");
    expect(await Bun.file(path.join(vault, "Writing", "Mine.md")).exists()).toBe(false);
  });

  test("validates the name", async () => {
    const long = `${"a".repeat(130)}.md`;
    for (const bad of [
      "Coding/.hidden.md",
      "Coding/.realm.md",
      "Coding/.git/x.md",
      "Coding/a?b.md",
      'Coding/a"b.md',
      "Coding/a*b.md",
      "Coding/a<b.md",
      "Coding/a|b.md",
      "Coding/.md",
      "Coding/ .md",
      `Coding/${long}`,
      `Coding/${"d/".repeat(130)}x.md`,
    ]) {
      expect(await code("panel.note.create", { path: bad })).toBe("invalid_payload");
    }
    expect(await code("panel.note.create", { path: 5 })).toBe("invalid_payload");
    expect(await code("panel.note.create", {})).toBe("invalid_payload");
  });

  test("answers no_realm with no Realm in front", async () => {
    writeViewState(database, { realm: null });
    expect(await code("panel.note.create", { path: "Coding/New.md" })).toBe("no_realm");
  });

  test("is for the extension only", async () => {
    const reply = await send("panel.note.create", { path: "Coding/New.md" }, APP);
    expect(reply.kind).toBe("error");
    expect(await Bun.file(path.join(vault, "Coding", "New.md")).exists()).toBe(false);
  });
});

describe("panel.folder.list", () => {
  test("lists the Realm's folders, empty ones too, and not the Realm itself", async () => {
    await mkdir(path.join(vault, "Coding", "empty", "inner"), { recursive: true });
    const { realm, folders } = await ok<{ realm: string; folders: string[] }>("panel.folder.list");
    expect(realm).toBe("Coding");
    expect(folders).toEqual(["Coding/deep", "Coding/empty", "Coding/empty/inner"]);
  });

  test("never lists dot folders or anything under them", async () => {
    await mkdir(path.join(vault, "Coding", ".hidden", "sub"), { recursive: true });
    await mkdir(path.join(vault, "Coding", "deep", ".git"), { recursive: true });
    const { folders } = await ok<{ folders: string[] }>("panel.folder.list");
    expect(folders.some((folder) => folder.includes("/."))).toBe(false);
    expect(folders.some((folder) => folder.includes("hidden"))).toBe(false);
  });

  test("never lists a Private folder or what is under it", async () => {
    await mkdir(path.join(vault, "Coding", "vault-private", "child"), { recursive: true });
    const { folders } = await ok<{ folders: string[] }>("panel.folder.list");
    expect(folders.some((folder) => folder.includes("vault-private"))).toBe(false);
  });

  test("never lists another Realm's folders, a lookalike, or a link that leads out of the Realm", async () => {
    await mkdir(path.join(vault, "Writing", "drafts"), { recursive: true });
    await mkdir(path.join(vault, "CodingX", "lookalike"), { recursive: true });
    try {
      await symlink(path.join(vault, "Writing"), path.join(vault, "Coding", "link"), "junction");
    } catch {
      // no permission to make links here
    }
    const { folders } = await ok<{ folders: string[] }>("panel.folder.list");
    expect(folders.every((folder) => folder.startsWith("Coding/"))).toBe(true);
    expect(folders.some((folder) => folder.includes("link") || folder.includes("drafts"))).toBe(false);
  });

  test("a Realm named in the payload is ignored", async () => {
    await mkdir(path.join(vault, "Writing", "drafts"), { recursive: true });
    const { realm, folders } = await ok<{ realm: string; folders: string[] }>("panel.folder.list", {
      realm: "Writing",
      path: "Writing",
    });
    expect(realm).toBe("Coding");
    expect(folders).not.toContain("Writing/drafts");
  });

  test("answers no_realm while no Realm is in front", async () => {
    writeViewState(database, { realm: null });
    expect(await code("panel.folder.list")).toBe("no_realm");
  });

  test("only the extension's socket may ask", async () => {
    const reply = await send("panel.folder.list", {}, APP);
    expect((reply.payload as { code: string }).code).toBe("forbidden");
  });
});
