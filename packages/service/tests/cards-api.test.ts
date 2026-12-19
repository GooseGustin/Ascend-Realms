/**
 * `GET /api/cards`: the route reads the index the Card indexer fills, and only
 * parses and checks its query. The grammar and the index have their own suites
 * (cards.test.ts, cards-index.test.ts).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { IndexedCard } from "@ascend/shared";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";

const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
const PORT = 45996;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-cards-api-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await write("Studying/.realm.md", "---\nrealm: Studying\nkind: realm\n---\n");
  await write("Studying/Anatomy/Upper limb.md", "# Upper limb\nThe {{c1::axillary}} nerve ^a1b2c3\n");
  await write("Studying/Physiology.md", "heart ::: pump\n");
  await scanVault(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

function get(route: string): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}${route}`, {
      method: "GET",
      headers: { origin: APP_ORIGIN, cookie: APP_SESSION },
    }),
    {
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
    },
  );
}

async function cards(route: string): Promise<IndexedCard[]> {
  const response = await get(route);
  expect(response.status).toBe(200);
  return ((await response.json()) as { cards: IndexedCard[] }).cards;
}

test("returns every Card in the Realm with its place, identity, faces and headings", async () => {
  // Each Card also carries its schedule, which reviews.test.ts covers.
  const listed = (await cards("/api/cards?realm=Studying")) as Array<IndexedCard & Record<string, unknown>>;
  expect(listed.map(({ state: _state, due: _due, intervals: _intervals, ...card }) => card)).toEqual([
    {
      path: "Studying/Anatomy/Upper limb.md",
      line: 2,
      text: "The {{c1::axillary}} nerve ^a1b2c3",
      blockId: "a1b2c3",
      side: "c1",
      front: "The [...] nerve",
      back: "The axillary nerve",
      headings: ["Upper limb"],
    },
    { path: "Studying/Physiology.md", line: 1, text: "heart ::: pump", blockId: undefined, side: "fwd", front: "heart", back: "pump", headings: [] },
    { path: "Studying/Physiology.md", line: 1, text: "heart ::: pump", blockId: undefined, side: "rev", front: "pump", back: "heart", headings: [] },
  ]);
});

test("`source` narrows to a folder or to one note", async () => {
  const folder = await cards(`/api/cards?realm=Studying&source=${encodeURIComponent("Studying/Anatomy/")}`);
  expect(folder.map((card) => card.path)).toEqual(["Studying/Anatomy/Upper limb.md"]);

  const note = await cards("/api/cards?realm=Studying&source=Studying/Physiology.md");
  expect(note.map((card) => card.side)).toEqual(["fwd", "rev"]);
});

test("a folder `source` without its trailing `/` is still the folder", async () => {
  const folder = await cards("/api/cards?realm=Studying&source=Studying/Anatomy");
  expect(folder.map((card) => card.path)).toEqual(["Studying/Anatomy/Upper limb.md"]);
});

test("a folder name is not mistaken for a prefix of a longer one", async () => {
  await write("Studying/Anatomy II/Lower limb.md", "femur :: thigh bone\n");
  await scanVault(database, vault);
  const folder = await cards("/api/cards?realm=Studying&source=Studying/Anatomy");
  expect(folder.map((card) => card.path)).toEqual(["Studying/Anatomy/Upper limb.md"]);
});

test("a source naming no note and no folder is refused rather than answered empty", async () => {
  expect((await get("/api/cards?realm=Studying&source=Studying/Biology")).status).toBe(400);
  expect((await get("/api/cards?realm=Studying&source=Studying/Biology/")).status).toBe(400);
  expect((await get("/api/cards?realm=Studying&source=Studying/Missing.md")).status).toBe(400);
});

test("a folder that exists but holds no notes yet answers empty, not refused", async () => {
  await mkdir(path.join(vault, "Studying", "Biology"), { recursive: true });
  expect(await cards("/api/cards?realm=Studying&source=Studying/Biology/")).toEqual([]);
  expect(await cards("/api/cards?realm=Studying&source=Studying/Biology")).toEqual([]);
});

test("a source that walks out of the Realm or into a hidden folder is refused", async () => {
  await mkdir(path.join(vault, "Studying", ".hidden"), { recursive: true });
  for (const source of ["Studying/../Core/", "Studying/.hidden/", "Studying/.realm.md"]) {
    expect((await get(`/api/cards?realm=Studying&source=${encodeURIComponent(source)}`)).status).toBe(400);
  }
});

test("a note with no Cards answers empty, not refused", async () => {
  await write("Studying/Plain.md", "Just prose.\n");
  await scanVault(database, vault);
  expect(await cards("/api/cards?realm=Studying&source=Studying/Plain.md")).toEqual([]);
});

test("a Realm is required", async () => {
  expect((await get("/api/cards")).status).toBe(400);
});

test("a source outside the Realm is refused rather than answered empty", async () => {
  expect((await get("/api/cards?realm=Studying&source=Coding/")).status).toBe(400);
  expect((await get("/api/cards?realm=Studying&source=Studying")).status).toBe(400);
});
