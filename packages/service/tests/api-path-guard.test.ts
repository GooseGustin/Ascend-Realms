/**
 * Every route that takes a path from a request, driven with paths that try to
 * leave the vault or reach a dot-folder inside it. Each must be refused and
 * leave both the outside world and the vault's own machinery untouched, while
 * the ordinary save, rename, move, trash and restore still work.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";

// The app tab calls with its own origin and the session cookie it was handed.
const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
import { createExtensionRegistry } from "../src/extensions.js";
import { scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";

const PORT = 45996;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const SECRET = "- [ ] outside task\n";
const GIT_CONFIG = "[core]\n\tbare = false\n";

let root: string;
let vault: string;
let outside: string;
let cacheDirectory: string;
let database: Database;
let linked = false;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-path-guard-"));
  vault = path.join(root, "vault");
  outside = path.join(root, "outside");
  cacheDirectory = path.join(vault, ".ascend-dev");
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "secret.md"), SECRET, "utf8");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await mkdir(path.join(vault, ".git"), { recursive: true });
  await writeFile(path.join(vault, ".git", "config"), GIT_CONFIG, "utf8");
  // A junction needs no privilege on Windows; elsewhere a directory symlink
  // is ordinary. If the OS refuses anyway, the link vectors are skipped.
  try {
    await symlink(outside, path.join(vault, "Core", "link"), process.platform === "win32" ? "junction" : "dir");
    linked = true;
  } catch {
    linked = false;
  }
  await scanVault(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

function call(method: string, route: string, body?: unknown): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}${route}`, {
      method,
      headers: { origin: APP_ORIGIN, cookie: APP_SESSION, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      config: { environment: "development" as const, vault, portPreferences: [] },
      vault,
      database,
      cacheDirectory,
      configDir: path.join(root, "config"),
      logger: { tail: async () => "" },
      auth: APP_AUTH,
      startedAt: Date.now(),
      appDistDirectory: path.join(root, "dist"),
      extensions: createExtensionRegistry(),
      getPort: () => PORT,
      stop: async () => {},
    },
  );
}

/** Paths that name a note outside the vault. */
function escapingNotes(): string[] {
  const absolute = path.join(outside, "secret.md").replace(/\\/g, "/");
  return [
    "../outside/secret.md",
    "Core/Daily/../../../outside/secret.md",
    "..\\outside\\secret.md",
    "Core\\..\\..\\outside\\secret.md",
    absolute,
    "C:/outside/secret.md",
    "C:..\\outside\\secret.md",
    ...(linked ? ["Core/link/secret.md"] : []),
  ];
}

/** Paths that name something in the vault's own machinery. */
const DOT_PATHS = [
  ".git/config",
  ".GIT/config",
  ".Git/CONFIG",
  "Core/Daily/../../.git/config",
  ".ascend-dev/notes.md",
  ".ASCEND-DEV/notes.md",
  ".obsidian/workspace.md",
];

/** Folder paths outside the vault or in a dot-folder, for move and copy destinations. */
function escapingFolders(): string[] {
  return [
    "../outside",
    "..",
    "..\\outside",
    outside.replace(/\\/g, "/"),
    ".git",
    ".GIT",
    ".ascend-dev",
    ...(linked ? ["Core/link"] : []),
  ];
}

async function expectUntouched(): Promise<void> {
  expect(await readFile(path.join(outside, "secret.md"), "utf8")).toBe(SECRET);
  expect((await readdir(outside)).sort()).toEqual(["secret.md"]);
  expect((await readdir(root)).sort()).toEqual(["outside", "vault"]);
  expect(await readFile(path.join(vault, ".git", "config"), "utf8")).toBe(GIT_CONFIG);
  expect(await readdir(path.join(vault, ".git"))).toEqual(["config"]);
}

async function expectRefused(response: Response): Promise<void> {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(await response.text()).not.toContain("outside task");
}

const encoded = (value: string) => `/api/notes/${encodeURIComponent(value)}`;

// ------------------------------------------------------------------ notes

test("reading a note refuses paths outside the vault and in dot-folders", async () => {
  for (const vector of [...escapingNotes(), ...DOT_PATHS]) {
    await expectRefused(await call("GET", encoded(vector)));
  }
});

test("saving a note refuses paths outside the vault and in dot-folders", async () => {
  for (const vector of [...escapingNotes(), ...DOT_PATHS]) {
    await expectRefused(await call("PUT", encoded(vector), { content: "overwritten\n" }));
  }
  await expectUntouched();
});

test("saving refuses a double-encoded traversal and a non-Markdown file", async () => {
  const doubly = `/api/notes/${encodeURIComponent(encodeURIComponent("../outside/x.md"))}`;
  await expectRefused(await call("PUT", doubly, { content: "x\n" }));
  await expectRefused(await call("PUT", encoded("Core/script.js"), { content: "x\n" }));
  await expect(stat(path.join(vault, "Core", "script.js"))).rejects.toThrow();
  await expectUntouched();
});

test("deleting a note refuses paths outside the vault and in dot-folders", async () => {
  for (const vector of [...escapingNotes(), ...DOT_PATHS]) {
    await expectRefused(await call("DELETE", encoded(vector)));
  }
  await expectUntouched();
});

test("creating a note refuses paths and Realms outside the vault", async () => {
  for (const vector of [...escapingNotes().map((v) => v.replace(/secret/, "fresh")), ...DOT_PATHS]) {
    await expectRefused(await call("POST", "/api/notes", { path: vector, content: "x\n" }));
  }
  for (const realm of ["..", "../outside", ".git"]) {
    await expectRefused(await call("POST", "/api/notes", { realm, title: "Fresh", content: "x\n" }));
  }
  await expectUntouched();
});

test("the Daily Note exception is decided on the resolved path", async () => {
  // A Daily Note carries no identity frontmatter; a path that only starts like
  // one must not borrow that exception to write a body verbatim elsewhere.
  await expectRefused(
    await call("PUT", encoded("Core/Daily/../../.git/config"), { content: "[x]\n" }),
  );
  const daily = await call("PUT", encoded("Core/Daily/2026-01-01.md"), { content: "# 2026-01-01\n" });
  expect(daily.status).toBe(200);
  expect(await readFile(path.join(vault, "Core", "Daily", "2026-01-01.md"), "utf8")).toBe(
    "# 2026-01-01\n",
  );
  await expectUntouched();
});

// ------------------------------------------------------------------ tasks

test("task routes refuse paths outside the vault", async () => {
  for (const vector of escapingNotes()) {
    await expectRefused(await call("PATCH", "/api/tasks", { path: vector, line: 1, done: true }));
    await expectRefused(await call("DELETE", "/api/tasks", { path: vector, line: 1 }));
    await expectRefused(await call("POST", "/api/yesterday/defer", { path: vector, line: 1 }));
    await expectRefused(await call("POST", "/api/yesterday/carry", { path: vector, line: 1 }));
    await expectRefused(await call("POST", "/api/daily/commit", { path: vector, line: 1 }));
    await expectRefused(await call("POST", "/api/tasks", { path: vector, text: "x" }));
  }
  await expectUntouched();
});

// ------------------------------------------------------------------ projects and Realms

test("creating a project refuses Realm and project names that walk or hide", async () => {
  for (const realm of ["..", ".", ".git", ".GIT", "../outside", "..\\outside", "Nowhere"]) {
    await expectRefused(await call("POST", "/api/projects", { realm, name: "Plan" }));
  }
  for (const name of ["..", ".", ".hidden", "../escape", "..\\escape"]) {
    await expectRefused(await call("POST", "/api/projects", { realm: "Core", name }));
  }
  if (linked) {
    // A Realm whose folder is a link out of the vault is not a Realm.
    await writeFile(path.join(outside, ".realm.md"), "---\nrealm: x\n---\n", "utf8");
    await expectRefused(await call("POST", "/api/projects", { realm: "Core/link", name: "Plan" }));
    await rm(path.join(outside, ".realm.md"));
  }
  expect(await readdir(path.join(vault, "Core", "Projects"))).toEqual([]);
  await expectUntouched();
});

test("creating a project in an existing Realm still works", async () => {
  const response = await call("POST", "/api/projects", { realm: "Core", name: "Launch" });
  expect(response.status).toBe(200);
  expect((await stat(path.join(vault, "Core", "Projects", "Launch", "index.md"))).isFile()).toBe(true);
});

test("creating a Realm refuses . and .. and dot names", async () => {
  const before = (await readdir(vault)).sort();
  for (const name of ["..", ".", ".git", ".obsidian"]) {
    await expectRefused(await call("POST", "/api/realm", { name }));
  }
  expect((await readdir(vault)).sort()).toEqual(before);
  await expectUntouched();
});

// ------------------------------------------------------------------ move, copy, rename

test("moving and copying refuse sources outside the vault and in dot-folders", async () => {
  for (const route of ["/api/move", "/api/copy"]) {
    for (const source of [...escapingNotes(), ...DOT_PATHS, "../outside"]) {
      await expectRefused(await call("POST", route, { source, destination: "Core" }));
    }
  }
  await expectUntouched();
  await expect(stat(path.join(vault, "Core", "secret.md"))).rejects.toThrow();
  await expect(stat(path.join(vault, "Core", "config"))).rejects.toThrow();
});

test("moving and copying refuse destinations outside the vault and in dot-folders", async () => {
  for (const route of ["/api/move", "/api/copy"]) {
    for (const destination of escapingFolders()) {
      await expectRefused(await call("POST", route, { source: "Core/Goals.md", destination }));
    }
  }
  await expectUntouched();
  expect((await stat(path.join(vault, "Core", "Goals.md"))).isFile()).toBe(true);
});

test("renaming refuses sources outside the vault and names that walk", async () => {
  for (const source of [...escapingNotes(), ...DOT_PATHS]) {
    await expectRefused(await call("POST", "/api/rename", { source, newName: "renamed" }));
  }
  for (const newName of ["..", "../escape", "..\\escape", ".git", "C:escape"]) {
    await expectRefused(await call("POST", "/api/rename", { source: "Core/Goals.md", newName }));
  }
  await expectUntouched();
  expect((await stat(path.join(vault, "Core", "Goals.md"))).isFile()).toBe(true);
});

// ------------------------------------------------------------------ trash

test("restoring refuses an entry id that walks", async () => {
  for (const id of ["..", ".", "../..", "..\\..", "../../outside", "a/b", "C:x"]) {
    await expectRefused(await call("POST", "/api/trash/restore", { id }));
  }
  await expectUntouched();
});

test("restoring refuses a manifest whose original path leaves the vault", async () => {
  for (const [id, originalPath] of [
    ["planted-1", "../outside/planted.md"],
    ["planted-2", ".git/hooks/planted.md"],
    ["planted-3", "C:/outside/planted.md"],
    ["planted-4", "..\\outside\\planted.md"],
  ] as const) {
    const entry = path.join(cacheDirectory, "trash", id);
    await mkdir(entry, { recursive: true });
    await writeFile(path.join(entry, "content"), "planted\n", "utf8");
    await writeFile(
      path.join(entry, "manifest.json"),
      JSON.stringify({ id, originalPath, deletedAt: new Date().toISOString(), kind: "note", contentPath: "content" }),
      "utf8",
    );
    const response = await call("POST", "/api/trash/restore", { id });
    const body = (await response.json()) as { ok?: boolean };
    expect(body.ok).not.toBe(true);
    expect((await stat(path.join(entry, "content"))).isFile()).toBe(true);
  }
  await expectUntouched();
});

test("restoring refuses a manifest whose content path leaves its entry", async () => {
  const entry = path.join(cacheDirectory, "trash", "planted-content");
  await mkdir(entry, { recursive: true });
  await writeFile(
    path.join(entry, "manifest.json"),
    JSON.stringify({
      id: "planted-content",
      originalPath: "Core/Restored.md",
      deletedAt: new Date().toISOString(),
      kind: "note",
      contentPath: "../../../../outside/secret.md",
    }),
    "utf8",
  );
  const response = await call("POST", "/api/trash/restore", { id: "planted-content" });
  expect(((await response.json()) as { ok?: boolean }).ok).not.toBe(true);
  await expect(stat(path.join(vault, "Core", "Restored.md"))).rejects.toThrow();
  await expectUntouched();
});

test("the trash list leaves out entries whose manifest names another id", async () => {
  const entry = path.join(cacheDirectory, "trash", "honest-id");
  await mkdir(entry, { recursive: true });
  await writeFile(path.join(entry, "content"), "x\n", "utf8");
  await writeFile(
    path.join(entry, "manifest.json"),
    JSON.stringify({ id: "../..", originalPath: "Core/x.md", deletedAt: new Date().toISOString(), kind: "note", contentPath: "content" }),
    "utf8",
  );
  const listed = (await (await call("GET", "/api/trash")).json()) as Array<{ id: string }>;
  expect(listed.map((item) => item.id)).not.toContain("../..");
});

// ------------------------------------------------------------------ the ordinary paths still work

test("save, rename, move, trash and restore still work on ordinary notes", async () => {
  const saved = await call("PUT", encoded("Core/Draft.md"), { content: "# Draft\n" });
  expect(saved.status).toBe(200);

  await mkdir(path.join(vault, "Core", "Archive"), { recursive: true });
  const renamed = await call("POST", "/api/rename", { source: "Core/Draft.md", newName: "Essay" });
  expect(renamed.status).toBe(200);
  expect(((await renamed.json()) as { to: string }).to).toBe("Core/Essay.md");

  const moved = await call("POST", "/api/move", { source: "Core/Essay.md", destination: "Core/Archive" });
  expect(moved.status).toBe(200);
  expect(((await moved.json()) as { to: string }).to).toBe("Core/Archive/Essay.md");

  const deleted = await call("DELETE", encoded("Core/Archive/Essay.md"));
  expect(deleted.status).toBe(200);
  await expect(stat(path.join(vault, "Core", "Archive", "Essay.md"))).rejects.toThrow();

  const listed = (await (await call("GET", "/api/trash")).json()) as Array<{ id: string; originalPath: string }>;
  const entry = listed.find((item) => item.originalPath === "Core/Archive/Essay.md");
  expect(entry).toBeDefined();
  const restored = await call("POST", "/api/trash/restore", { id: entry?.id });
  expect(((await restored.json()) as { ok: boolean }).ok).toBe(true);
  expect(await readFile(path.join(vault, "Core", "Archive", "Essay.md"), "utf8")).toContain("# Draft");
});

test("a folder can still be moved to the vault root", async () => {
  await mkdir(path.join(vault, "Core", "Loose"), { recursive: true });
  await writeFile(path.join(vault, "Core", "Loose", "a.md"), "# A\n", "utf8");
  const moved = await call("POST", "/api/move", { source: "Core/Loose", destination: "" });
  expect(moved.status).toBe(200);
  expect((await stat(path.join(vault, "Loose", "a.md"))).isFile()).toBe(true);
});
