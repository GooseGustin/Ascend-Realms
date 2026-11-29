/**
 * The Stage 1 loop, end to end, through the HTTP API against a real temp vault:
 * Realm → note → task → Daily commit → completion, then both files on disk.
 *
 * Every unit already has its own suite. This one exists because the loop is
 * where the units meet — a completion that is right in `tasks.ts` and wrong by
 * the time it reaches the Daily copy is exactly the failure the predecessor
 * shipped. The assertions read the files, not the index, because the note is
 * truth and the index is only a cache of it.
 */
import { createExtensionRegistry } from "../src/extensions.js";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";

// The app tab calls with its own origin and the session cookie it was handed.
const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
import { scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";

const PORT = 45998;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeAll(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-e2e-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await scanVault(database, vault);
});

afterAll(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

function context() {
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

/** Calls a route the way the app tab does: same-origin, JSON in and out. */
async function call<T>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await handleRequest(
    new Request(`${APP_ORIGIN}${route}`, {
      method,
      headers: { origin: APP_ORIGIN, cookie: APP_SESSION, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    context(),
  );
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} → ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

/** Today in the user's local time, the same rule the Daily Note uses. */
function localDate(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

interface TaskRow {
  path: string;
  line: number;
  text: string;
  done: boolean;
  blockId: string | undefined;
}

describe("the Stage 1 loop", () => {
  const today = localDate();
  let notePath = "";
  let taskPath = "";
  let committed: TaskRow | undefined;

  test("creates a Realm", async () => {
    const realm = await call<{ name: string; path: string }>("POST", "/api/realm", {
      name: "Coding",
      purpose: "Ship Ascend",
    });
    expect(realm.name).toBe("Coding");

    const { realms } = await call<{ realms: { name: string }[] }>("GET", "/api/realms");
    expect(realms.map((entry) => entry.name)).toContain("Coding");
  });

  test("creates a note and a project in it", async () => {
    const note = await call<{ path: string; id: string | undefined }>("POST", "/api/notes", {
      realm: "Coding",
      title: "Launch plan",
      content: "The plan for launch.\n",
    });
    notePath = note.path;
    expect(note.id).toMatch(/^[0-9a-f-]{36}$/);

    await call("POST", "/api/projects", { realm: "Coding", name: "Website" });
    const { projects } = await call<{ projects: { name: string }[] }>(
      "GET",
      "/api/projects?realm=Coding",
    );
    expect(projects.map((project) => project.name)).toContain("Website");
  });

  test("finds the note by search", async () => {
    const { results } = await call<{ results: { path: string }[] }>(
      "GET",
      `/api/search?q=${encodeURIComponent("launch")}`,
    );
    expect(results.map((result) => result.path)).toContain(notePath);
  });

  test("adds a task and commits it to today's Daily Note", async () => {
    // The Task Widget writes into exactly one destination; a Realm's Tasks.md is the default.
    const created = await call<TaskRow>("POST", "/api/tasks?realm=Coding", {
      path: "Coding/Tasks.md",
      text: "Write the launch email",
    });
    taskPath = created.path;
    expect(created.done).toBe(false);

    const { path: dailyPath } = await call<{ path: string }>("POST", "/api/daily/commit", {
      path: created.path,
      line: created.line,
      ...(created.blockId ? { blockId: created.blockId } : {}),
      date: today,
    });
    expect(dailyPath).toContain(today);

    const daily = await readFile(path.join(vault, dailyPath), "utf8");
    expect(daily).toContain("Write the launch email");

    const { tasks } = await call<{ tasks: TaskRow[] }>("GET", "/api/tasks?realm=Coding");
    committed = tasks.find((task) => task.text.includes("Write the launch email"));
    expect(committed?.blockId).toBeTruthy();
  });

  test("completes it, and both files say so", async () => {
    if (!committed) throw new Error("the commit step did not leave a task to complete");

    await call("PATCH", "/api/tasks", {
      path: committed.path,
      line: committed.line,
      ...(committed.blockId ? { blockId: committed.blockId } : {}),
      done: true,
    });

    const source = await readFile(path.join(vault, taskPath), "utf8");
    const daily = await readFile(path.join(vault, "Core", "Daily", `${today}.md`), "utf8");
    const blockId = committed.blockId ?? "";

    for (const text of [source, daily]) {
      const line = text.split("\n").find((entry) => entry.includes(`^${blockId}`));
      expect(line).toBeDefined();
      expect(line).toMatch(/^\s*- \[x\] /);
    }
  });

  test("survives a cache rebuild with the same answer", async () => {
    await call("POST", "/api/reset-cache");
    const { tasks } = await call<{ tasks: TaskRow[] }>("GET", "/api/tasks?realm=Coding");
    const again = tasks.find((task) => task.text.includes("Write the launch email"));
    // A completed task leaves the pool or comes back marked done — never open again.
    expect(again?.done ?? true).toBe(true);
  });
});
