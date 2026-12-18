/**
 * `listRealmFolders` and `GET /api/realm/folders`: the folders the Layout
 * editor's source picker offers. The app's file list only implies folders
 * that hold a note, and an empty folder is a valid widget source, so the
 * picker asks the Service for the folders themselves.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";
import { listRealmFolders, resolveRealmSource } from "../src/widgets.js";

const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
const PORT = 45998;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-realm-folders-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await mkdir(path.join(vault, "Studying", "Anatomy", "Arm"), { recursive: true });
  await mkdir(path.join(vault, "Studying", "Empty"), { recursive: true });
  await mkdir(path.join(vault, "Studying", ".hidden"), { recursive: true });
  await mkdir(path.join(vault, "Writing", "Drafts"), { recursive: true });
  await writeFile(path.join(vault, "Studying", ".realm.md"), "---\nrealm: Studying\nkind: realm\n---\n");
  await writeFile(path.join(vault, "Studying", "Anatomy", "Arm.md"), "# Arm\n");
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

function get(query: string): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}/api/realm/folders${query}`, {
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

test("lists every folder inside the Realm, empty ones included, hidden ones not", async () => {
  expect(await listRealmFolders(vault, "Studying")).toEqual([
    "Studying/Anatomy/",
    "Studying/Anatomy/Arm/",
    "Studying/Empty/",
  ]);
});

test("every folder it lists is a source a Layout save accepts", async () => {
  for (const folder of await listRealmFolders(vault, "Studying")) {
    expect(await resolveRealmSource(vault, "Studying", folder)).toBe(folder);
  }
});

test("does not follow a link or junction out of the Realm, nor loop on one back into it", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "ascend-outside-"));
  try {
    await mkdir(path.join(outside, "Secret"), { recursive: true });
    // A junction on Windows, which needs no privilege; a plain directory link elsewhere.
    const kind = process.platform === "win32" ? "junction" : "dir";
    await symlink(outside, path.join(vault, "Studying", "Away"), kind);
    await symlink(path.join(vault, "Studying"), path.join(vault, "Studying", "Anatomy", "Loop"), kind);
    const folders = await listRealmFolders(vault, "Studying");
    expect(folders).toEqual(["Studying/Anatomy/", "Studying/Anatomy/Arm/", "Studying/Empty/"]);
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test("refuses a Realm name that walks out of the vault or into a hidden folder", async () => {
  await expect(listRealmFolders(vault, "../outside")).rejects.toThrow();
  await expect(listRealmFolders(vault, "Studying/../Writing")).rejects.toThrow();
  await expect(listRealmFolders(vault, ".ascend-dev")).rejects.toThrow();
});

test("the route answers the folders, and a 400 without a realm or for a bad one", async () => {
  const ok = await get("?realm=Studying");
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as { folders: string[] }).folders).toContain("Studying/Empty/");

  expect((await get("")).status).toBe(400);
  expect((await get("?realm=..%2Foutside")).status).toBe(400);
  expect((await get("?realm=Nowhere")).status).toBe(400);
});
