/**
 * Tag editing as a Service mutation (issue #45). The app once rewrote the
 * frontmatter itself and left a block list's old `  - a` lines under a new
 * `tags: [...]` line, which Obsidian then could not read. Tags now go through
 * `replaceFrontmatterEntry`, and the note's properties and tags come back
 * from the Service's parser rather than one in the app.
 */
import { createExtensionRegistry } from "../src/extensions.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { Note } from "@ascend/shared";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { parseFrontmatter } from "../src/frontmatter.js";

const PORT = 45997;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-tags-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await write("Core/.realm.md", "---\nrealm: Core\nkind: core\n---\n");
  await scanVault(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function read(relative: string): Promise<string> {
  return readFile(path.join(vault, relative), "utf8");
}

const appAuth = createAuthState("tags-token");
const appSession = `ascend_session=${appAuth.sessionSecret}`;

function call(method: string, route: string, body?: unknown): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}${route}`, {
      method,
      headers: { origin: APP_ORIGIN, cookie: appSession, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      config: { environment: "development" as const, vault, portPreferences: [] },
      vault,
      database,
      cacheDirectory: path.join(vault, ".ascend-dev"),
      configDir: path.join(vault, "config"),
      logger: { tail: async () => "" },
      auth: appAuth,
      startedAt: Date.now(),
      appDistDirectory: path.join(vault, "dist"),
      extensions: createExtensionRegistry(),
      getPort: () => PORT,
      stop: async () => {},
    },
  );
}

const NOTE = "Core/Draft.md";
const noteRoute = `/api/notes/${encodeURIComponent(NOTE)}`;
const tagsRoute = `${noteRoute}/tags`;

async function setTags(tags: unknown, baseVersion?: string): Promise<Response> {
  return call("PUT", tagsRoute, { tags, ...(baseVersion === undefined ? {} : { baseVersion }) });
}

function indexedFrontmatter(): Record<string, unknown> {
  const row = database.query("SELECT frontmatter_json FROM notes WHERE path = ?").get(NOTE) as {
    frontmatter_json: string;
  } | null;
  return JSON.parse(row?.frontmatter_json ?? "{}") as Record<string, unknown>;
}

describe("a note read from disk", () => {
  test("carries its properties and tags, parsed by the Service", async () => {
    await write(NOTE, "---\nid: d1\ntags:\n- a\n- '#b'\ncreated: 2026-11-12\nstatus: draft\n---\n# Draft\n");
    const note = (await (await call("GET", noteRoute)).json()) as Note;
    expect(note.tags).toEqual(["a", "b"]);
    expect(note.properties).toEqual({
      id: "d1",
      tags: ["a", "#b"],
      created: "2026-11-12",
      status: "draft",
    });
  });
});

describe("PUT /api/notes/:path/tags", () => {
  test("replaces a block list whole, keeping every other line", async () => {
    await write(NOTE, "---\nid: d1\ntags:\n  - a\n  - b\nstatus: draft\n---\n# Draft\n\nBody\n");
    const response = await setTags(["a", "c"]);
    expect(response.status).toBe(200);
    expect(await read(NOTE)).toBe("---\nid: d1\ntags:\n  - a\n  - c\nstatus: draft\n---\n# Draft\n\nBody\n");
    const note = (await response.json()) as Note;
    expect(note.tags).toEqual(["a", "c"]);
    expect(indexedFrontmatter()).toEqual({ id: "d1", tags: ["a", "c"], status: "draft" });
  });

  test("replaces a compact or flow list without leaving the old items behind", async () => {
    await write(NOTE, "---\ntags:\n- a\n- b\nstatus: draft\n---\nBody\n");
    await setTags(["x"]);
    expect(await read(NOTE)).toBe("---\ntags:\n  - x\nstatus: draft\n---\nBody\n");

    await write(NOTE, "---\ntags: [a, b]\nstatus: draft\n---\nBody\n");
    await setTags(["y"]);
    expect(await read(NOTE)).toBe("---\ntags:\n  - y\nstatus: draft\n---\nBody\n");
  });

  test("gives a note with no tags and no frontmatter its first one", async () => {
    await write(NOTE, "# Draft\n");
    const note = (await (await setTags(["first"])).json()) as Note;
    expect(await read(NOTE)).toBe("---\ntags:\n  - first\n---\n\n# Draft\n");
    expect(note.tags).toEqual(["first"]);
  });

  test("never writes a tag twice, with or without #", async () => {
    await write(NOTE, "# Draft\n");
    const note = (await (await setTags(["#a", "a", " ", "b", "#b"])).json()) as Note;
    expect(note.tags).toEqual(["a", "b"]);
    expect(parseFrontmatter(await read(NOTE)).frontmatter.tags).toEqual(["a", "b"]);
  });

  test("clearing the tags removes the key, and a block left empty", async () => {
    await write(NOTE, "---\nid: d1\ntags: [a]\n---\nBody\n");
    await setTags([]);
    expect(await read(NOTE)).toBe("---\nid: d1\n---\nBody\n");

    await write(NOTE, "---\ntags: [a]\n---\nBody\n");
    await setTags([]);
    expect(await read(NOTE)).toBe("Body\n");
  });

  test("keeps a CRLF note's BOM and line endings", async () => {
    await write(NOTE, "﻿---\r\nid: d1\r\ntags:\r\n- a\r\nstatus: draft\r\n---\r\nBody\r\n");
    await setTags(["b"]);
    expect(await read(NOTE)).toBe("﻿---\r\nid: d1\r\ntags:\r\n  - b\r\nstatus: draft\r\n---\r\nBody\r\n");
  });

  test("refuses a stale base version with a 409 and writes nothing", async () => {
    await write(NOTE, "---\nid: d1\n---\nBody\n");
    const loaded = (await (await call("GET", noteRoute)).json()) as Note;
    const outside = "---\nid: d1\n---\nEdited in Obsidian\n";
    await write(NOTE, outside);

    const response = await setTags(["a"], loaded.version);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("note_conflict");
    expect(await read(NOTE)).toBe(outside);
  });

  test("accepts a current base version", async () => {
    await write(NOTE, "---\nid: d1\n---\nBody\n");
    const loaded = (await (await call("GET", noteRoute)).json()) as Note;
    const response = await setTags(["a"], loaded.version);
    expect(response.status).toBe(200);
  });

  test("refuses tags that are not a list of strings, and a missing note", async () => {
    await write(NOTE, "Body\n");
    expect((await setTags("a")).status).toBe(400);
    expect((await setTags([1])).status).toBe(400);
    await rm(path.join(vault, NOTE));
    expect((await setTags(["a"])).status).toBe(404);
  });

  test("rewrites a `Tags:` key in its own case rather than adding a second key", async () => {
    await write(NOTE, "---\nTags: [a]\nstatus: draft\n---\nBody\n");
    const before = (await (await call("GET", noteRoute)).json()) as Note;
    expect(before.tags).toEqual(["a"]);

    const note = (await (await setTags(["a", "b"])).json()) as Note;
    expect(await read(NOTE)).toBe("---\nTags:\n  - a\n  - b\nstatus: draft\n---\nBody\n");
    expect(note.tags).toEqual(["a", "b"]);
  });
});
