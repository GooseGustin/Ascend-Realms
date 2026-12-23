import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { CAPTURE_COMMAND } from "@ascend/shared";
import { createExtensionRegistry, type SocketConnection } from "../src/extensions.js";
import { listInbox, parseInbox } from "../src/inbox.js";
import { migrateDatabase } from "../src/migrate.js";
import { serviceState } from "../src/operations.js";
import { createDedupCache, createEventLog, handleMessage, type ProtocolContext } from "../src/protocol.js";
import { bootstrapVault } from "../src/vault.js";

// Issue #112: captures from the browser's right-click menu, at the protocol seam.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const EXTENSION: SocketConnection = { id: "socket-ext", client: "extension" };
const APP: SocketConnection = { id: "socket-app", client: "app" };

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-capture-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  context = {
    vault,
    database,
    onChange: () => {},
    logger: { tail: async () => "" },
    events: createEventLog(),
    dedup: createDedupCache(),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    extensions: createExtensionRegistry(60_000),
  };
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function capture(payload: unknown, connection: SocketConnection | null = EXTENSION, id?: string) {
  counter += 1;
  const [reply] = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: id ?? `c${counter}`, kind: "command", type: CAPTURE_COMMAND, payload }),
    connection ?? undefined,
  );
  return reply!;
}

const inbox = () => readFile(path.join(vault, "Core", "Inbox.md"), "utf8");

describe("capture.add", () => {
  test("a selection becomes one quoted entry with its page title and URL", async () => {
    const reply = await capture({
      kind: "text",
      text: "First line\n\nSecond line",
      pageTitle: "An [odd] title",
      pageUrl: "https://example.com/a (b)",
    });
    expect(reply.kind).toBe("response");
    const items = parseInbox(await inbox());
    expect(items).toHaveLength(1);
    expect(items[0]!.text).toBe(
      "> First line\n> Second line\n> From [An \\[odd\\] title](https://example.com/a%20%28b%29)",
    );
  });

  test("a link is saved with its text and where it was found", async () => {
    await capture({
      kind: "link",
      url: "https://example.com/post",
      label: "Read this",
      pageTitle: "Blog",
      pageUrl: "https://blog.test/",
    });
    const [item] = parseInbox(await inbox());
    expect(item!.text).toBe("[Read this](https://example.com/post)\nFrom [Blog](https://blog.test/)");
  });

  test("a link with no text is saved as its address", async () => {
    await capture({ kind: "link", url: "https://example.com/post" });
    const [item] = parseInbox(await inbox());
    expect(item!.text).toBe("[https://example.com/post](https://example.com/post)");
  });

  test("an image is saved as ![alt](url), not downloaded", async () => {
    await capture({
      kind: "image",
      url: "https://cdn.test/pic.png",
      label: "A cat",
      pageTitle: "Cats",
      pageUrl: "https://cats.test/",
    });
    const [item] = parseInbox(await inbox());
    expect(item!.text).toBe("![A cat](https://cdn.test/pic.png)\nFrom [Cats](https://cats.test/)");
  });

  test("each capture is its own inbox item, after the seeded text", async () => {
    await capture({ kind: "text", text: "one" });
    await capture({ kind: "text", text: "two" });
    const items = await listInbox({ vault, cacheDirectory: root, database });
    expect(items.map((item) => item.text)).toEqual(["> one", "> two"]);
    expect(await inbox()).toContain("Captured links and text land here.");
  });

  test("the change is reported so the inbox is reindexed and pushed", async () => {
    const changed: string[][] = [];
    context.onChange = (paths) => changed.push(paths);
    await capture({ kind: "text", text: "hello" });
    expect(changed).toEqual([["Core/Inbox.md"]]);
  });

  test("a repeated command id is answered from memory and saved once", async () => {
    await capture({ kind: "text", text: "once" }, EXTENSION, "same");
    await capture({ kind: "text", text: "once" }, EXTENSION, "same");
    expect(parseInbox(await inbox())).toHaveLength(1);
  });

  test("only the extension's socket may capture", async () => {
    for (const connection of [APP, null]) {
      const reply = await capture({ kind: "text", text: "nope" }, connection);
      expect(reply).toMatchObject({ kind: "error", payload: { code: "forbidden" } });
    }
    expect(parseInbox(await inbox())).toHaveLength(0);
  });

  test("bad payloads are refused and write nothing", async () => {
    const bad: unknown[] = [
      { kind: "video", url: "https://x.test/" },
      { kind: "text", text: "   " },
      { kind: "link", url: "javascript:alert(1)" },
      { kind: "image", url: "data:image/png;base64,AAAA" },
      { kind: "link" },
    ];
    for (const payload of bad) {
      expect(await capture(payload)).toMatchObject({ kind: "error", payload: { code: "invalid_payload" } });
    }
    expect(parseInbox(await inbox())).toHaveLength(0);
  });

  test("a page address that is not http(s) is left out rather than saved", async () => {
    await capture({ kind: "text", text: "hi", pageTitle: "New tab", pageUrl: "chrome://newtab/" });
    const [item] = parseInbox(await inbox());
    expect(item!.text).toBe("> hi\n> From New tab");
  });
});
