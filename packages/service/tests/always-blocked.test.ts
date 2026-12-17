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
import { refreshAlwaysBlocked, tickAlwaysBlocked } from "../src/blocking.js";
import { type CredentialStore, memoryCredentialStore } from "../src/credentials.js";

// The Always-Blocked List through the Service's protocol seam (issues #15 and
// #16): a real bootstrapped vault, an in-memory cache, a fake credential
// store and a hand-moved clock. What is asserted is what a browser or the
// user could observe — the rules each extension is pushed or can ask for,
// the list Focus settings shows, and Core/Blocklist.md itself.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const START = new Date(2026, 10, 28, 14, 32, 0).getTime();
const BLOCKLIST = "Core/Blocklist.md";
const DAY = 24 * 60 * 60 * 1000;
const PASSPHRASE = "correct horse battery";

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
let credentials: CredentialStore;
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
    credentials,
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
  credentials = memoryCredentialStore();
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
    expect(list).toEqual({ sites: ["www.reddit.com"], categories: [], pending: [], passphrase: { set: false } });
    expect(await readBlocklist()).toMatch(/^sites:\n {2}- www\.reddit\.com$/m);
    expect(await readBlocklist()).toMatch(/^categories: \[\]$/m);

    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: ["www.reddit.com"], categories: [] }, dungeon: undefined });
    // A browser connecting later asks, and is told the same.
    expect(await ok<BlockingRules>("blocking.rules", {}, CHROME)).toEqual({
      alwaysBlocked: { sites: ["www.reddit.com"], categories: [] },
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
      categories: [],
      pending: [],
      passphrase: { set: false },
    });
  });
});

describe("a hand edit never unblocks", () => {
  test("deleting the line leaves the site enforced, as a Pending Removal awaiting the passphrase", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    await ok("blocklist.add", { site: "x.com" }, APP);
    await handEdit("---\nsites: [x.com]\ncategories: []\n---\n");

    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);
    expect(pushedRules().at(-1)?.alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);
    expect(await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).toEqual({
      sites: ["reddit.com", "x.com"],
      categories: [],
      pending: [{ kind: "site", entry: "reddit.com", requestedAt: clock }],
      passphrase: { set: false },
    });

    // However long it waits, a removal nobody authorised never applies.
    clock += 30 * DAY;
    await tickAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);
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
    expect(list.pending).toEqual([]);
    const content = await readBlocklist();
    expect(content).toContain("reddit.com");
    // The categories the user wrote are kept, untouched.
    expect(content).toMatch(/^categories: \[adult\]$/m);
  });

  test("writing a deleted line back by hand drops its Pending Removal", async () => {
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    await handEdit("---\nsites: []\ncategories: []\n---\n");
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).pending).toHaveLength(1);
    await handEdit("---\nsites: [reddit.com]\ncategories: []\n---\n");
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).pending).toEqual([]);
  });
});

describe("the Lock Passphrase", () => {
  test("is kept only as a hash in the credential store, never in the vault or SQLite", async () => {
    const list = await ok<AlwaysBlockedList>("passphrase.set", { passphrase: PASSPHRASE, holder: "self" }, APP);
    expect(list.passphrase).toEqual({ set: true, holder: "self" });

    const hash = await credentials.get();
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain(PASSPHRASE);
    expect(await Bun.password.verify(PASSPHRASE, hash!)).toBe(true);

    // Nothing the Service writes carries it: not the database, not the vault.
    const dump = JSON.stringify(
      database
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .flatMap((row) => database.query(`SELECT * FROM "${(row as { name: string }).name}"`).all()),
    );
    expect(dump).not.toContain(PASSPHRASE);
    expect(dump).not.toContain(hash!);
    expect(await readBlocklist()).not.toContain(PASSPHRASE);
  });

  test("records a trusted person as the holder", async () => {
    const list = await ok<AlwaysBlockedList>("passphrase.set", { passphrase: PASSPHRASE, holder: "trusted" }, APP);
    expect(list.passphrase).toEqual({ set: true, holder: "trusted" });
  });

  test("cannot be changed or replaced once set", async () => {
    await ok("passphrase.set", { passphrase: PASSPHRASE, holder: "trusted" }, APP);
    const before = await credentials.get();
    const reply = await send("passphrase.set", { passphrase: "something-else", holder: "self" }, APP);
    expect((reply.payload as { code: string }).code).toBe("lock_already_set");
    expect(await credentials.get()).toBe(before);
  });

  test("refuses one that is too short, or a holder it does not know", async () => {
    expect(((await send("passphrase.set", { passphrase: "short", holder: "self" }, APP)).payload as { code: string }).code).toBe(
      "invalid_passphrase",
    );
    expect(((await send("passphrase.set", { passphrase: PASSPHRASE, holder: "me" }, APP)).payload as { code: string }).code).toBe(
      "invalid_payload",
    );
    expect(await credentials.get()).toBeUndefined();
  });

  test("is never set or used by the extension", async () => {
    const reply = await send("passphrase.set", { passphrase: PASSPHRASE, holder: "self" }, CHROME);
    expect((reply.payload as { code: string }).code).toBe("forbidden");
    expect(await credentials.get()).toBeUndefined();
  });
});

describe("removing a site", () => {
  beforeEach(async () => {
    await ok("passphrase.set", { passphrase: PASSPHRASE, holder: "self" }, APP);
    await ok("blocklist.add", { site: "reddit.com" }, APP);
    await ok("blocklist.add", { site: "x.com" }, APP);
  });

  test("needs the passphrase, then applies 24 hours later; until then the site stays enforced", async () => {
    const list = await ok<AlwaysBlockedList>("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
    expect(list.pending).toEqual([{ kind: "site", entry: "reddit.com", requestedAt: clock, effectiveAt: clock + DAY }]);
    expect(list.sites).toEqual(["reddit.com", "x.com"]);
    // The file no longer asks for it: the vault records the request.
    expect(await readBlocklist()).not.toContain("reddit.com");
    expect(await readBlocklist()).toContain("x.com");

    clock += DAY - 1_000;
    await tickAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com", "x.com"]);

    clock += 1_000;
    const pushes = pushedRules().length;
    expect(await tickAlwaysBlocked(dungeonContext(context))).toEqual({ removed: ["reddit.com"], recovered: false });
    expect(pushedRules()).toHaveLength(pushes + 1);
    expect(pushedRules().at(-1)?.alwaysBlocked.sites).toEqual(["x.com"]);
    expect(await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).toEqual({
      sites: ["x.com"],
      categories: [],
      pending: [],
      passphrase: { set: true, holder: "self" },
    });

    // The rescan after it lands sees nothing to do.
    await handEdit(await readBlocklist());
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["x.com"]);
  });

  test("a wrong passphrase changes nothing, not even the file", async () => {
    const before = await readBlocklist();
    const reply = await send("blocklist.remove", { site: "reddit.com", passphrase: "not the passphrase" }, APP);
    expect((reply.payload as { code: string }).code).toBe("wrong_passphrase");
    expect(await readBlocklist()).toBe(before);
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).pending).toEqual([]);
  });

  test("is refused for a site that is not on the list", async () => {
    const reply = await send("blocklist.remove", { site: "example.com", passphrase: PASSPHRASE }, APP);
    expect((reply.payload as { code: string }).code).toBe("not_blocked");
  });

  test("asking twice never moves the time it lands", async () => {
    await ok("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
    const first = clock;
    clock += 60 * 60 * 1000;
    const list = await ok<AlwaysBlockedList>("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
    expect(list.pending[0]?.effectiveAt).toBe(first + DAY);
  });

  test("is the app's alone", async () => {
    const reply = await send("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, CHROME);
    expect((reply.payload as { code: string }).code).toBe("forbidden");
  });

  test("a hand-deleted line waits for the passphrase, and its 24 hours start only once it is entered", async () => {
    await handEdit("---\nsites: [x.com]\ncategories: []\n---\n");
    const seen = clock;
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).pending).toEqual([
      { kind: "site", entry: "reddit.com", requestedAt: seen },
    ]);

    clock += 2 * DAY;
    await tickAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toContain("reddit.com");

    const authorised = clock;
    const list = await ok<AlwaysBlockedList>("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
    expect(list.pending).toEqual([
      { kind: "site", entry: "reddit.com", requestedAt: seen, effectiveAt: authorised + DAY },
    ]);
    clock = authorised + DAY;
    await tickAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["x.com"]);
  });

  test("with no passphrase set, a removal is refused until one is", async () => {
    await credentials.clear();
    const reply = await send("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
    expect((reply.payload as { code: string }).code).toBe("lock_not_set");
    expect(await readBlocklist()).toContain("reddit.com");
  });
});

describe("cancelling a Pending Removal", () => {
  beforeEach(async () => {
    await ok("passphrase.set", { passphrase: PASSPHRASE, holder: "self" }, APP);
    await ok("blocklist.add", { site: "reddit.com" }, APP);
  });

  test("restores the entry to the file and drops the removal, which then never lands", async () => {
    await ok("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
    clock += DAY / 2;
    const list = await ok<AlwaysBlockedList>("blocklist.cancel", { site: "reddit.com" }, APP);
    expect(list.pending).toEqual([]);
    expect(await readBlocklist()).toMatch(/^ {2}- reddit\.com$/m);

    clock += DAY;
    expect(await tickAlwaysBlocked(dungeonContext(context))).toEqual({ removed: [], recovered: false });
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com"]);
  });

  test("works on a hand-deleted line too, and needs no passphrase", async () => {
    await handEdit("---\nsites: []\ncategories: [adult]\n---\n");
    const list = await ok<AlwaysBlockedList>("blocklist.cancel", { site: "reddit.com" }, APP);
    expect(list.pending).toEqual([]);
    const content = await readBlocklist();
    expect(content).toContain("reddit.com");
    expect(content).toMatch(/^categories: \[adult\]$/m);
  });

  test("is refused for a site with no Pending Removal", async () => {
    const reply = await send("blocklist.cancel", { site: "reddit.com" }, APP);
    expect((reply.payload as { code: string }).code).toBe("not_pending");
  });
});

describe("recovering a forgotten passphrase", () => {
  beforeEach(async () => {
    await ok("passphrase.set", { passphrase: PASSPHRASE, holder: "trusted" }, APP);
    await ok("blocklist.add", { site: "reddit.com" }, APP);
  });

  test("starts a 7-day wait, shown in the list, then clears the passphrase so a new one can be set", async () => {
    const started = clock;
    const list = await ok<AlwaysBlockedList>("passphrase.recover", {}, APP);
    expect(list.passphrase).toEqual({ set: true, holder: "trusted", recoveryEndsAt: started + 7 * DAY });

    // Asking again never moves the end, and the old passphrase works meanwhile.
    clock += DAY;
    await ok("passphrase.recover", {}, APP);
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).passphrase.recoveryEndsAt).toBe(started + 7 * DAY);

    clock = started + 7 * DAY - 1_000;
    expect((await tickAlwaysBlocked(dungeonContext(context))).recovered).toBe(false);
    expect(await credentials.get()).toBeDefined();
    const early = await send("passphrase.set", { passphrase: "a new passphrase", holder: "self" }, APP);
    expect((early.payload as { code: string }).code).toBe("lock_already_set");

    clock += 1_000;
    expect((await tickAlwaysBlocked(dungeonContext(context))).recovered).toBe(true);
    expect(await credentials.get()).toBeUndefined();
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).passphrase).toEqual({ set: false });

    // Recovery unblocks nothing by itself; a removal still needs a passphrase and 24 hours.
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.sites).toEqual(["reddit.com"]);
    await ok("passphrase.set", { passphrase: "a new passphrase", holder: "self" }, APP);
    const removal = await ok<AlwaysBlockedList>("blocklist.remove", { site: "reddit.com", passphrase: "a new passphrase" }, APP);
    expect(removal.pending[0]?.effectiveAt).toBe(clock + DAY);
  });

  test("is refused when there is no passphrase to recover", async () => {
    await credentials.clear();
    const reply = await send("passphrase.recover", {}, APP);
    expect((reply.payload as { code: string }).code).toBe("lock_not_set");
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
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: ["reddit.com"], categories: [] }, dungeon: undefined });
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

describe("categories (issue #17)", () => {
  test("adding one writes it under categories: and switches it on in every browser at once", async () => {
    const list = await ok<AlwaysBlockedList>("blocklist.add", { category: "Adult" }, APP);
    expect(list).toEqual({ sites: [], categories: ["adult"], pending: [], passphrase: { set: false } });
    expect(await readBlocklist()).toMatch(/^categories:\n {2}- adult$/m);
    expect(await readBlocklist()).toMatch(/^sites: \[\]$/m);
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: [], categories: ["adult"] }, dungeon: undefined });
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.categories).toEqual(["adult"]);
  });

  test("a category the extension has no list for is refused, and writes nothing", async () => {
    const before = await readBlocklist();
    const reply = await send("blocklist.add", { category: "gambling" }, APP);
    expect((reply.payload as { code: string }).code).toBe("invalid_category");
    expect(await readBlocklist()).toBe(before);
    expect(pushedRules()).toEqual([]);
  });

  test("naming both a site and a category is refused", async () => {
    const reply = await send("blocklist.add", { site: "reddit.com", category: "adult" }, APP);
    expect((reply.payload as { code: string }).code).toBe("invalid_payload");
  });

  test("typed into the file by hand, it is enforced on the next rescan; unknown names are ignored", async () => {
    await handEdit("---\nsites: []\ncategories: [adult, gambling]\n---\n");
    expect(pushedRules().at(-1)?.alwaysBlocked.categories).toEqual(["adult"]);
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).categories).toEqual(["adult"]);
  });

  test("a hand-deleted category stays enforced, as a Pending Removal awaiting the passphrase", async () => {
    await ok("blocklist.add", { category: "adult" }, APP);
    await handEdit("---\nsites: []\ncategories: []\n---\n");
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.categories).toEqual(["adult"]);
    expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).pending).toEqual([
      { kind: "category", entry: "adult", requestedAt: clock },
    ]);
    clock += 30 * DAY;
    await tickAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.categories).toEqual(["adult"]);
  });

  describe("removing one", () => {
    beforeEach(async () => {
      await ok("passphrase.set", { passphrase: PASSPHRASE, holder: "self" }, APP);
      await ok("blocklist.add", { site: "reddit.com" }, APP);
      await ok("blocklist.add", { category: "adult" }, APP);
    });

    test("needs the passphrase, then switches it off 24 hours later", async () => {
      const wrong = await send("blocklist.remove", { category: "adult", passphrase: "not the passphrase" }, APP);
      expect((wrong.payload as { code: string }).code).toBe("wrong_passphrase");
      expect(await readBlocklist()).toMatch(/^ {2}- adult$/m);

      const list = await ok<AlwaysBlockedList>("blocklist.remove", { category: "adult", passphrase: PASSPHRASE }, APP);
      expect(list.categories).toEqual(["adult"]);
      expect(list.pending).toEqual([{ kind: "category", entry: "adult", requestedAt: clock, effectiveAt: clock + DAY }]);
      const content = await readBlocklist();
      expect(content).not.toMatch(/adult/);
      expect(content).toContain("reddit.com");

      clock += DAY - 1_000;
      await tickAlwaysBlocked(dungeonContext(context));
      expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.categories).toEqual(["adult"]);

      clock += 1_000;
      expect(await tickAlwaysBlocked(dungeonContext(context))).toEqual({ removed: ["adult"], recovered: false });
      expect(pushedRules().at(-1)?.alwaysBlocked).toEqual({ sites: ["reddit.com"], categories: [] });
      expect((await ok<AlwaysBlockedList>("blocklist.list", {}, APP)).pending).toEqual([]);
    });

    test("a site's Pending Removal and a category's are separate", async () => {
      // Cancelling the site's removal says nothing about the category, which has none.
      await ok("blocklist.remove", { site: "reddit.com", passphrase: PASSPHRASE }, APP);
      const list = await ok<AlwaysBlockedList>("blocklist.cancel", { site: "reddit.com" }, APP);
      expect(list.pending).toEqual([]);
      const reply = await send("blocklist.cancel", { category: "adult" }, APP);
      expect((reply.payload as { code: string }).code).toBe("not_pending");
    });

    test("cancelling writes it back under categories: and it never lands", async () => {
      await ok("blocklist.remove", { category: "adult", passphrase: PASSPHRASE }, APP);
      const list = await ok<AlwaysBlockedList>("blocklist.cancel", { category: "adult" }, APP);
      expect(list.pending).toEqual([]);
      expect(await readBlocklist()).toMatch(/^categories:\n {2}- adult$/m);
      clock += 2 * DAY;
      expect(await tickAlwaysBlocked(dungeonContext(context))).toEqual({ removed: [], recovered: false });
      expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.categories).toEqual(["adult"]);
    });

    test("is the app's alone", async () => {
      const reply = await send("blocklist.remove", { category: "adult", passphrase: PASSPHRASE }, CHROME);
      expect((reply.payload as { code: string }).code).toBe("forbidden");
    });
  });

  test("rides a Dungeon's pushes and outlasts the run", async () => {
    await ok("blocklist.add", { category: "adult" }, APP);
    await ok<DungeonState>("dungeon.start", { realm: "Coding", minutes: 5 }, APP);
    expect(pushedRules().at(-1)?.alwaysBlocked.categories).toEqual(["adult"]);
    await ok("dungeon.end", {}, APP);
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: [], categories: ["adult"] }, dungeon: undefined });
  });

  test("a lost cache rebuilds it from the file", async () => {
    await ok("blocklist.add", { category: "adult" }, APP);
    database.close();
    database = new Database(":memory:");
    await migrateDatabase(database, SCHEMA_DIR);
    await rebuildIndex(database, vault);
    context = protocolContext();
    refreshAlwaysBlocked(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).alwaysBlocked.categories).toEqual(["adult"]);
  });
});
