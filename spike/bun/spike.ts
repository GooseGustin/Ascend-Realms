/**
 * Bun viability spike for the Ascend Realms Service.
 *
 * Answers one question: can a Bun process on Windows do everything the
 * Service must do?  Four capabilities, each a hard requirement:
 *
 *   1. bun:sqlite      — the cache (Sessions, Realm configs, checklist index)
 *   2. Bun.spawn       — `git status` for the repo-status widget, and the
 *                        vault's own auto-commit; also plugin execution
 *   3. Bun.serve       — serve the UI to a pinned browser tab
 *   4. WebSocket       — the extension limb's transport, with an Origin
 *                        allowlist so a hostile page cannot connect
 *
 * Run:  bun spike/bun/spike.ts
 */

import { Database } from "bun:sqlite";

const results: { name: string; ok: boolean; detail: string }[] = [];
const record = (name: string, ok: boolean, detail: string) =>
  results.push({ name, ok, detail });

// ── 1. SQLite ───────────────────────────────────────────────────────────────
try {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE tasks (
    id INTEGER PRIMARY KEY, realm TEXT, path TEXT, line INTEGER,
    text TEXT, done INTEGER, due TEXT
  )`);
  const insert = db.prepare(
    "INSERT INTO tasks (realm, path, line, text, done, due) VALUES (?,?,?,?,?,?)"
  );
  const many = db.transaction((n: number) => {
    for (let i = 0; i < n; i++) {
      insert.run(
        i % 3 === 0 ? "Coding" : "Studying",
        `Coding/notes/${i}.md`,
        i,
        `task number ${i}`,
        i % 5 === 0 ? 1 : 0,
        i % 7 === 0 ? "10:45" : null
      );
    }
  });

  const t0 = performance.now();
  many(5000);
  const writeMs = performance.now() - t0;

  const t1 = performance.now();
  const pool = db
    .query("SELECT path, line, text FROM tasks WHERE realm = ? AND done = 0 LIMIT 200")
    .all("Coding");
  const readMs = performance.now() - t1;

  const total = db.query("SELECT COUNT(*) AS n FROM tasks").get() as { n: number };
  db.close();

  record(
    "bun:sqlite",
    total.n === 5000 && pool.length > 0,
    `5000 rows in ${writeMs.toFixed(0)}ms · task-pool query ${readMs.toFixed(2)}ms · ${pool.length} rows`
  );
} catch (e) {
  record("bun:sqlite", false, String(e));
}

// ── 2. Subprocess: git ──────────────────────────────────────────────────────
async function run(cmd: string[], cwd: string) {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { out: out.trim(), err: err.trim(), code };
}

const repo = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
try {
  const branch = await run(["git", "rev-parse", "--abbrev-ref", "HEAD"], repo);
  const status = await run(["git", "status", "--porcelain"], repo);
  const last = await run(["git", "log", "-1", "--format=%h %s"], repo);
  const dirty = status.out ? status.out.split("\n").length : 0;

  record(
    "Bun.spawn (git)",
    branch.code === 0 && status.code === 0,
    `branch=${branch.out} · ${dirty} dirty file(s) · HEAD=${last.out}`
  );
} catch (e) {
  record("Bun.spawn (git)", false, String(e));
}

// ── 3 + 4. HTTP server, WebSocket, Origin allowlist ─────────────────────────
const TOKEN = crypto.randomUUID();
const ALLOWED_EXTENSION = "chrome-extension://spike-fake-extension-id";

const server = Bun.serve({
  port: 0, // ask the OS for a free port, as the Service will
  fetch(req, srv) {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");

    if (url.pathname === "/ws") {
      // ADR-0005's rule, in two halves.
      //
      // Browser clients (the app tab, the extension) always send Origin and
      // cannot forge it, so an allowlist is sound and needs no secret.
      //
      // Non-browser clients send NO Origin at all — a CLI, or Claude Code
      // talking to the Service. Those must present the token instead. An
      // Origin-only rule would lock them out; a token-only rule would be
      // forgeable by any page that could read the token.
      const self = `http://127.0.0.1:${srv.port}`;
      const originOk = origin === self || origin === ALLOWED_EXTENSION;
      const tokenOk = !origin && url.searchParams.get("token") === TOKEN;
      if (!originOk && !tokenOk)
        return new Response("forbidden", { status: 403 });
      if (srv.upgrade(req, { data: { origin: origin ?? "local-cli" } })) return;
      return new Response("upgrade failed", { status: 400 });
    }

    if (url.pathname === "/api/health") {
      if (url.searchParams.get("token") !== TOKEN)
        return new Response("bad token", { status: 401 });
      return Response.json({ ok: true, port: srv.port });
    }

    // Stand-in for the served UI.
    return new Response("<!doctype html><title>Ascend</title>", {
      headers: { "content-type": "text/html" },
    });
  },
  websocket: {
    message(ws, message) {
      const msg = JSON.parse(String(message));
      // Protocol versioning, per the update-skew constraint.
      ws.send(JSON.stringify({ v: 1, type: "ack", echo: msg.type }));
    },
  },
});

const base = `http://127.0.0.1:${server.port}`;

try {
  const health = await fetch(`${base}/api/health?token=${TOKEN}`);
  const unauth = await fetch(`${base}/api/health?token=wrong`);
  record(
    "Bun.serve (HTTP + token)",
    health.ok && unauth.status === 401,
    `port=${server.port} · authorised 200, unauthorised ${unauth.status}`
  );
} catch (e) {
  record("Bun.serve (HTTP + token)", false, String(e));
}

// A hostile page must be refused.
try {
  const res = await fetch(`${base}/ws`, {
    headers: { origin: "https://evil.example.com", upgrade: "websocket" },
  });
  record(
    "Origin allowlist",
    res.status === 403,
    `hostile origin refused with ${res.status}`
  );
} catch (e) {
  record("Origin allowlist", false, String(e));
}

function roundTrip(label: string, url: string, headers?: Record<string, string>) {
  return new Promise<void>((resolve) => {
    const ws = headers
      ? new WebSocket(url, { headers } as any)
      : new WebSocket(url);
    const timer = setTimeout(() => {
      record(label, false, "timed out after 3s");
      resolve();
    }, 3000);

    ws.onopen = () => ws.send(JSON.stringify({ v: 1, type: "dungeon.start" }));
    ws.onmessage = (ev) => {
      const reply = JSON.parse(String(ev.data));
      clearTimeout(timer);
      record(
        label,
        reply.type === "ack" && reply.echo === "dungeon.start",
        `sent dungeon.start, got ${reply.type} (protocol v${reply.v})`
      );
      ws.close();
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      record(label, false, "refused");
      resolve();
    };
  });
}

// The extension's path: identified by Origin, no secret needed.
await roundTrip("WS — extension origin", `ws://127.0.0.1:${server.port}/ws`, {
  origin: ALLOWED_EXTENSION,
});

// A CLI's path: no Origin, so it must present the token.
await roundTrip("WS — token (no origin)", `ws://127.0.0.1:${server.port}/ws?token=${TOKEN}`);

// And a hostile page must still be refused at the socket.
await new Promise<void>((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
    headers: { origin: "https://evil.example.com" },
  } as any);
  const timer = setTimeout(() => {
    record("WS — hostile origin refused", false, "connection was NOT refused");
    ws.close();
    resolve();
  }, 1500);
  ws.onerror = () => {
    clearTimeout(timer);
    record("WS — hostile origin refused", true, "socket refused, as intended");
    resolve();
  };
  ws.onopen = () => {
    clearTimeout(timer);
    record("WS — hostile origin refused", false, "connection was NOT refused");
    ws.close();
    resolve();
  };
});

server.stop(true);

// ── Report ──────────────────────────────────────────────────────────────────
const rss = process.memoryUsage().rss / 1024 / 1024;
const pass = results.every((r) => r.ok);

console.log(`\n  Bun ${Bun.version} · ${process.platform} ${process.arch}\n`);
for (const r of results) {
  console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(24)} ${r.detail}`);
}
console.log(`\n  Service RSS: ${rss.toFixed(1)} MB`);
console.log(`  ${pass ? "All capabilities present." : "SPIKE FAILED."}\n`);

process.exit(pass ? 0 : 1);
