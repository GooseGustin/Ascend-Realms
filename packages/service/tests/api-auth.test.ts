import { createExtensionRegistry } from "../src/extensions.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest, isAllowedOrigin } from "../src/api.js";
import { type AuthState, createAuthState, issueHandshakeToken } from "../src/auth.js";
import { migrateDatabase } from "../src/migrate.js";

const PORT = 45999;
const TOKEN = "3f1c0b64-1f3e-4a2b-9a6f-2c3d4e5f6a7b";
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const HOSTILE_ORIGIN = "https://evil.example";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;
let auth: AuthState;

beforeEach(async () => {
  auth = createAuthState(TOKEN);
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
    auth,
    startedAt: Date.now(),
    appDistDirectory: path.join(vault, "dist"),
    extensions: createExtensionRegistry(),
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

function status(headers: Record<string, string>): Promise<Response> {
  return handleRequest(new Request(`${APP_ORIGIN}/api/status`, { headers }), context());
}

function cookieFrom(response: Response): string {
  const header = response.headers.get("set-cookie") ?? "";
  return header.split(";")[0] ?? "";
}

describe("origin allowlist", () => {
  test("accepts the app's own origin and the dev server", () => {
    for (const origin of [APP_ORIGIN, `http://localhost:${PORT}`]) {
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

  test("does not let a hostile origin spend a valid handshake token", async () => {
    const oneTime = issueHandshakeToken(auth);
    const response = await handshake({ origin: HOSTILE_ORIGIN, "x-ascend-token": oneTime });

    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect((await handshake({ "x-ascend-token": oneTime })).status).toBe(200);
  });

  test("gives the app's own origin a session cookie and no credential in the body", async () => {
    const response = await handshake({ origin: APP_ORIGIN });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ ok: true, port: PORT });
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain(auth.sessionSecret);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(cookieFrom(response)).toBe(`ascend_session=${auth.sessionSecret}`);
  });

  test("keeps the session cookie separate from the CLI credential", async () => {
    expect(auth.sessionSecret).not.toBe(TOKEN);
    const response = await status({ cookie: `ascend_session=${TOKEN}` });

    expect(response.status).toBe(401);
  });

  test("exchanges a one-time token once and refuses it after", async () => {
    const oneTime = issueHandshakeToken(auth);

    const first = await handshake({ "x-ascend-token": oneTime });
    expect(first.status).toBe(200);
    expect(await first.text()).not.toContain(oneTime);

    const cookie = cookieFrom(first);
    expect((await status({ cookie })).status).toBe(200);

    const second = await handshake({ "x-ascend-token": oneTime });
    expect(second.status).toBe(401);
  });

  test("refuses a spent token even from the app's own origin", async () => {
    const oneTime = issueHandshakeToken(auth);
    await handshake({ "x-ascend-token": oneTime });

    expect((await handshake({ origin: APP_ORIGIN, "x-ascend-token": oneTime })).status).toBe(401);
  });

  test("refuses a one-time token as a standing credential", async () => {
    const oneTime = issueHandshakeToken(auth);

    expect((await status({ "x-ascend-token": oneTime })).status).toBe(401);
  });

  test("mints one-time tokens only for the CLI credential", async () => {
    const mint = (headers: Record<string, string>) =>
      handleRequest(
        new Request(`${APP_ORIGIN}/api/handshake/token`, { method: "POST", headers }),
        context(),
      );

    expect((await mint({ origin: APP_ORIGIN })).status).toBe(401);
    expect((await mint({ origin: APP_ORIGIN, "x-ascend-token": TOKEN })).status).toBe(401);
    expect((await mint({})).status).toBe(401);

    const minted = await mint({ "x-ascend-token": TOKEN });
    expect(minted.status).toBe(200);
    const { token } = (await minted.json()) as { token: string };
    expect(token).not.toBe(TOKEN);
    expect((await handshake({ "x-ascend-token": token })).status).toBe(200);
    expect((await handshake({ "x-ascend-token": token })).status).toBe(401);
  });

  test("accepts the CLI credential without returning it", async () => {
    const response = await handshake({ "x-ascend-token": TOKEN });

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(TOKEN);
  });
});

describe("CLI credential", () => {
  test("keeps working across repeated status calls", async () => {
    for (let call = 0; call < 3; call += 1) {
      const response = await status({ "x-ascend-token": TOKEN });
      expect(response.status).toBe(200);
    }
  });

  test("still works after a handshake has spent a one-time token", async () => {
    await handshake({ "x-ascend-token": issueHandshakeToken(auth) });

    expect((await status({ "x-ascend-token": TOKEN })).status).toBe(200);
  });

  test("does not let a hostile origin through", async () => {
    const response = await status({ origin: HOSTILE_ORIGIN, "x-ascend-token": TOKEN });

    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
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
