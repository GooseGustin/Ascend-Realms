/**
 * `GET /api/cards/stats` (issue #76): the counts the Flashcards summary shows.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { CardStats } from "@ascend/shared";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { reviewCard } from "../src/reviews.js";
import { bootstrapVault } from "../src/vault.js";

const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
const PORT = 45995;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const DAY = 24 * 60 * 60 * 1000;

let vault: string;
let database: Database;

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function get(route: string): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}${route}`, { headers: { origin: APP_ORIGIN, cookie: APP_SESSION } }),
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

async function stats(route = "/api/cards/stats?realm=Studying"): Promise<CardStats> {
  const response = await get(route);
  expect(response.status).toBe(200);
  return (await response.json()) as CardStats;
}

const reviewAt = (at: number, path: string, text: string, grade: string) =>
  reviewCard({ vault, database, now: () => at }, { path, side: "fwd", text, grade });

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-card-stats-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await write("Studying/.realm.md", "---\nrealm: Studying\nkind: realm\n---\n");
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

describe("card stats", () => {
  test("an untouched deck is all new, with no retention to report", async () => {
    await write("Studying/A.md", "a :: 1\nb :: 2\n");
    await scanVault(database, vault);
    expect(await stats()).toEqual({ due: 0, new: 2, tomorrow: 0, reviews: 0, retention: undefined });
  });

  test("retention is the share of the last 30 days' reviews not graded again", async () => {
    await write("Studying/A.md", "a :: 1\nb :: 2\nc :: 3\nd :: 4\ne :: 5\n");
    await scanVault(database, vault);
    const now = Date.now();
    await reviewAt(now - 40 * DAY, "Studying/A.md", "e :: 5", "again"); // too old to count
    await reviewAt(now - 3 * DAY, "Studying/A.md", "a :: 1", "good");
    await reviewAt(now - 2 * DAY, "Studying/A.md", "b :: 2", "again");
    await reviewAt(now - 2 * DAY, "Studying/A.md", "c :: 3", "easy");
    await reviewAt(now - 1 * DAY, "Studying/A.md", "d :: 4", "hard");
    const result = await stats();
    expect(result.reviews).toBe(4);
    expect(result.retention).toBeCloseTo(0.75);
  });

  test("due counts learning and review Cards, tomorrow the ones due next day", async () => {
    await write("Studying/A.md", "old :: x\nlearn :: y\nfresh :: z\n");
    await scanVault(database, vault);
    const now = Date.now();
    await reviewAt(now - 30 * DAY, "Studying/A.md", "old :: x", "easy");
    await reviewAt(now - 2 * 60_000, "Studying/A.md", "learn :: y", "again");
    const result = await stats();
    expect(result).toMatchObject({ due: 2, new: 1 });
    // The first Card's interval is months out, so none is due tomorrow.
    expect(result.tomorrow).toBe(0);
  });

  test("source narrows the counts and a source outside the Realm is a 400", async () => {
    await write("Studying/A.md", "a :: 1\n");
    await write("Studying/Sub/B.md", "b :: 2\nc :: 3\n");
    await scanVault(database, vault);
    const narrowed = await stats(`/api/cards/stats?realm=Studying&source=${encodeURIComponent("Studying/Sub/")}`);
    expect(narrowed.new).toBe(2);
    expect((await get("/api/cards/stats?realm=Studying&source=Core/")).status).toBe(400);
    expect((await get("/api/cards/stats")).status).toBe(400);
  });
});
