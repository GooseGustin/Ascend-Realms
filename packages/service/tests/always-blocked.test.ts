import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { AlwaysBlockedList, BlockingRules, DungeonOverview, DungeonState, ProtocolEnvelope } from "@ascend/shared";
import { createExtensionRegistry, type SocketConnection } from "../src/extensions.js";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex, scanVault } from "../src/indexer.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import {
  createDedupCache,
  createEventLog,
  dungeonContext,
  handleMessage,
  type ProtocolContext,
} from "../src/protocol.js";
import { refreshAlwaysBlocked } from "../src/blocking.js";

// The Always-Blocked List through the Service's protocol seam (issue #15):
// a real bootstrapped vault, an in-memory cache and a hand-moved clock. What
// is asserted is what a browser or the user could observe — the rules each
// extension is pushed or can ask for, the list Focus settings shows, and
// Core/Blocklist.md itself.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const START = new Date(2026, 10, 28, 14, 32, 0).getTime();
const BLOCKLIST = "Core/Blocklist.md";

const CODING_REALM = `---
realm: Coding
kind: realm
number: 2
presets: [Deep]
default-preset: Deep
allowlist: [github.com, youtube.com]
---

# Coding
`;

const CHROME: SocketConnection = { id: "socket-chrome", client: "extension" };
const APP: SocketConnection = { id: "socket-app", client: "app" };

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let clock: number;
let commandId = 0;

function protocolContext(): ProtocolContext {
  return {
    vault,
    database,
    logger: { tail: async () => "" },
    events: createEventLog(200),
    extensions: createExtensionRegistry(),
    dedup: createDedupCache(60_000),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    now: () => clock,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-always-blocked-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  await mkdir(path.join(vault, "Coding"), { recursive: true });
  await writeFile(path.join(vault, "Coding", ".realm.md"), CODING_REALM, "utf8");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  clock = START;
  context = protocolContext();
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(
  type: string,
  payload: Record<string, unknown> = {},
  connection?: SocketConnection,
): Promise<ProtocolEnvelope> {
  commandId += 1;
  const replies = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `a${commandId}`, kind: "command", type, payload }),
    connection,
  );
  return replies[0]!;
}

async function ok<T = unknown>(type: string, payload: Record<string, unknown> = {}, connection?: SocketConnection): Promise<T> {
  const reply = await send(type, payload, connection);
  if (reply.kind !== "response") throw new Error(`${type} failed: ${JSON.stringify(reply.payload)}`);
  return reply.payload as T;
}

function pushedRules(): BlockingRules[] {
  return context.events.buffer
    .filter((event) => event.type === "blocking.rules")
    .map((event) => event.payload as BlockingRules);
}

function readBlocklist(): Promise<string> {
  return readFile(path.join(vault, BLOCKLIST), "utf8");
}

/** A hand edit in Obsidian, then the rescan the Service runs on a poll or a tab focus. */
async function handEdit(content: string): Promise<void> {
  clock += 1_000;
  await writeFile(path.join(vault, BLOCKLIST), content, "utf8");
  await scanVault(database, vault);
  refreshAlwaysBlocked(dungeonContext(context));
}

describe("Core/Blocklist.md", () => {
  test("is created on bootstrap with sites: and categories:", async () => {
    const content = await readBlocklist();
    expect(content).toMatch(/^sites: \[\]$/m);
    expect(content).toMatch(/^categories: \[\]$/m);
  });

  test("is never overwritten by a later bootstrap", async () => {
    await writeFile(path.join(vault, BLOCKLIST), "---\nsites: [reddit.com]\ncategories: []\n---\n", "utf8");
    await bootstrapVault(vault);
    expect(await readBlocklist()).toContain("reddit.com");
  });
});

describe("adding a site", () => {
  test("writes it to the file and blocks it at once, with no Dungeon running", async () => {
    const list = await ok<AlwaysBlockedList>("blocklist.add", { site: "https://www.Reddit.com/r/all" }, APP);
    expect(list).toEqual({ sites: ["www.reddit.com"], removedFromFile: [] });
    expect(await readBlocklist()).toMatch(/^sites:\n {2}- www\.reddit\.com$/m);
    expect(await readBlocklist()).toMatch(/^categories: \[\]$/m);

    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: ["www.reddit.com"] }, dungeon: undefined });
    // A browser connecting later asks, and is told the same.
    expect(await ok<BlockingRules>("blocking.rules", {}, CHROME)).toEqual({
      alwaysBlocked: { sites: ["www.reddit.com"] },
      dungeon: undefined,
    });
  });

  test("refuses what is not a site, and writes nothing", async () => {
    const before = await readBlocklist();
    const reply = await send("blocklist.add", { site: "not a site" }, APP);
    expect(reply.kind).toBe("error");
    expect((reply.payload as { code: string }).code).toBe("invalid_site");
    expect(await readBlocklist()).toBe(before);
    expect(pushedRules()).toEqual([]);
  });

  test("a site already listed is not written twice, and pushes nothing new", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    const pushes = pushedRules().length;
    await ok("blocklist.add", { site: "REDDIT.com" }, APP);
    expect((await readBlocklist()).match(/reddit\.com/g)).toHaveLength(1);
    expect(pushedRules()).toHaveLength(pushes);
  });

  test("a site typed into the file by hand is blocked on the next rescan", async () => {
    await handEdit("---\nsites: [reddit.com, https://x.com/home]\ncategories: []\n---\n");
    expect(pushedRules().at(-1)?.alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);
    expect(await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).toEqual({
      sites: ["reddit.com", "x.com"],
      removedFromFile: [],
    });
  });
});

describe("removing a site has no effect yet", () => {
  test("deleting the line by hand leaves the site enforced, and the list says so", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    await ok("blocklist.add", { site: "x.com" }, APP);
    await handEdit("---\nsites: [x.com]\ncategories: []\n---\n");

    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);
    expect(pushedRules().at(-1)?.alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);
    expect(await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).toEqual({
      sites: ["reddit.com", "x.com"],
      removedFromFile: ["reddit.com"],
    });
  });

  test("emptying or deleting the file unblocks nothing", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    await handEdit("# nothing here\n");
    await rm(path.join(vault, BLOCKLIST));
    await scanVault(database, vault);
    refreshAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com"]);
  });

  test("adding a site the file lost puts it back in the file", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    await handEdit("---\nsites: []\ncategories: [adult]\n---\n");
    const list = await ok<AlwaysBlockedList>("blocklist.add", { site: "reddit.com" }, APP);
    expect(list.removedFromFile).toEqual([]);
    const content = await readBlocklist();
    expect(content).toContain("reddit.com");
    // The categories the user wrote are kept, untouched.
    expect(content).toMatch(/^categories: \[adult\]$/m);
  });

  test("there is no command that removes a site", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    const reply = await send("blocklist.remove", { site: "reddit.com" }, APP);
    expect((reply.payload as { code: string }).code).toBe("unknown_command");
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com"]);
  });
});

describe("with a Dungeon", () => {
  test("no Realm or Preset allowlist reopens an always-blocked site", async () => {
    // The Coding Realm allows youtube.com, which the Deep Preset blocks.
    await ok("blocklist.add", { site: "youtube.com" }, APP);
    const overview = await ok<DungeonOverview>("dungeon.state", {}, APP);
    expect(overview.alwaysBlocked).toEqual(["youtube.com"]);

    const state = await ok<DungeonState>("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 }, APP);
    expect(state.run?.rules.allowlist).not.toContain("youtube.com");
    expect(state.run?.rules.alwaysBlocked).toEqual(["youtube.com"]);
    expect(pushedRules().at(-1)?.alwaysBlocked.sites).toEqual(["youtube.com"]);
  });

  test("a site added mid-run is pushed with the run's rules, and outlasts the run", async () => {
    await ok<DungeonState>("dungeon.start", { realm: "Coding", minutes: 5 }, APP);
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    const pushed = pushedRules().at(-1);
    expect(pushed?.alwaysBlocked.sites).toEqual(["reddit.com"]);
    expect(pushed?.dungeon).toBeDefined();

    await ok("dungeon.end", {}, APP);
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: ["reddit.com"] }, dungeon: undefined });
  });

  test("a Soft Block added to the list mid-run can no longer be passed, and counts no Override", async () => {
    // The bootstrapped Deep Preset has reddit.com as a Soft Block.
    await ok<DungeonState>("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 }, APP);
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    const reply = await send(
      "blocking.pass",
      { host: "reddit.com", phrase: "I am choosing distraction over my goal" },
      CHROME,
    );
    expect((reply.payload as { code: string }).code).toBe("always_blocked");
    const state = await ok<DungeonState>("dungeon.state", {}, APP);
    expect(state.run?.overrides).toBe(0);
    expect(state.run?.passes).toEqual([]);
  });
});

describe("a lost cache", () => {
  test("rebuilds the enforced list from the file", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    database.close();
    database = new Database(":memory:");
    await migrateDatabase(database, SCHEMA_DIR);
    await rebuildIndex(database, vault);
    context = protocolContext();
    refreshAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com"]);
  });
});
