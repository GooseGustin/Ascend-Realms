import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest, isAllowedOrigin } from "../src/api.js";
import { migrateDatabase } from "../src/migrate.js";

const PORT = 45999;
const TOKEN = "3f1c0b64-1f3e-4a2b-9a6f-2c3d4e5f6a7b";
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const HOSTILE_ORIGIN = "https://evil.example";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-api-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
});

afterEach(async () => {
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
    token: TOKEN,
    startedAt: Date.now(),
    appDistDirectory: path.join(vault, "dist"),
    getPort: () => PORT,
    stop: async () => {},
  };
}

function handshake(headers: Record<string, string>): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}/api/handshake`, { method: "POST", headers }),
    context(),
  );
}

describe("origin allowlist", () => {
  test("accepts the app's own origin and the dev server", () => {
    for (const origin of [APP_ORIGIN, `http://localhost:${PORT}`, "http://127.0.0.1:5173"]) {
      expect(isAllowedOrigin(new Request(APP_ORIGIN, { headers: { origin } }), PORT)).toBe(true);
    }
  });

  test("rejects an unknown origin and a request with none", () => {
    expect(
      isAllowedOrigin(new Request(APP_ORIGIN, { headers: { origin: HOSTILE_ORIGIN } }), PORT),
    ).toBe(false);
    expect(isAllowedOrigin(new Request(APP_ORIGIN), PORT)).toBe(false);
  });
});

describe("handshake", () => {
  test("does not hand the token to a hostile origin", async () => {
    const response = await handshake({ origin: HOSTILE_ORIGIN });

    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(TOKEN);
  });

  test("does not set CORS headers for a hostile origin", async () => {
    const response = await handshake({ origin: HOSTILE_ORIGIN });

    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });

  test("issues the token to the app's own origin", async () => {
    const response = await handshake({ origin: APP_ORIGIN });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, token: TOKEN, port: PORT });
  });

  test("issues the token to a client that already holds it", async () => {
    const response = await handshake({ "x-ascend-token": TOKEN });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, token: TOKEN });
  });
});

describe("api routes", () => {
  test("refuse an unauthorised caller", async () => {
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/api/status`, { headers: { origin: HOSTILE_ORIGIN } }),
      context(),
    );

    expect(response.status).toBe(401);
  });

  test("answer a caller holding the token", async () => {
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/api/status`, { headers: { "x-ascend-token": TOKEN } }),
      context(),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, port: PORT, vault });
  });
});
