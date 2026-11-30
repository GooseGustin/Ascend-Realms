import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { DungeonOverview, DungeonState, Preset, ProtocolEnvelope, SessionRecord } from "@ascend/shared";
import { resolveEffectiveRules } from "@ascend/shared";
import { createExtensionRegistry } from "../src/extensions.js";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex } from "../src/indexer.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import {
  createDedupCache,
  createEventLog,
  dungeonContext,
  handleMessage,
  type ProtocolContext,
} from "../src/protocol.js";
import {
  appendSession,
  type DungeonContext,
  MAX_MINUTES,
  recoverDungeon,
  renderSession,
  tickDungeon,
} from "../src/dungeon.js";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";

// The Dungeon through its public seam: socket commands with an injected
// clock, a real bootstrapped vault on disk and an in-memory cache. What is
// asserted is what the user could see — the state the panel draws, the
// events pushed, and the Session section in the day file.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const MINUTE = 60_000;
const PHRASE = "I am choosing distraction over my goal";

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let clock: number;
/** The fake monotonic clock: it moves with `clock` except when a test sets the wall clock. */
let mono: number;
let commandId = 0;

/** 14:32 local time on a fixed day, so the Session heading is predictable in any time zone. */
const START = new Date(2026, 10, 28, 14, 32, 0).getTime();
const DAY_FILE = "Core/Sessions/2026-11-28.md";

const CODING_REALM = `---
realm: Coding
kind: realm
number: 2
presets: [Deep]
default-preset: Deep
allowlist: [github.com, reddit.com]
---

# Coding
`;

function protocolContext(events = createEventLog(100)): ProtocolContext {
  return {
    vault,
    database,
    logger: { tail: async () => "" },
    events,
    extensions: createExtensionRegistry(),
    dedup: createDedupCache(60_000),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () =>
      serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    now: () => clock,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-dungeon-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  await mkdir(path.join(vault, "Coding"), { recursive: true });
  await writeFile(path.join(vault, "Coding", ".realm.md"), CODING_REALM, "utf8");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  clock = START;
  mono = 0;
  context = protocolContext();
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(type: string, payload: Record<string, unknown> = {}): Promise<ProtocolEnvelope> {
  commandId += 1;
  const replies = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `c${commandId}`, kind: "command", type, payload }),
  );
  expect(replies).toHaveLength(1);
  return replies[0]!;
}

/** Sends a command that must succeed, and returns the state it answered with. */
async function ok(type: string, payload: Record<string, unknown> = {}): Promise<DungeonState> {
  const reply = await send(type, payload);
  if (reply.kind !== "response") throw new Error(`${type} failed: ${JSON.stringify(reply.payload)}`);
  return reply.payload as DungeonState;
}

async function failure(type: string, payload: Record<string, unknown> = {}): Promise<string> {
  const reply = await send(type, payload);
  expect(reply.kind).toBe("error");
  return (reply.payload as { code: string }).code;
}

function advance(minutes: number): void {
  clock += minutes * MINUTE;
  mono += minutes * MINUTE;
}

/** How often `beat` ticks: well inside the gap that reads as a suspension. */
const BEAT_MS = 30_000;

/** The Dungeon as the Service's one-second clock sees it, with the monotonic source. */
function ticking(): DungeonContext {
  return { ...dungeonContext(context), monotonic: () => mono };
}

/**
 * Lets time pass the way it does in a Service that is awake: the clock ticks
 * every few seconds. Returns the record of a run a tick ended, if any did.
 */
async function beat(minutes: number): Promise<SessionRecord | undefined> {
  let ended: SessionRecord | undefined;
  for (let elapsed = 0; elapsed < minutes * MINUTE; elapsed += BEAT_MS) {
    clock += BEAT_MS;
    mono += BEAT_MS;
    ended = (await tickDungeon(ticking())) ?? ended;
  }
  return ended;
}

async function dayFile(): Promise<string> {
  return readFile(path.join(vault, DAY_FILE), "utf8");
}

describe("the launcher's data", () => {
  test("dungeon.state lists the Presets from Core/Presets.md and starts idle", async () => {
    const overview = (await ok("dungeon.state")) as DungeonOverview;
    expect(overview.run).toBeUndefined();
    expect(overview.last).toBeUndefined();
    expect(overview.now).toBe(START);
    expect(overview.presets.map((preset) => preset.name)).toEqual(["Deep"]);
    expect(overview.presets[0]?.suggestedMinutes).toBe(50);
  });
});

describe("effective rules", () => {
  const deep: Preset = {
    name: "Deep",
    allowlist: ["docs.rs"],
    blocklist: ["facebook.com", "reddit.com", "youtube.com", "x.com"],
    hard: ["facebook.com"],
    soft: ["reddit.com", "x.com"],
    phrase: PHRASE,
    suggestedMinutes: 50,
  };

  test("unite the Realm and Preset allowlists and drop allowed sites from the blocklists", () => {
    const rules = resolveEffectiveRules(["github.com", "reddit.com"], deep);
    expect(rules.allowlist).toEqual(["docs.rs", "github.com", "reddit.com"]);
    expect(rules.hard).toEqual(["facebook.com", "youtube.com"]);
    expect(rules.soft).toEqual(["x.com"]);
  });

  test("never let an allowlist reopen an always-blocked site", () => {
    const rules = resolveEffectiveRules(["github.com"], deep, ["github.com"]);
    expect(rules.alwaysBlocked).toEqual(["github.com"]);
    expect(rules.allowlist).not.toContain("github.com");
  });

  test("with no Preset, apply only the Always-Blocked List", () => {
    expect(resolveEffectiveRules(["github.com"], undefined)).toEqual({
      alwaysBlocked: [],
      allowlist: [],
      hard: [],
      soft: [],
    });
  });

  test("are fixed on the run at start", async () => {
    const state = await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    expect(state.run?.rules.allowlist).toEqual(["github.com", "reddit.com"]);
    expect(state.run?.rules.hard).toEqual(["facebook.com", "instagram.com", "pinterest.com", "youtube.com"]);
    expect(state.run?.rules.soft).toEqual(["x.com"]);
  });
});

describe("the lifecycle", () => {
  test("start fixes the Realm, the Preset and the end time", async () => {
    const state = await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    expect(state.run).toMatchObject({
      realm: "Coding",
      preset: "Deep",
      status: "running",
      startedAt: START,
      endsAt: START + 50 * MINUTE,
      needsPhrase: true,
    });
    // The phrase stays in the Service; the panel only learns that one is needed.
    expect(JSON.stringify(state)).not.toContain(PHRASE);
  });

  test("a second start while one runs is refused", async () => {
    await ok("dungeon.start", { realm: "Coding", minutes: 25 });
    expect(await failure("dungeon.start", { realm: "Core", minutes: 25 })).toBe("dungeon_running");
  });

  test("an unknown Realm, Preset or duration is refused", async () => {
    expect(await failure("dungeon.start", { realm: "Nowhere", minutes: 25 })).toBe("unknown_realm");
    expect(await failure("dungeon.start", { realm: "Core", preset: "Shallow", minutes: 25 })).toBe(
      "unknown_preset",
    );
    expect(await failure("dungeon.start", { realm: "Core", minutes: 0 })).toBe("invalid_duration");
    expect(await failure("dungeon.pause")).toBe("no_dungeon");
  });

  test("pausing keeps the end time and each pause is an Interruption", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    advance(10);
    const paused = await ok("dungeon.pause");
    expect(paused.run?.status).toBe("paused");
    expect(paused.run?.endsAt).toBe(START + 50 * MINUTE);
    advance(4);
    const resumed = await ok("dungeon.resume");
    expect(resumed.run?.status).toBe("running");
    expect(resumed.run?.endsAt).toBe(START + 50 * MINUTE);
    advance(6);
    await ok("dungeon.pause");
    advance(1);
    const again = await ok("dungeon.resume");
    expect(again.run?.interruptions).toBe(2);
    expect(again.run?.pausedMs).toBe(5 * MINUTE);
  });

  test("+5m is free and moves the end time", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    const state = await ok("dungeon.extend", {});
    expect(state.run?.endsAt).toBe(START + 55 * MINUTE);
    expect(state.run?.overrides).toBe(0);
  });

  test("shortening needs the phrase and counts as an Override", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    expect(await failure("dungeon.shorten", { minutes: 5 })).toBe("wrong_phrase");
    expect(await failure("dungeon.shorten", { minutes: 5, phrase: "let me out" })).toBe("wrong_phrase");
    const state = await ok("dungeon.shorten", { minutes: 5, phrase: `  ${PHRASE} ` });
    expect(state.run?.endsAt).toBe(START + 45 * MINUTE);
    expect(state.run?.overrides).toBe(1);
  });

  test("shortening past now ends the run early, at now", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 10 });
    advance(8);
    const state = await ok("dungeon.shorten", { minutes: 5, phrase: PHRASE });
    expect(state.run).toBeUndefined();
    expect(state.last).toMatchObject({ reason: "ended-early", focusMinutes: 8, overrides: 1 });
  });

  test("ending early needs the phrase, counts an Override and writes the Session", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    advance(20);
    expect(await failure("dungeon.end", { phrase: "wrong" })).toBe("wrong_phrase");
    const state = await ok("dungeon.end", { phrase: PHRASE });
    expect(state.run).toBeUndefined();
    expect(state.last).toMatchObject({
      realm: "Coding",
      preset: "Deep",
      reason: "ended-early",
      focusMinutes: 20,
      overrides: 1,
      path: DAY_FILE,
    });
    expect(await dayFile()).toContain("## Session — 14:32–14:52 (Coding · Deep)");
  });

  test("a run with no Preset ends early without a phrase, still as an Override", async () => {
    const started = await ok("dungeon.start", { realm: "Core", minutes: 25 });
    expect(started.run?.needsPhrase).toBe(false);
    advance(5);
    const state = await ok("dungeon.end", {});
    expect(state.last?.preset).toBeUndefined();
    expect(state.last).toMatchObject({ overrides: 1, focusMinutes: 5 });
    expect(await dayFile()).toContain("## Session — 14:32–14:37 (Core)");
  });

  test("dismissing the summary returns to the launcher", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 25 });
    await ok("dungeon.end", {});
    const state = await ok("dungeon.dismiss");
    expect(state.last).toBeUndefined();
    expect(state.run).toBeUndefined();
  });
});

describe("the Service clock", () => {
  test("ends the run on its own at the end time and appends the Session", async () => {
    const events = createEventLog(100);
    context = protocolContext(events);
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    advance(10);
    await ok("dungeon.pause");
    advance(4);
    await ok("dungeon.resume");
    // The clock beats on past the end; the run ends at its fixed end time.
    const ended = await beat(37);
    expect(ended).toMatchObject({
      reason: "completed",
      endedAt: START + 50 * MINUTE,
      focusMinutes: 46,
      interruptions: 1,
      overrides: 0,
    });

    expect(await dayFile()).toBe(
      [
        "# 2026-11-28",
        "",
        "## Session — 14:32–15:22 (Coding · Deep)",
        "",
        "- Focus minutes: 46",
        "- Interruptions: 1",
        "- Overrides: 0",
        "- Blocked attempts: 0",
        "",
      ].join("\n"),
    );

    const types = events.buffer.map((event) => event.type);
    expect(types).toContain("session.written");
    expect(types.at(-1)).toBe("dungeon.state");
    const state = await ok("dungeon.state");
    expect(state.run).toBeUndefined();
    expect(state.last?.id).toBe(ended!.id);
  });

  test("a run paused at its end time loses the paused stretch from focus", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 30 });
    advance(20);
    await ok("dungeon.pause");
    const ended = await beat(15);
    // Running out while paused is not a completed run.
    expect(ended).toMatchObject({
      reason: "paused",
      focusMinutes: 20,
      interruptions: 1,
      endedAt: START + 30 * MINUTE,
    });
  });

  test("a tick before the end time changes nothing", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 30 });
    expect(await beat(29)).toBeUndefined();
    expect((await ok("dungeon.state")).run?.status).toBe("running");
  });

  test("a second run the same day is appended below the first", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 10 });
    await beat(10);
    advance(5);
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 10 });
    await beat(10);
    const content = await dayFile();
    expect(content.match(/^## Session/gm)).toHaveLength(2);
    expect(content.indexOf("14:32–14:42 (Core)")).toBeLessThan(content.indexOf("14:47–14:57 (Coding · Deep)"));
  });
});

describe("a Service restart", () => {
  test("resumes a run whose end time has not passed", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    advance(10);
    await ok("dungeon.pause");
    advance(2);
    // A new context over the same cache is what a restarted Service is.
    context = protocolContext();
    expect(await recoverDungeon(dungeonContext(context))).toBe("resumed");
    const state = await ok("dungeon.state");
    expect(state.run).toMatchObject({ status: "paused", endsAt: START + 50 * MINUTE, interruptions: 1 });
    await expect(readFile(path.join(vault, DAY_FILE), "utf8")).rejects.toThrow();
  });

  test("closes a run whose end time passed, at the last moment it was seen", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 50 });
    // The clock beats through the first half hour, keeping the heartbeat fresh…
    for (let minute = 0; minute < 30; minute += 1) {
      advance(1);
      await tickDungeon(dungeonContext(context));
    }
    // …then the Service dies, and comes back long after the end time.
    advance(120);
    context = protocolContext();
    expect(await recoverDungeon(dungeonContext(context))).toBe("closed");
    const state = await ok("dungeon.state");
    expect(state.run).toBeUndefined();
    expect(state.last).toMatchObject({ reason: "recovered", focusMinutes: 30, endedAt: START + 30 * MINUTE });
    expect(await dayFile()).toContain("## Session — 14:32–15:02 (Coding · Deep)");
  });

  test("with nothing running, recovery does nothing", async () => {
    expect(await recoverDungeon(dungeonContext(context))).toBe("none");
  });

  test("never appends the same Session twice", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 10 });
    const ended = (await beat(10)) as SessionRecord;
    // Replaying the write, as a crash between the append and clearing the run would.
    expect(await appendSession(vault, ended)).toBe(false);
    expect((await dayFile()).match(/^## Session/gm)).toHaveLength(1);
  });
});

// Issue #48: an ended run whose Session is not yet on disk, and time the
// Service did not see pass.
describe("an ended run whose Session is not written yet", () => {
  /** Makes the day file unwritable by putting a folder where it belongs. */
  async function blockDayFile(): Promise<void> {
    await mkdir(path.join(vault, DAY_FILE), { recursive: true });
  }

  async function unblockDayFile(): Promise<void> {
    await rm(path.join(vault, DAY_FILE), { recursive: true, force: true });
  }

  test("is written before another run starts", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 30 });
    advance(10);
    await blockDayFile();
    // The run ends, but its Session cannot be written.
    expect((await send("dungeon.end")).kind).toBe("error");
    await unblockDayFile();

    const state = await ok("dungeon.start", { realm: "Coding", minutes: 25 });
    expect(state.run?.realm).toBe("Coding");
    expect(await dayFile()).toContain("## Session — 14:32–14:42 (Core)");
  });

  test("refuses a new run while the Session still cannot be written, and keeps the old one", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 30 });
    advance(10);
    await blockDayFile();
    await send("dungeon.end");
    expect(await failure("dungeon.start", { realm: "Coding", minutes: 25 })).toBe("session_unwritten");

    await unblockDayFile();
    advance(1);
    await tickDungeon(dungeonContext(context));
    expect(await dayFile()).toContain("## Session — 14:32–14:42 (Core)");
  });

  test("a write still in flight never clears the run started after it", async () => {
    const events = createEventLog(200);
    context = protocolContext(events);
    await ok("dungeon.start", { realm: "Core", minutes: 10 });
    await beat(9.5);
    clock += BEAT_MS;
    mono += BEAT_MS;
    // The tick that ends the run is still writing when the next run starts.
    const ending = tickDungeon(ticking());
    const started = ok("dungeon.start", { realm: "Coding", minutes: 25 });
    await Promise.all([ending, started]);

    const state = await ok("dungeon.state");
    expect(state.run?.realm).toBe("Coding");
    expect(state.last).toBeUndefined();
    const rules = events.buffer.filter((event) => event.type === "blocking.rules");
    expect((rules.at(-1)?.payload as { dungeon?: { realm: string } }).dungeon?.realm).toBe("Coding");
    expect(await dayFile()).toContain("(Core)");
  });

  test("is written once, however many retries overlap", async () => {
    const events = createEventLog(200);
    context = protocolContext(events);
    await ok("dungeon.start", { realm: "Core", minutes: 30 });
    advance(10);
    await blockDayFile();
    await send("dungeon.end");
    await unblockDayFile();
    advance(1);
    // Two retries at once, as a write slower than the retry interval allows.
    const dungeon = dungeonContext(context);
    await Promise.all([tickDungeon(dungeon), tickDungeon(dungeon)]);
    expect((await dayFile()).match(/^## Session/gm)).toHaveLength(1);
    expect(events.buffer.filter((event) => event.type === "session.written")).toHaveLength(1);
  });
});

describe("time the Service did not see pass", () => {
  test("a sleep past the end closes the run at the last moment it was seen, not as completed", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 60 });
    await beat(10);
    // The laptop sleeps three hours; both clocks moved, but no tick ran.
    advance(180);
    const ended = await tickDungeon(ticking());
    expect(ended).toMatchObject({ reason: "abandoned", focusMinutes: 10, endedAt: START + 10 * MINUTE });
    expect((await ok("dungeon.state")).run).toBeUndefined();
  });

  test("a sleep inside the run keeps it going but does not count the sleep as focus", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 60 });
    await beat(10);
    advance(20);
    expect(await tickDungeon(ticking())).toBeUndefined();
    const state = await ok("dungeon.state");
    expect(state.run).toMatchObject({ status: "running", endsAt: START + 60 * MINUTE });

    const ended = await beat(30);
    expect(ended).toMatchObject({ reason: "completed", focusMinutes: 40 });
  });

  test("a wall clock set forward does not end the run", async () => {
    const events = createEventLog(200);
    context = protocolContext(events);
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 60 });
    await beat(10);
    // Someone sets the clock two hours ahead; only a second really passed.
    clock += 120 * MINUTE + 1_000;
    mono += 1_000;
    expect(await tickDungeon(ticking())).toBeUndefined();

    const state = await ok("dungeon.state");
    expect(state.run).toMatchObject({ status: "running", endsAt: START + 180 * MINUTE });
    // Every browser hears the moved end time, so none drops its rules.
    const rules = events.buffer.filter((event) => event.type === "blocking.rules").at(-1);
    expect((rules?.payload as { dungeon?: { endsAt: number } }).dungeon?.endsAt).toBe(START + 180 * MINUTE);

    const ended = await beat(50);
    expect(ended).toMatchObject({ reason: "completed", focusMinutes: 60 });
  });

  test("a wall clock set back does not lengthen the run", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 60 });
    await beat(10);
    clock -= 30 * MINUTE;
    mono += 1_000;
    clock += 1_000;
    await tickDungeon(ticking());
    expect((await ok("dungeon.state")).run?.endsAt).toBe(START + 30 * MINUTE);
  });

  test("a restart before the end does not count the downtime as focus", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: 50 });
    await beat(10);
    // The Service is down for five minutes.
    advance(5);
    context = protocolContext();
    expect(await recoverDungeon(dungeonContext(context))).toBe("resumed");
    const ended = await beat(35);
    expect(ended).toMatchObject({ reason: "completed", focusMinutes: 45 });
  });
});

describe("the length of a run", () => {
  test("+5m cannot take a run past the longest a Dungeon may last", async () => {
    await ok("dungeon.start", { realm: "Core", minutes: MAX_MINUTES - 5 });
    expect((await ok("dungeon.extend", { minutes: 5 })).run?.endsAt).toBe(START + MAX_MINUTES * MINUTE);
    expect(await failure("dungeon.extend", { minutes: 5 })).toBe("invalid_duration");
  });
});

describe("renderSession", () => {
  test("names the Realm alone when the run had no Preset", () => {
    const text = renderSession({
      id: "x",
      realm: "Writing",
      preset: undefined,
      startedAt: START,
      endedAt: START + 25 * MINUTE,
      focusMinutes: 25,
      interruptions: 0,
      overrides: 0,
      blockedAttempts: 0,
      reason: "completed",
      path: DAY_FILE,
    });
    expect(text.split("\n")[0]).toBe("## Session — 14:32–14:57 (Writing)");
  });
});

describe("the socket", () => {
  test("dungeon commands are listed for the socket", async () => {
    const { COMMANDS } = await import("../src/protocol.js");
    expect(COMMANDS).toContain("dungeon.start");
    expect(COMMANDS).toContain("dungeon.end");
  });
});

describe("the HTTP routes the app tab uses", () => {
  const PORT = 45997;
  const ORIGIN = `http://127.0.0.1:${PORT}`;

  async function call(method: string, route: string, body?: unknown): Promise<Response> {
    return handleRequest(
      new Request(`${ORIGIN}${route}`, {
        method,
        headers: { origin: ORIGIN, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      {
        config: { environment: "development", vault, portPreferences: [] },
        vault,
        database,
        cacheDirectory: path.join(vault, ".ascend-dev"),
        configDir: path.join(root, "config"),
        logger: { tail: async () => "" },
        auth: createAuthState("dungeon-token"),
        startedAt: 0,
        appDistDirectory: path.join(root, "dist"),
        extensions: createExtensionRegistry(),
        getPort: () => PORT,
        stop: async () => {},
      },
    );
  }

  test("run the same commands as the socket", async () => {
    const overview = (await (await call("GET", "/api/dungeon")).json()) as DungeonOverview;
    expect(overview.presets.map((preset) => preset.name)).toEqual(["Deep"]);

    const started = await call("POST", "/api/dungeon/start", { realm: "Core", preset: "Deep", minutes: 25 });
    expect(started.status).toBe(200);
    expect(((await started.json()) as DungeonState).run?.preset).toBe("Deep");

    const wrong = await call("POST", "/api/dungeon/end", { phrase: "no" });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { code: string }).code).toBe("wrong_phrase");

    const ended = await call("POST", "/api/dungeon/end", { phrase: PHRASE });
    expect(((await ended.json()) as DungeonState).last?.path).toMatch(/^Core\/Sessions\/\d{4}-\d{2}-\d{2}\.md$/);
  });
});
