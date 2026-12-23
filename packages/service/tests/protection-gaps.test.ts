import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { DYNAMIC_RULES_FAULT, type ProtectionGap, type ProtocolEnvelope, rulesetFaultCode } from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { bootstrapVault } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import { createExtensionRegistry, type SocketConnection } from "../src/extensions.js";
import {
  createDedupCache,
  createEventLog,
  ErrorCodes,
  EVENTS,
  handleMessage,
  type ProtocolContext,
} from "../src/protocol.js";
import {
  checkProtectionGaps,
  createProtectionGapMonitor,
  type ProtectionGapContext,
  recoverProtectionGaps,
  stopWatchingProtectionGaps,
} from "../src/protection-gaps.js";

// Issue #22: Protection Gaps, driven through the protocol seam with a fake
// clock. Heartbeats arrive as `extension.heartbeat` commands; the Service's own
// beat is `checkProtectionGaps`; what the app sees is `protection.gap.list`
// and the `protection.gap` events.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const CHROME: SocketConnection = { id: "socket-chrome", client: "extension" };
const EDGE: SocketConnection = { id: "socket-edge", client: "extension" };
const START = Date.parse("2026-11-28T09:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

let root: string;
let vault: string;
let database: Database;
let clock: number;
let monitor: ProtectionGapContext;
let context: ProtocolContext;
let commandId = 0;

function buildContext(): void {
  const events = createEventLog();
  monitor = createProtectionGapMonitor({
    database,
    startedAt: clock,
    thresholdMs: 60_000,
    publish: (type, payload) => {
      events.seq += 1;
      events.buffer.push({ v: 1, id: String(events.seq), kind: "event", type, payload });
    },
  });
  context = {
    vault,
    database,
    onChange: () => {},
    logger: { tail: async () => "" },
    events,
    dedup: createDedupCache(),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () => serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    extensions: createExtensionRegistry(60_000),
    protectionGaps: monitor,
    now: () => clock,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-gaps-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  clock = START;
  buildContext();
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(type: string, payload: unknown, connection?: SocketConnection): Promise<ProtocolEnvelope> {
  commandId += 1;
  const replies = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `c${commandId}`, kind: "command", type, payload }),
    connection,
  );
  return replies[0]!;
}

function beat(connection: SocketConnection, browser: string, extra: Record<string, unknown> = {}) {
  return send("extension.heartbeat", { browser, version: "0.1.0", ...extra }, connection);
}

async function gaps(): Promise<ProtectionGap[]> {
  const reply = await send("protection.gap.list", {});
  expect(reply.kind).toBe("response");
  return (reply.payload as { gaps: ProtectionGap[] }).gaps;
}

/** Moves the clock in five-second steps, running the Service's beat at each. */
function advance(ms: number): void {
  const until = clock + ms;
  while (clock < until) {
    clock = Math.min(until, clock + 5_000);
    checkProtectionGaps(monitor, clock);
  }
}

function gapEvents(): ProtectionGap[] {
  return context.events.buffer
    .filter((event) => event.type === EVENTS.protectionGap)
    .map((event) => event.payload as ProtectionGap);
}

describe("no extension heartbeat", () => {
  test("silence longer than the threshold opens a gap dated from the last heartbeat", async () => {
    await beat(CHROME, "Chrome");
    advance(60_000);
    expect(await gaps()).toEqual([]);

    advance(5_000);
    expect(await gaps()).toEqual([
      {
        id: 1,
        kind: "no-extension",
        browser: "Chrome",
        code: undefined,
        detail: undefined,
        startedAt: iso(START),
        endedAt: undefined,
      },
    ]);
    expect(gapEvents()).toHaveLength(1);
  });

  test("the next heartbeat from the silent browser closes its gap", async () => {
    await beat(CHROME, "Chrome");
    advance(5 * 60_000);
    await beat(CHROME, "Chrome");

    const [gap] = await gaps();
    expect(gap).toMatchObject({ kind: "no-extension", browser: "Chrome", startedAt: iso(START), endedAt: iso(START + 5 * 60_000) });
    // Opened, then closed: the app hears both.
    expect(gapEvents().map((event) => event.endedAt)).toEqual([undefined, iso(START + 5 * 60_000)]);
  });

  test("a browser that loses its extension opens its own gap while another keeps beating", async () => {
    await beat(CHROME, "Chrome");
    await beat(EDGE, "Edge");
    for (let index = 0; index < 5; index += 1) {
      advance(20_000);
      await beat(EDGE, "Edge");
    }
    expect(await gaps()).toMatchObject([
      { kind: "no-extension", browser: "Chrome", startedAt: iso(START), endedAt: undefined },
    ]);
  });

  test("another browser's heartbeat does not close a silent browser's gap", async () => {
    await beat(CHROME, "Chrome");
    await beat(EDGE, "Edge");
    for (let index = 0; index < 5; index += 1) {
      advance(20_000);
      await beat(EDGE, "Edge");
    }
    await beat(EDGE, "Edge");
    expect(await gaps()).toMatchObject([{ browser: "Chrome", endedAt: undefined }]);

    await beat(CHROME, "Chrome");
    expect(await gaps()).toMatchObject([{ browser: "Chrome", endedAt: iso(clock) }]);
  });

  test("every browser going silent opens one gap each, not a shared one", async () => {
    await beat(CHROME, "Chrome");
    await beat(EDGE, "Edge");
    advance(65_000);
    const open = (await gaps()).filter((gap) => gap.endedAt === undefined);
    expect(open.map((gap) => gap.browser).sort()).toEqual(["Chrome", "Edge"]);
  });

  test("a suspended Service does not count the sleep against a silent browser either", async () => {
    await beat(CHROME, "Chrome");
    await beat(EDGE, "Edge");
    advance(20_000);
    clock += 8 * 60 * 60_000;
    checkProtectionGaps(monitor, clock);
    await beat(EDGE, "Edge");
    advance(30_000);
    expect(await gaps()).toEqual([]);
  });

  test("a Service that never hears an extension opens a gap from when it started watching", async () => {
    advance(65_000);
    expect(await gaps()).toMatchObject([{ kind: "no-extension", startedAt: iso(START), endedAt: undefined }]);
  });

  test("steady heartbeats never open one", async () => {
    for (let index = 0; index < 30; index += 1) {
      await beat(CHROME, "Chrome");
      advance(20_000);
    }
    expect(await gaps()).toEqual([]);
  });

  test("a suspended Service does not count the sleep as a gap", async () => {
    await beat(CHROME, "Chrome");
    advance(20_000);
    // The machine sleeps: no check runs for eight hours, then one does.
    clock += 8 * 60 * 60_000;
    checkProtectionGaps(monitor, clock);
    await beat(CHROME, "Chrome");
    advance(60_000);
    expect(await gaps()).toEqual([]);
  });

  test("a gap open at a suspension ends where the Service stopped watching", async () => {
    advance(65_000);
    const asleepAt = clock;
    clock += 8 * 60 * 60_000;
    await beat(CHROME, "Chrome");
    expect(await gaps()).toMatchObject([{ kind: "no-extension", startedAt: iso(START), endedAt: iso(asleepAt) }]);
  });
});

describe("Incognito access", () => {
  test("a browser reporting it off opens a gap for that browser, and reporting it on closes it", async () => {
    await beat(CHROME, "Chrome", { incognitoAllowed: false });
    await beat(EDGE, "Edge", { incognitoAllowed: true });
    expect(await gaps()).toMatchObject([{ kind: "incognito", browser: "Chrome", endedAt: undefined }]);

    clock += 20_000;
    await beat(CHROME, "Chrome", { incognitoAllowed: false });
    expect(await gaps()).toHaveLength(1);

    clock += 20_000;
    await beat(CHROME, "Chrome", { incognitoAllowed: true });
    expect(await gaps()).toMatchObject([
      { kind: "incognito", browser: "Chrome", startedAt: iso(START), endedAt: iso(START + 40_000) },
    ]);
  });

  test("a browser that goes silent ends its own gap at the last heartbeat that confirmed it", async () => {
    await beat(CHROME, "Chrome", { incognitoAllowed: false });
    await beat(EDGE, "Edge", { incognitoAllowed: true });
    for (let index = 0; index < 5; index += 1) {
      advance(20_000);
      await beat(EDGE, "Edge", { incognitoAllowed: true });
    }
    // Chrome's silence is its own gap now, so its Incognito gap is one of two.
    expect((await gaps()).find((gap) => gap.kind === "incognito")).toMatchObject({
      browser: "Chrome",
      endedAt: iso(START),
    });
  });

  test("a heartbeat that does not say leaves the record alone", async () => {
    await beat(CHROME, "Chrome");
    expect(await gaps()).toEqual([]);
  });
});

describe("faults reported by the extension", () => {
  const adult = rulesetFaultCode("adult");

  test("a ruleset that failed to enable is a gap until the extension stops reporting it", async () => {
    await beat(EDGE, "Edge", { faults: [{ code: adult, detail: "Rule count limit exceeded" }] });
    expect(await gaps()).toMatchObject([
      { kind: "fault", browser: "Edge", code: "ruleset:adult", detail: "Rule count limit exceeded", endedAt: undefined },
    ]);

    clock += 20_000;
    await beat(EDGE, "Edge", { faults: [] });
    expect(await gaps()).toMatchObject([{ kind: "fault", code: "ruleset:adult", endedAt: iso(START + 20_000) }]);
  });

  test("Chrome refusing the dynamic rules is a gap until an update succeeds", async () => {
    await beat(EDGE, "Edge", { faults: [{ code: DYNAMIC_RULES_FAULT, detail: "Rule count exceeded" }] });
    clock += 20_000;
    await beat(EDGE, "Edge", { faults: [{ code: DYNAMIC_RULES_FAULT, detail: "Rule count exceeded" }] });
    expect(await gaps()).toMatchObject([
      { kind: "fault", browser: "Edge", code: "dnr:dynamic", detail: "Rule count exceeded", endedAt: undefined },
    ]);
    clock += 5_000;
    await beat(EDGE, "Edge", { faults: [] });
    expect(await gaps()).toMatchObject([{ code: "dnr:dynamic", startedAt: iso(START), endedAt: iso(START + 25_000) }]);
  });

  test("a malformed fault list refuses the heartbeat", async () => {
    const reply = await beat(EDGE, "Edge", { faults: [{ code: "Has Spaces" }] });
    expect(reply).toMatchObject({ kind: "error", payload: { code: ErrorCodes.invalidPayload } });
    expect(await gaps()).toEqual([]);
  });
});

describe("Service lifetime", () => {
  test("stopping closes every open gap at the stop time", async () => {
    for (let index = 0; index < 6; index += 1) {
      await beat(CHROME, "Chrome", { incognitoAllowed: false });
      advance(20_000);
    }
    stopWatchingProtectionGaps(monitor, clock);
    expect(await gaps()).toMatchObject([
      { kind: "incognito", startedAt: iso(START), endedAt: iso(START + 2 * 60_000) },
    ]);
  });

  test("gaps survive a restart, and a crash's open gap closes at its last confirmation", async () => {
    advance(65_000);
    advance(30_000);
    const lastConfirmed = clock;
    // The Service dies without stopping; a new lifetime opens the same database.
    clock += 10 * 60_000;
    buildContext();
    expect(recoverProtectionGaps(monitor)).toBe(1);
    expect(await gaps()).toMatchObject([{ kind: "no-extension", startedAt: iso(START), endedAt: iso(lastConfirmed) }]);
  });

  test("gaps are kept out of the vault", async () => {
    const before = (await readdir(vault, { recursive: true })).sort();
    await beat(CHROME, "Chrome", { incognitoAllowed: false });
    advance(5 * 60_000);
    stopWatchingProtectionGaps(monitor, clock);
    expect((await readdir(vault, { recursive: true })).sort()).toEqual(before);
  });
});
