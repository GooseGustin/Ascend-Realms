import { createExtensionRegistry } from "../src/extensions.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest, isAllowedOrigin } from "../src/api.js";
import { EXTENSION_ORIGIN } from "@ascend/shared";
import {
  type AuthState,
  consumeHandshakeToken,
  createAuthState,
  HANDSHAKE_TOKEN_TTL_MS,
  issueHandshakeToken,
  MAX_HANDSHAKE_TOKENS,
} from "../src/auth.js";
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
    const response = await handshake({ origin: APP_ORIGIN, "x-ascend-token": issueHandshakeToken(auth) });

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

// Issue #55: an allowed Origin narrows who may call, it never stands in for a
// credential. A non-browser client can send any Origin it likes.
describe("an allowed origin without a credential", () => {
  const session = () => `ascend_session=${auth.sessionSecret}`;

  test("is refused on an API route, from the app's origin and from the extension's", async () => {
    for (const origin of [APP_ORIGIN, `http://localhost:${PORT}`, EXTENSION_ORIGIN]) {
      const response = await status({ origin });
      expect(response.status).toBe(401);
    }
  });

  test("is refused a session by the handshake", async () => {
    for (const origin of [APP_ORIGIN, EXTENSION_ORIGIN]) {
      const response = await handshake({ origin });
      expect(response.status).toBe(401);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  test("is refused on a mutation", async () => {
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/api/inbox/capture`, {
        method: "POST",
        headers: { origin: APP_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ text: "x" }),
      }),
      context(),
    );
    expect(response.status).toBe(401);
  });

  test("still lets the app tab in with its session cookie, with or without an Origin", async () => {
    expect((await status({ origin: APP_ORIGIN, cookie: session() })).status).toBe(200);
    expect((await status({ cookie: session() })).status).toBe(200);
  });

  test("still lets a session renew itself through the handshake", async () => {
    const response = await handshake({ origin: APP_ORIGIN, cookie: session() });
    expect(response.status).toBe(200);
  });

  test("refuses the session cookie from a hostile origin", async () => {
    expect((await status({ origin: HOSTILE_ORIGIN, cookie: session() })).status).toBe(401);
  });

  test("lets the CLI token in with no Origin, in the header or the query", async () => {
    expect((await status({ "x-ascend-token": TOKEN })).status).toBe(200);
    const queried = await handleRequest(
      new Request(`${APP_ORIGIN}/api/status?token=${TOKEN}`),
      context(),
    );
    expect(queried.status).toBe(200);
  });
});

describe("the Host header", () => {
  function withHost(host: string, headers: Record<string, string> = {}): Promise<Response> {
    return handleRequest(
      new Request(`${APP_ORIGIN}/api/status`, { headers: { host, ...headers } }),
      context(),
    );
  }

  test("accepts the loopback address and localhost on the Service's port", async () => {
    expect((await withHost(`127.0.0.1:${PORT}`, { "x-ascend-token": TOKEN })).status).toBe(200);
    expect((await withHost(`localhost:${PORT}`, { "x-ascend-token": TOKEN })).status).toBe(200);
  });

  test("refuses any other host, even with a valid credential", async () => {
    for (const host of ["attacker.example", `attacker.example:${PORT}`, "127.0.0.1:1", `127.0.0.1.nip.io:${PORT}`]) {
      const response = await withHost(host, { "x-ascend-token": TOKEN });
      expect(response.status).toBe(403);
    }
  });

  test("refuses another host before the handshake", async () => {
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/api/handshake`, {
        method: "POST",
        headers: { host: `attacker.example:${PORT}`, "x-ascend-token": TOKEN },
      }),
      context(),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("one-time handshake tokens", () => {
  test("expire unspent", () => {
    const issuedAt = 1_000_000;
    const token = issueHandshakeToken(auth, issuedAt);
    expect(consumeHandshakeToken(auth, token, issuedAt + HANDSHAKE_TOKEN_TTL_MS + 1)).toBe(false);
  });

  test("can be spent inside their lifetime", () => {
    const issuedAt = 1_000_000;
    const token = issueHandshakeToken(auth, issuedAt);
    expect(consumeHandshakeToken(auth, token, issuedAt + HANDSHAKE_TOKEN_TTL_MS - 1)).toBe(true);
  });

  test("are held in a bounded set, oldest dropped first", () => {
    const issuedAt = 1_000_000;
    const first = issueHandshakeToken(auth, issuedAt);
    for (let index = 0; index < MAX_HANDSHAKE_TOKENS + 10; index += 1) issueHandshakeToken(auth, issuedAt);

    expect(auth.handshakeTokens.size).toBeLessThanOrEqual(MAX_HANDSHAKE_TOKENS);
    expect(consumeHandshakeToken(auth, first, issuedAt)).toBe(false);
  });

  test("drop expired entries when a new one is minted", () => {
    issueHandshakeToken(auth, 0);
    issueHandshakeToken(auth, HANDSHAKE_TOKEN_TTL_MS + 1);
    expect(auth.handshakeTokens.size).toBe(1);
  });
});

describe("opening the app from the CLI", () => {
  async function withApp(): Promise<void> {
    await mkdir(path.join(vault, "dist"), { recursive: true });
    await writeFile(path.join(vault, "dist", "index.html"), "<!doctype html><title>app</title>", "utf8");
  }

  test("a one-time token in the address serves the document and sets the session cookie", async () => {
    await withApp();
    const once = issueHandshakeToken(auth);
    const response = await handleRequest(new Request(`${APP_ORIGIN}/?handshake=${once}`), context());

    expect(response.status).toBe(200);
    expect(cookieFrom(response)).toStartWith("ascend_session=");
  });

  test("the same address cannot be used twice", async () => {
    await withApp();
    const once = issueHandshakeToken(auth);
    await handleRequest(new Request(`${APP_ORIGIN}/?handshake=${once}`), context());
    const again = await handleRequest(new Request(`${APP_ORIGIN}/?handshake=${once}`), context());

    expect(again.status).toBe(401);
  });

  test("a made-up token gets nothing", async () => {
    await withApp();
    const response = await handleRequest(new Request(`${APP_ORIGIN}/?handshake=guess`), context());
    expect(response.status).toBe(401);
  });
});

describe("the plain address without a credential (#180)", () => {
  const page = (accept: string): Promise<Response> =>
    handleRequest(new Request(`${APP_ORIGIN}/`, { headers: { accept } }), context());

  test("a browser visit gets a short page that says how to get in, with 401 and no secrets", async () => {
    const response = await page("text/html,application/xhtml+xml");
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("text/html");
    const body = await response.text();
    expect(body).toContain("ascend open");
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain(String(PORT));
    expect(body).not.toContain(vault);
  });

  test("a request that does not ask for HTML still gets the JSON error", async () => {
    const response = await page("application/json");
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  test("API paths keep their JSON 401 even when HTML is accepted", async () => {
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/api/status`, { headers: { accept: "text/html" } }),
      context(),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  test("a spent or wrong handshake token falls through to the explanatory page", async () => {
    const response = await handleRequest(
      new Request(`${APP_ORIGIN}/?handshake=nope`, { headers: { accept: "text/html" } }),
      context(),
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("ascend open");
  });
});
