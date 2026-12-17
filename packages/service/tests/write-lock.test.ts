/**
 * The Service's concurrency model (issue #40). Request handlers interleave at
 * every `await`, and Obsidian or Claude Code write the same files, so each of
 * these was a lost update or a half-applied write before the per-file lock
 * and the save's base version.
 */
import { createExtensionRegistry } from "../src/extensions.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { rebuildIndex, scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { carryTask, completeTask } from "../src/tasks.js";
import { bootstrapVault, commitTask, createTask, readNote, saveNote, StaleNoteError } from "../src/vault.js";
import { withFileLock, withFileLocks } from "../src/write-lock.js";

const PORT = 45998;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-lock-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await write("Core/.realm.md", "---\nrealm: Core\nkind: core\n---\n");
  await write("Coding/.realm.md", "---\nrealm: Coding\nkind: realm\n---\n");
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function read(relative: string): Promise<string> {
  return readFile(path.join(vault, relative), "utf8");
}

/** Fails a test that would otherwise hang on a deadlock. */
function within<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("deadlocked")), ms)),
  ]);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("withFileLocks", () => {
  test("serialises two sections on one file", async () => {
    const order: string[] = [];
    const file = path.join(vault, "a.md");
    await Promise.all([
      withFileLock(file, async () => {
        order.push("first:start");
        await tick();
        order.push("first:end");
      }),
      withFileLock(file, async () => {
        order.push("second:start");
        order.push("second:end");
      }),
    ]);
    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  test("lets different files proceed together", async () => {
    const order: string[] = [];
    await Promise.all([
      withFileLock(path.join(vault, "a.md"), async () => {
        order.push("a:start");
        await tick();
        order.push("a:end");
      }),
      withFileLock(path.join(vault, "b.md"), async () => {
        order.push("b:start");
        order.push("b:end");
      }),
    ]);
    expect(order.indexOf("b:end")).toBeLessThan(order.indexOf("a:end"));
  });

  test("is reentrant for a file the operation already holds", async () => {
    const file = path.join(vault, "a.md");
    const result = await within(
      withFileLocks([file, path.join(vault, "b.md")], () => withFileLock(file, async () => "inner")),
    );
    expect(result).toBe("inner");
  });

  test("refuses to take a new file from inside a locked section", async () => {
    await expect(
      withFileLock(path.join(vault, "a.md"), () => withFileLock(path.join(vault, "b.md"), async () => 1)),
    ).rejects.toThrow(/out of order/);
  });

  test("releases the lock when the section throws", async () => {
    const file = path.join(vault, "a.md");
    await expect(withFileLock(file, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await within(withFileLock(file, async () => "free"))).toBe("free");
  });

  test("two operations taking the same pair in opposite order both finish", async () => {
    const a = path.join(vault, "a.md");
    const b = path.join(vault, "b.md");
    const results = await within(
      Promise.all([
        withFileLocks([a, b], async () => {
          await tick();
          return "ab";
        }),
        withFileLocks([b, a], async () => {
          await tick();
          return "ba";
        }),
      ]),
    );
    expect(results).toEqual(["ab", "ba"]);
  });
});

describe("concurrent writes to one note", () => {
  test("two ticks on different tasks in one note both land", async () => {
    await write("Coding/Tasks.md", "- [ ] First ^aaa111\n- [ ] Second ^bbb222\n");
    await rebuildIndex(database, vault);

    await Promise.all([
      completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "aaa111", done: true }),
      completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "bbb222", done: true }),
    ]);

    const tasks = await read("Coding/Tasks.md");
    expect(tasks).toContain("- [x] First ^aaa111");
    expect(tasks).toContain("- [x] Second ^bbb222");
  });

  test("two new tasks created at once both land", async () => {
    await write("Coding/Tasks.md", "# Tasks\n");
    await Promise.all([
      createTask(vault, "Coding/Tasks.md", "One"),
      createTask(vault, "Coding/Tasks.md", "Two"),
    ]);
    const tasks = await read("Coding/Tasks.md");
    expect(tasks).toContain("- [ ] One");
    expect(tasks).toContain("- [ ] Two");
  });

  test("a save and a tick racing never lose the tick", async () => {
    await write("Coding/Notes.md", "---\nid: n1\n---\n# Notes\n- [ ] Tick me ^ccc333\n");
    await rebuildIndex(database, vault);
    const loaded = await readNote(vault, "Coding/Notes.md");

    const [saved] = await Promise.allSettled([
      saveNote(vault, "Coding/Notes.md", `${loaded.content}Typed on\n`, { baseVersion: loaded.version }),
      completeTask(database, vault, { path: "Coding/Notes.md", blockId: "ccc333", done: true }),
    ]);

    const after = await read("Coding/Notes.md");
    expect(after).toContain("- [x] Tick me ^ccc333");
    // The save went first and the tick applied on top, or the tick went first
    // and the save, now based on a stale version, was refused.
    if (saved.status === "fulfilled") expect(after).toContain("Typed on");
    else expect(saved.reason).toBeInstanceOf(StaleNoteError);
  });
});

describe("the cascade across two files", () => {
  test("ticking the source and its Daily copy at once does not deadlock", async () => {
    await write("Coding/Tasks.md", "- [ ] Ship it ^ddd444\n");
    await write("Core/Daily/2026-09-22.md", "# 2026-09-22\n\n## Plan\n- [ ] Ship it ^ddd444\n");
    await rebuildIndex(database, vault);

    await within(
      Promise.all([
        completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "ddd444", done: true }),
        completeTask(database, vault, {
          path: "Core/Daily/2026-09-22.md",
          blockId: "ddd444",
          done: true,
        }),
      ]),
    );

    expect(await read("Coding/Tasks.md")).toContain("- [x] Ship it");
    expect(await read("Core/Daily/2026-09-22.md")).toContain("- [x] Ship it");
  });

  test("a failure part-way rolls back every file already written", async () => {
    await write("Coding/Tasks.md", "- [ ] Ship it ^eee555\n");
    await write("Core/Daily/2026-09-21.md", "# 2026-09-21\n\n## Plan\n- [ ] Ship it ^eee555\n");
    await write("Core/Daily/2026-09-22.md", "# 2026-09-22\n\n## Plan\n- [ ] Ship it ^eee555\n");
    await rebuildIndex(database, vault);
    const source = await read("Coding/Tasks.md");
    const first = await read("Core/Daily/2026-09-21.md");
    // The index still names the second Daily Note, so reading it throws after
    // the source and the first copy were written.
    await rm(path.join(vault, "Core", "Daily", "2026-09-22.md"));

    await expect(
      completeTask(database, vault, { path: "Coding/Tasks.md", blockId: "eee555", done: true }),
    ).rejects.toThrow();

    expect(await read("Coding/Tasks.md")).toBe(source);
    expect(await read("Core/Daily/2026-09-21.md")).toBe(first);
  });
});

describe("carrying a task", () => {
  beforeEach(async () => {
    await write("Core/Daily/2026-09-21.md", "# 2026-09-21\n\n## Plan\n- [ ] Finish the deck ^fff666\n");
    await rebuildIndex(database, vault);
  });

  const count = (text: string) => text.split("\n").filter((line) => line.includes("^fff666")).length;

  test("a double carry carries once", async () => {
    const target = { path: "Core/Daily/2026-09-21.md", blockId: "fff666" };
    await carryTask(vault, target, "2026-09-22");
    const second = await carryTask(vault, target, "2026-09-22");

    expect(second.carried).toBe(0);
    expect(count(await read("Core/Daily/2026-09-22.md"))).toBe(1);
  });

  test("two carries racing carry once", async () => {
    const target = { path: "Core/Daily/2026-09-21.md", blockId: "fff666" };
    await Promise.all([carryTask(vault, target, "2026-09-22"), carryTask(vault, target, "2026-09-22")]);
    expect(count(await read("Core/Daily/2026-09-22.md"))).toBe(1);
    expect(await read("Core/Daily/2026-09-21.md")).toContain("- [>] Finish the deck");
  });

  test("a carry interrupted after the Daily write still defers yesterday's line", async () => {
    // A crash between the two writes leaves today's copy and an open source;
    // carrying again finishes the job instead of copying the task twice.
    await write("Core/Daily/2026-09-22.md", "# 2026-09-22\n\n## Plan\n- [ ] Finish the deck %%carried:1%% ^fff666\n");
    await carryTask(vault, { path: "Core/Daily/2026-09-21.md", blockId: "fff666" }, "2026-09-22");

    expect(count(await read("Core/Daily/2026-09-22.md"))).toBe(1);
    expect(await read("Core/Daily/2026-09-21.md")).toContain("- [>] Finish the deck");
  });
});

describe("PUT /api/notes with a base version", () => {
  beforeEach(async () => {
    await bootstrapVault(vault);
    await scanVault(database, vault);
  });

  // The app tab calls with its own origin and the session cookie it was handed.
  const appAuth = createAuthState("lock-token");
  const appSession = `ascend_session=${appAuth.sessionSecret}`;

  function call(method: string, route: string, body?: unknown): Promise<Response> {
    return handleRequest(
      new Request(`${APP_ORIGIN}${route}`, {
        method,
        headers: { origin: APP_ORIGIN, cookie: appSession, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      {
        config: { environment: "development" as const, vault, portPreferences: [] },
        vault,
        database,
        cacheDirectory: path.join(vault, ".ascend-dev"),
        configDir: path.join(vault, "config"),
        logger: { tail: async () => "" },
        auth: appAuth,
        startedAt: Date.now(),
        appDistDirectory: path.join(vault, "dist"),
        extensions: createExtensionRegistry(),
        getPort: () => PORT,
        stop: async () => {},
      },
    );
  }

  const route = `/api/notes/${encodeURIComponent("Core/Draft.md")}`;

  test("a note carries the version a save must quote", async () => {
    await write("Core/Draft.md", "---\nid: d1\n---\n# Draft\n");
    const loaded = (await (await call("GET", route)).json()) as { version?: string };
    expect(typeof loaded.version).toBe("string");

    const saved = await call("PUT", route, { content: "---\nid: d1\n---\n# Draft\nMore\n", baseVersion: loaded.version });
    expect(saved.status).toBe(200);
    const next = (await saved.json()) as { version?: string; content: string };
    expect(next.content).toContain("More");
    expect(next.version).not.toBe(loaded.version);
  });

  test("a stale save is a 409 with the current content, and the file is unchanged", async () => {
    await write("Core/Draft.md", "---\nid: d1\n---\n# Draft\n");
    const loaded = (await (await call("GET", route)).json()) as { version?: string };
    // Obsidian edits the note after Ascend loaded it.
    const outside = "---\nid: d1\n---\n# Draft\nEdited in Obsidian\n";
    await write("Core/Draft.md", outside);

    const response = await call("PUT", route, {
      content: "---\nid: d1\n---\n# Draft\nTyped in Ascend\n",
      baseVersion: loaded.version,
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; details?: { current?: { content: string } } };
    expect(body.code).toBe("note_conflict");
    expect(body.details?.current?.content).toBe(outside);
    expect(await read("Core/Draft.md")).toBe(outside);
  });

  test("a stale save cannot undo the Service's own block id stamp", async () => {
    // The Service writes to notes the editor may hold open: committing an
    // unstamped task appends a `^blockid` to its line, as stamping a Card will
    // (#83). The editor's next save still quotes the version it loaded, so it
    // must be refused rather than write the line back without its id.
    await write("Core/Draft.md", "---\nid: d1\n---\n# Draft\n- [ ] Ship it\n");
    const loaded = (await (await call("GET", route)).json()) as { version?: string };
    await commitTask(vault, { path: "Core/Draft.md", line: 5 }, "2026-09-22");
    const stamped = await read("Core/Draft.md");
    expect(stamped).toMatch(/- \[ \] Ship it \^[0-9a-z]+/);

    const response = await call("PUT", route, {
      content: "---\nid: d1\n---\n# Draft\n- [ ] Ship it\nTyped in Ascend\n",
      baseVersion: loaded.version,
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { details?: { current?: { content: string; version?: string } } };
    expect(body.details?.current?.content).toBe(stamped);
    expect(await read("Core/Draft.md")).toBe(stamped);

    // Quoting the version the 409 handed back is how a client settles it.
    const retried = await call("PUT", route, {
      content: `${stamped}Typed in Ascend\n`,
      baseVersion: body.details?.current?.version,
    });
    expect(retried.status).toBe(200);
  });

  test("a Service write that leaves the text unchanged does not refuse the next save", async () => {
    // The version is a content hash, not a modification time, so a rewrite
    // that changes nothing (a commit of an already-stamped, already-planned
    // task) must not turn the editor's next save into a conflict.
    await write("Core/Draft.md", "---\nid: d1\n---\n# Draft\n- [ ] Ship it ^abc123\n");
    await commitTask(vault, { path: "Core/Draft.md", blockId: "abc123" }, "2026-09-22");
    const loaded = (await (await call("GET", route)).json()) as { version?: string };
    await commitTask(vault, { path: "Core/Draft.md", blockId: "abc123" }, "2026-09-22");
    await write("Core/Draft.md", await read("Core/Draft.md"));

    const response = await call("PUT", route, {
      content: "---\nid: d1\n---\n# Draft\n- [ ] Ship it ^abc123\nMore\n",
      baseVersion: loaded.version,
    });
    expect(response.status).toBe(200);
  });

  test("a save based on a note that was deleted since is a 409 too", async () => {
    await write("Core/Draft.md", "---\nid: d1\n---\n# Draft\n");
    const loaded = (await (await call("GET", route)).json()) as { version?: string };
    await rm(path.join(vault, "Core", "Draft.md"));

    const response = await call("PUT", route, { content: "# Draft\n", baseVersion: loaded.version });
    expect(response.status).toBe(409);
    await expect(read("Core/Draft.md")).rejects.toThrow();
  });
});
