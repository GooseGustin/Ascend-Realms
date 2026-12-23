/**
 * Guards on routes that write, each of which once let a request do more than
 * it asked: overwrite a note on create, land a task in a Realm that does not
 * exist, or leave the index pointing at a path a rename had just vacated.
 */
import { createExtensionRegistry } from "../src/extensions.js";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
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

const PORT = 45997;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-guards-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await scanVault(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

function call(method: string, route: string, body?: unknown, logged?: string[]): Promise<Response> {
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
      cacheDirectory: path.join(vault, ".ascend-dev"),
      configDir: path.join(vault, "config"),
      logger: {
        tail: async () => "",
        log: async (_level, message) => {
          logged?.push(message);
        },
      },
      auth: APP_AUTH,
      startedAt: Date.now(),
      appDistDirectory: path.join(vault, "dist"),
      extensions: createExtensionRegistry(),
      getPort: () => PORT,
      stop: async () => {},
    },
  );
}

test("creating a note at a taken path is refused and the original survives", async () => {
  const first = await call("POST", "/api/notes", {
    path: "Core/Plan.md",
    content: "Original\n",
  });
  expect(first.status).toBe(200);

  const second = await call("POST", "/api/notes", {
    path: "Core/Plan.md",
    content: "Replacement\n",
  });
  expect(second.status).toBe(409);
  expect(await readFile(path.join(vault, "Core", "Plan.md"), "utf8")).toContain("Original");
});

test("a task bound for a Realm that does not exist is refused, and no folder appears", async () => {
  const response = await call("POST", "/api/tasks?realm=Core", {
    path: "Nowhere/Tasks.md",
    text: "Lost task",
  });
  expect(response.status).toBe(400);
  expect(await stat(path.join(vault, "Nowhere")).catch(() => undefined)).toBeUndefined();
});

test("a task bound for another existing Realm is accepted", async () => {
  await call("POST", "/api/realm", { name: "Writing", purpose: "Draft" });
  const response = await call("POST", "/api/tasks?realm=Core", {
    path: "Writing/Tasks.md",
    text: "Outline chapter one",
  });
  expect(response.status).toBe(200);
});

test("a rename leaves search pointing at the new path", async () => {
  await call("POST", "/api/notes", { path: "Core/Draft.md", content: "zephyrine notes\n" });

  const renamed = await call("POST", "/api/rename", { source: "Core/Draft.md", newName: "Final" });
  expect(renamed.status).toBe(200);

  const { results } = (await (await call("GET", "/api/search?q=zephyrine")).json()) as {
    results: { path: string }[];
  };
  expect(results.map((result) => result.path)).toEqual(["Core/Final.md"]);
});

test("a rename to a dot-name or a parent path is refused", async () => {
  await call("POST", "/api/notes", { path: "Core/Keep.md", content: "k\n" });
  for (const newName of ["..", ".hidden", "../Escape"]) {
    const response = await call("POST", "/api/rename", { source: "Core/Keep.md", newName });
    expect(response.status).toBe(400);
  }
  expect(await readFile(path.join(vault, "Core", "Keep.md"), "utf8")).toContain("k");
});

test("a refused rename returns a message and code without a stack, and logs the stack", async () => {
  const logged: string[] = [];
  const response = await call("POST", "/api/rename", { source: "Core", newName: "Elsewhere" }, logged);
  expect(response.status).toBe(400);
  const text = await response.text();
  const body = JSON.parse(text) as { code: string; message: string };
  expect(body.code).toBe("error");
  expect(body.message.length).toBeGreaterThan(0);
  expect(body).not.toHaveProperty("details");
  expect(text).not.toMatch(/\n\s+at |stack/i);
  // The stack is not lost: it goes to the Service log.
  expect(logged.some((line) => line.includes("/api/rename") && /\n\s+at /.test(line))).toBe(true);
});
