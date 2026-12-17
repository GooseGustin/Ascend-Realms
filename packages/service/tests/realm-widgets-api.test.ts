/**
 * `PUT /api/realm/widgets`: the route only parses the body and hands it to
 * `setRealmWidgetsAndIndex`, whose rules have their own suite
 * (realm-widgets.test.ts). This checks the seam: a 200 with the Realm, and a
 * 400 that carries its reason.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { Realm } from "@ascend/shared";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";

const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
const PORT = 45997;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-widgets-api-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await mkdir(path.join(vault, "Studying", "Anatomy"), { recursive: true });
  await writeFile(path.join(vault, "Studying", ".realm.md"), "---\nrealm: Studying\nkind: realm\n---\n");
  await writeFile(path.join(vault, "Studying", "Anatomy", "Arm.md"), "# Arm\n");
  await scanVault(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

function put(body: unknown): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}/api/realm/widgets`, {
      method: "PUT",
      headers: { origin: APP_ORIGIN, cookie: APP_SESSION, "content-type": "application/json" },
      body: JSON.stringify(body),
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

test("writes the Layout and answers with the reindexed Realm", async () => {
  const widgets = [
    { id: "flashcards", span: "half" },
    { id: "flashcards", key: "anatomy", title: "Anatomy", span: "half", source: "Studying/Anatomy/" },
  ];
  const response = await put({ realm: "Studying", widgets });
  expect(response.status).toBe(200);
  expect(((await response.json()) as Realm).config.widgets).toEqual(widgets);
  expect(await readFile(path.join(vault, "Studying", ".realm.md"), "utf8")).toContain("key: anatomy");
});

test("answers a duplicate key, an unknown span or an outside source with a 400 and its reason", async () => {
  const cases: Array<[unknown[], RegExp]> = [
    [[{ id: "flashcards" }, { id: "flashcards" }], /share the key "flashcards"/],
    [[{ id: "notes", span: "wide" }], /"wide" is not a span/],
    [[{ id: "flashcards", source: "Core/Inbox.md" }], /must lie inside Studying\//],
  ];
  for (const [widgets, reason] of cases) {
    const response = await put({ realm: "Studying", widgets });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("invalid_widgets");
    expect(body.message).toMatch(reason);
  }
});
