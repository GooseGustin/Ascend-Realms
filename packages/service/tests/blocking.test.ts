import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { BlockingRules, DungeonState, ProtocolEnvelope, SoftPassGrant } from "@ascend/shared";
import { createExtensionRegistry, recordHeartbeat, type SocketConnection } from "../src/extensions.js";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex } from "../src/indexer.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import {
  createDedupCache,
  createEventLog,
  dungeonContext,
  type EventLog,
  handleMessage,
  type ProtocolContext,
} from "../src/protocol.js";
import { recoverDungeon, tickDungeon } from "../src/dungeon.js";

// Blocking through the Service's protocol seam (issue #12): the rules every
// extension is pushed and can ask for, and the blocked attempts they report
// landing in the Session. A real bootstrapped vault, an in-memory cache and
// a hand-moved clock; what is asserted is what a browser or the user could
// observe — events, command replies and the day file.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const MINUTE = 60_000;
const START = new Date(2026, 10, 28, 14, 32, 0).getTime();
const DAY_FILE = "Core/Sessions/2026-11-28.md";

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
const EDGE: SocketConnection = { id: "socket-edge", client: "extension" };
const APP: SocketConnection = { id: "socket-app", client: "app" };

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let clock: number;
let commandId = 0;

function protocolContext(events: EventLog = createEventLog(200)): ProtocolContext {
  return {
    vault,
    database,
    logger: { tail: async () => "" },
    events,
    extensions: createExtensionRegistry(),
    dedup: createDedupCache(60_000),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    now: () => clock,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-blocking-"));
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
    JSON.stringify({ v: 1, id: `b${commandId}`, kind: "command", type, payload }),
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

async function startDeep(minutes = 50): Promise<DungeonState> {
  return ok<DungeonState>("dungeon.start", { realm: "Coding", preset: "Deep", minutes });
}

describe("rule pushing", () => {
  test("a Dungeon with a Preset pushes its Hard Blocks, with the Realm's allowlist taken out", async () => {
    const state = await startDeep();
    const pushed = pushedRules().at(-1);
    expect(pushed?.dungeon).toEqual({
      runId: state.run!.id,
      endsAt: START + 50 * MINUTE,
      rules: state.run!.rules,
      realm: "Coding",
      preset: "Deep",
      needsPhrase: true,
      passes: [],
    });
    // The bootstrapped Deep Preset blocks YouTube; the Coding Realm allows it.
    expect(pushed?.dungeon?.rules.hard).toEqual(["facebook.com", "instagram.com", "pinterest.com"]);
    expect(pushed?.dungeon?.rules.allowlist).toContain("youtube.com");
  });

  test("pushes the rules before the state, so browsers block before the panel says the run began", async () => {
    await startDeep();
    const types = context.events.buffer.map((event) => event.type);
    expect(types.indexOf("blocking.rules")).toBeLessThan(types.lastIndexOf("dungeon.state"));
  });

  test("every browser asking gets the same rules as the push", async () => {
    await startDeep();
    const chrome = await ok<BlockingRules>("blocking.rules", {}, CHROME);
    const edge = await ok<BlockingRules>("blocking.rules", {}, EDGE);
    expect(chrome).toEqual(pushedRules().at(-1)!);
    expect(edge).toEqual(chrome);
  });

  test("+5m pushes the new end time, since that is when each browser lets go on its own", async () => {
    await startDeep();
    await ok("dungeon.extend", { minutes: 5 });
    expect(pushedRules().at(-1)?.dungeon?.endsAt).toBe(START + 55 * MINUTE);
  });

  test("a Dungeon with no Preset applies no per-run blocking", async () => {
    await ok("dungeon.start", { realm: "Coding", minutes: 25 });
    const rules = (await ok<BlockingRules>("blocking.rules")).dungeon?.rules;
    expect(rules).toEqual({ alwaysBlocked: [], allowlist: [], hard: [], soft: [] });
  });

  test("lifts the rules when the run ends, early or on time", async () => {
    await startDeep();
    await ok("dungeon.end", { phrase: "I am choosing distraction over my goal" });
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined });
    expect((await ok<BlockingRules>("blocking.rules")).dungeon).toBeUndefined();

    await startDeep(30);
    clock += 30 * MINUTE;
    await tickDungeon(dungeonContext(context));
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined });
  });

  test("survive a Service restart: a resumed run is handed to reconnecting browsers unchanged", async () => {
    const before = await startDeep();
    // A new Service lifetime: a fresh event log over the same cache.
    context = protocolContext(createEventLog(200));
    clock += 10 * MINUTE;
    expect(await recoverDungeon(dungeonContext(context))).toBe("resumed");
    const after = await ok<BlockingRules>("blocking.rules", {}, CHROME);
    expect(after.dungeon).toEqual({
      runId: before.run!.id,
      endsAt: before.run!.endsAt,
      rules: before.run!.rules,
      realm: "Coding",
      preset: "Deep",
      needsPhrase: true,
      passes: [],
    });
  });
});

describe("blocked attempts", () => {
  test("from the extension are added to the run and written into the Session", async () => {
    const state = await startDeep(30);
    const runId = state.run!.id;
    expect(await ok("blocking.attempts", { runId, count: 2 }, CHROME)).toEqual({ counted: true });
    expect(await ok("blocking.attempts", { runId, count: 1 }, EDGE)).toEqual({ counted: true });
    const live = await ok<DungeonState>("dungeon.state");
    expect(live.run?.blockedAttempts).toBe(3);

    clock += 30 * MINUTE;
    await tickDungeon(dungeonContext(context));
    const file = await readFile(path.join(vault, DAY_FILE), "utf8");
    expect(file).toContain("- Blocked attempts: 3");
  });

  test("for another run are not counted against this one", async () => {
    await startDeep();
    expect(await ok("blocking.attempts", { runId: "an-old-run", count: 4 }, CHROME)).toEqual({ counted: false });
    expect((await ok<DungeonState>("dungeon.state")).run?.blockedAttempts).toBe(0);
  });

  test("with no run in progress are not counted", async () => {
    expect(await ok("blocking.attempts", { runId: "none", count: 1 }, CHROME)).toEqual({ counted: false });
  });

  test("may only come from the extension", async () => {
    const state = await startDeep();
    const fromApp = await send("blocking.attempts", { runId: state.run!.id, count: 5 }, APP);
    expect(fromApp.kind).toBe("error");
    expect((fromApp.payload as { code: string }).code).toBe("forbidden");
    const unknown = await send("blocking.attempts", { runId: state.run!.id, count: 5 });
    expect(unknown.kind).toBe("error");
  });

  test("refuse a count that is not a small whole number", async () => {
    const state = await startDeep();
    for (const count of [0, -1, 1.5, 1_001]) {
      const reply = await send("blocking.attempts", { runId: state.run!.id, count }, CHROME);
      expect((reply.payload as { code: string }).code).toBe("invalid_payload");
    }
  });
});

// A browser refusing its rules is reported as the `dnr:dynamic` fault in the
// heartbeat and recorded as a Protection Gap; see protection-gaps.test.ts.

describe("Soft Block passes", () => {
  const PHRASE = "I am choosing distraction over my goal";

  function pass(host: string, phrase: string | undefined, connection: SocketConnection = CHROME) {
    return send("blocking.pass", { host, ...(phrase === undefined ? {} : { phrase }) }, connection);
  }

  test("the Preset's phrase opens the site for ten minutes and pushes the pass to every browser", async () => {
    await startDeep();
    clock += 5 * MINUTE;
    const grant = await ok<SoftPassGrant>("blocking.pass", { host: "reddit.com", phrase: PHRASE }, CHROME);
    expect(grant.pass).toEqual({ host: "reddit.com", until: clock + 10 * MINUTE });
    // The pushed event is what Edge hears; the reply is what Chrome applies first.
    expect(pushedRules().at(-1)?.dungeon?.passes).toEqual([grant.pass]);
    expect(grant.rules).toEqual(pushedRules().at(-1)!);
    expect((await ok<BlockingRules>("blocking.rules", {}, EDGE)).dungeon?.passes).toEqual([grant.pass]);
  });

  test("a wrong phrase opens nothing and counts nothing", async () => {
    await startDeep();
    const before = pushedRules().length;
    for (const phrase of ["let me in", "", undefined]) {
      const reply = await pass("reddit.com", phrase);
      expect((reply.payload as { code: string }).code).toBe("wrong_phrase");
    }
    expect(pushedRules()).toHaveLength(before);
    const live = await ok<DungeonState>("dungeon.state");
    expect(live.run?.passes).toEqual([]);
    expect(live.run?.overrides).toBe(0);
  });

  test("forgives spacing in the phrase, as ending early does", async () => {
    await startDeep();
    const reply = await pass("reddit.com", "  I am choosing   distraction over my goal ");
    expect(reply.kind).toBe("response");
  });

  test("expire on the Service clock and are pushed away, bringing the challenge back", async () => {
    await startDeep();
    await ok("blocking.pass", { host: "x.com", phrase: PHRASE }, CHROME);
    clock += 10 * MINUTE - 1_000;
    await tickDungeon(dungeonContext(context));
    expect(pushedRules().at(-1)?.dungeon?.passes).toHaveLength(1);

    clock += 1_000;
    await tickDungeon(dungeonContext(context));
    expect(pushedRules().at(-1)?.dungeon?.passes).toEqual([]);
    expect((await ok<BlockingRules>("blocking.rules", {}, EDGE)).dungeon?.passes).toEqual([]);
    // The run itself carries on: only the pass ended.
    expect((await ok<DungeonState>("dungeon.state")).run?.status).toBe("running");
  });

  test("each pass counts one Override, written into the Session", async () => {
    await startDeep(30);
    await ok("blocking.pass", { host: "reddit.com", phrase: PHRASE }, CHROME);
    clock += 10 * MINUTE;
    await tickDungeon(dungeonContext(context));
    await ok("blocking.pass", { host: "reddit.com", phrase: PHRASE }, EDGE);
    await ok("blocking.pass", { host: "x.com", phrase: PHRASE }, EDGE);
    expect((await ok<DungeonState>("dungeon.state")).run?.overrides).toBe(3);

    clock = START + 30 * MINUTE;
    await tickDungeon(dungeonContext(context));
    const file = await readFile(path.join(vault, DAY_FILE), "utf8");
    expect(file).toContain("- Overrides: 3");
  });

  test("asking again while the site is open grants nothing new and counts nothing", async () => {
    await startDeep();
    const first = await ok<SoftPassGrant>("blocking.pass", { host: "reddit.com", phrase: PHRASE }, CHROME);
    clock += 2 * MINUTE;
    const second = await ok<SoftPassGrant>("blocking.pass", { host: "reddit.com", phrase: PHRASE }, EDGE);
    expect(second.pass).toEqual(first.pass);
    expect((await ok<DungeonState>("dungeon.state")).run?.overrides).toBe(1);
  });

  test("refuse a Hard Block, an unlisted site and a run with nothing to pass", async () => {
    const none = await pass("reddit.com", PHRASE);
    expect((none.payload as { code: string }).code).toBe("no_dungeon");
    await startDeep();
    for (const host of ["facebook.com", "github.com", "not a host"]) {
      const reply = await pass(host, PHRASE);
      expect((reply.payload as { code: string }).code).toBe("not_soft_block");
    }
    expect((await ok<DungeonState>("dungeon.state")).run?.overrides).toBe(0);
  });

  test("may only come from the extension", async () => {
    await startDeep();
    const reply = await pass("reddit.com", PHRASE, APP);
    expect((reply.payload as { code: string }).code).toBe("forbidden");
  });

  test("end with the run, and are lifted with its rules", async () => {
    await startDeep();
    await ok("blocking.pass", { host: "reddit.com", phrase: PHRASE }, CHROME);
    await ok("dungeon.end", { phrase: PHRASE });
    expect(pushedRules().at(-1)).toEqual({ alwaysBlocked: { sites: [], categories: [] }, dungeon: undefined });
    // The pass and the early end are both Overrides.
    const last = (await ok<DungeonState>("dungeon.state")).last;
    expect(last?.overrides).toBe(2);
  });

  test("survive a Service restart while open, and a restart past their time closes them", async () => {
    await startDeep();
    const grant = await ok<SoftPassGrant>("blocking.pass", { host: "reddit.com", phrase: PHRASE }, CHROME);
    context = protocolContext(createEventLog(200));
    clock += 3 * MINUTE;
    await recoverDungeon(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).dungeon?.passes).toEqual([grant.pass]);

    context = protocolContext(createEventLog(200));
    clock += 10 * MINUTE;
    await recoverDungeon(dungeonContext(context));
    expect((await ok<BlockingRules>("blocking.rules", {}, CHROME)).dungeon?.passes).toEqual([]);
  });
});

describe("blocking failures", () => {
  test("have no command of their own", async () => {
    const reply = await send("blocking.failed", { error: "x" }, EDGE);
    expect((reply.payload as { code: string }).code).toBe("unknown_command");
  });
});
