import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { CAPTURE_COMMAND, type DungeonState, type PanelContext,type ProtocolEnvelope, type QuickStartPlan, type Task } from "@ascend/shared";
import { createExtensionRegistry, type SocketConnection } from "../src/extensions.js";
import { rebuildIndex } from "../src/indexer.js";
import { listInbox } from "../src/inbox.js";
import { migrateDatabase } from "../src/migrate.js";
import { serviceState } from "../src/operations.js";
import { createDedupCache, createEventLog, handleMessage, type ProtocolContext } from "../src/protocol.js";
import { bootstrapVault } from "../src/vault.js";
import { writeViewState } from "../src/view-state.js";

// Issue #19: what the browser's side panel asks of the Service, at the
// protocol seam. The panel's worker relays these commands; the Service cannot
// tell it from any other extension socket.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const EXTENSION: SocketConnection = { id: "socket-ext", client: "extension" };
const MINUTE = 60_000;
const PHRASE = "I am choosing distraction over my goal";
/** 10:00 local on a fixed day, so "today" is predictable in any time zone. */
const NOW = new Date(2026, 11, 23, 10, 0, 0).getTime();
const TODAY = "2026-12-23";
const DAILY = `Core/Daily/${TODAY}.md`;

const CODING_REALM = `---
realm: Coding
kind: realm
number: 2
presets: [Deep]
default-preset: Deep
allowlist: [github.com, Reddit.com]
---

# Coding
`;

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let clock: number;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-sidepanel-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  await mkdir(path.join(vault, "Coding"), { recursive: true });
  await writeFile(path.join(vault, "Coding", ".realm.md"), CODING_REALM, "utf8");
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  clock = NOW;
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
    now: () => clock,
  };
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(type: string, payload: Record<string, unknown> = {}): Promise<ProtocolEnvelope> {
  counter += 1;
  const [reply] = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `s${counter}`, kind: "command", type, payload }),
    EXTENSION,
  );
  return reply!;
}

async function ok<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const reply = await send(type, payload);
  if (reply.kind !== "response") throw new Error(`${type} failed: ${JSON.stringify(reply.payload)}`);
  return reply.payload as T;
}

async function code(type: string, payload: Record<string, unknown> = {}): Promise<string> {
  const reply = await send(type, payload);
  expect(reply.kind).toBe("error");
  return (reply.payload as { code: string }).code;
}

describe("panel.context", () => {
  test("is none while no Realm is in front", async () => {
    expect((await ok<PanelContext>("panel.context")).realm).toBeNull();
  });

  test("is none for a Realm the vault no longer has", async () => {
    writeViewState(database, { realm: "Gone" });
    expect((await ok<PanelContext>("panel.context")).realm).toBeNull();
  });

  test("returns the app's Realm with its three tokens", async () => {
    await writeFile(
      path.join(vault, "Coding", ".realm.md"),
      CODING_REALM.replace("---\n\n#", 'view:\n  background: "#1d4475"\n  accent: "#3b82f6"\n  typography: mono\n---\n\n#'),
      "utf8",
    );
    await rebuildIndex(database, vault);
    writeViewState(database, { realm: "Coding" });
    const { realm } = await ok<PanelContext>("panel.context");
    expect(realm).toEqual({ path: "Coding", name: "Coding", wash: "#1d4475", accent: "#3b82f6", font: "mono" });
  });

  test("a Realm with no view block has no tokens, so the panel keeps its own", async () => {
    writeViewState(database, { realm: "Coding" });
    const { realm } = await ok<PanelContext>("panel.context");
    expect(realm).toEqual({ path: "Coding", name: "Coding", wash: null, accent: null, font: null });
  });
});

describe("quick-start", () => {
  test("offers nothing before any Dungeon has run", async () => {
    expect((await ok<{ plan: QuickStartPlan | null }>("dungeon.quick")).plan).toBeNull();
    expect(await code("dungeon.quick.start")).toBe("no_quick_start");
  });

  test("offers the last start's Realm, Preset and duration with its effective allowlist", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 35 });
    const { plan } = await ok<{ plan: QuickStartPlan | null }>("dungeon.quick");
    expect(plan?.realm).toBe("Coding");
    expect(plan?.preset).toBe("Deep");
    expect(plan?.minutes).toBe(35);
    // The Realm's list united with the Preset's, normalised and sorted, as the run fixes it.
    expect(plan?.allowlist).toEqual(expect.arrayContaining(["github.com", "reddit.com"]));
    expect(plan?.allowlist).toEqual([...(plan?.allowlist ?? [])].sort());
  });

  test("starts a run with the same settings once the last one has ended and been dismissed", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 35 });
    await ok("dungeon.end", { phrase: PHRASE });
    await ok("dungeon.dismiss");
    const started = await ok<DungeonState>("dungeon.quick.start");
    expect(started.run?.realm).toBe("Coding");
    expect(started.run?.preset).toBe("Deep");
    expect(started.run?.endsAt).toBe(NOW + 35 * MINUTE);
    // The rules the run fixed are the ones the panel showed.
    const { plan } = await ok<{ plan: QuickStartPlan | null }>("dungeon.quick");
    expect(started.run?.rules.allowlist).toEqual(plan?.allowlist ?? []);
  });

  test("is refused while a run is going", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 25 });
    expect(await code("dungeon.quick.start")).toBe("dungeon_running");
  });

  test("is not offered when the Preset has since gone", async () => {
    await ok("dungeon.start", { realm: "Coding", preset: "Deep", minutes: 25 });
    await ok("dungeon.end", { phrase: PHRASE });
    await ok("note.save", { path: "Core/Presets.md", content: "---\npresets: []\n---\n\n# Presets\n" });
    expect((await ok<{ plan: QuickStartPlan | null }>("dungeon.quick")).plan).toBeNull();
  });
});

describe("today's Tasks", () => {
  async function saveDaily(lines: string[]): Promise<void> {
    await ok("note.save", { path: DAILY, content: `# ${TODAY}\n\n## Plan\n${lines.join("\n")}\n` });
  }

  const tasks = async () => (await ok<{ date: string; tasks: Task[] }>("daily.tasks")).tasks;

  test("lists the open lines of today's Daily Note", async () => {
    await saveDaily(["- [ ] write the report", "- [x] already done", "- [ ] book the dentist"]);
    const reply = await ok<{ date: string; tasks: Task[] }>("daily.tasks");
    expect(reply.date).toBe(TODAY);
    expect(reply.tasks.map((task) => task.text)).toEqual(["write the report", "book the dentist"]);
  });

  test("is empty, not an error, before today's note exists", async () => {
    expect(await tasks()).toEqual([]);
  });

  test("ticking a parent runs the completion cascade over its subtasks", async () => {
    await saveDaily(["- [ ] ship it", "  - [ ] write notes", "  - [ ] tag the release", "- [ ] other"]);
    const [parent] = await tasks();
    expect(parent?.text).toBe("ship it");
    await ok("task.complete", { path: parent!.path, line: parent!.line, done: true });
    const body = await readFile(path.join(vault, DAILY), "utf8");
    expect(body).toContain("- [x] ship it");
    expect(body).toContain("- [x] write notes");
    expect(body).toContain("- [x] tag the release");
    expect((await tasks()).map((task) => task.text)).toEqual(["other"]);
  });

  // Issue #131: the list follows the Realm in front, which the Service decides.
  type Today = { date: string; realm: string | null; tasks: Task[]; others: number };

  async function plan(realm: string, text: string): Promise<void> {
    const made = await ok<Task>("task.create", { realm, text });
    await ok("task.commit", { path: made.path, blockId: made.blockId, date: TODAY });
  }

  test("with no Realm in front it lists everything and counts no others", async () => {
    await plan("Coding", "from coding");
    await plan("Core", "from core");
    const reply = await ok<Today>("daily.tasks");
    expect(reply.realm).toBeNull();
    expect(reply.tasks.map((task) => task.text).sort()).toEqual(["from coding", "from core"]);
    expect(reply.others).toBe(0);
  });

  test("lists only the active Realm's Tasks and counts the others", async () => {
    await plan("Coding", "from coding");
    await plan("Core", "from core one");
    await plan("Core", "from core two");
    writeViewState(database, { realm: "Coding" });
    const reply = await ok<Today>("daily.tasks");
    expect(reply.realm).toBe("Coding");
    expect(reply.tasks.map((task) => task.text)).toEqual(["from coding"]);
    expect(reply.others).toBe(2);
  });

  test("a subtask follows its parent's Realm, and a loose Daily line shows in every Realm", async () => {
    await plan("Core", "core parent");
    const body = await readFile(path.join(vault, DAILY), "utf8");
    await ok("note.save", {
      path: DAILY,
      content: `${body.trimEnd()}\n  - [ ] core child\n- [ ] typed by hand\n`,
    });
    writeViewState(database, { realm: "Coding" });
    const coding = await ok<Today>("daily.tasks");
    expect(coding.tasks.map((task) => task.text)).toEqual(["typed by hand"]);
    expect(coding.others).toBe(2);
    writeViewState(database, { realm: "Core" });
    const core = await ok<Today>("daily.tasks");
    expect(core.tasks.map((task) => task.text)).toEqual(["core parent", "core child", "typed by hand"]);
    expect(core.others).toBe(0);
  });

  test("daily.task.add puts a Task for the active Realm in Today's Daily Note and in the list at once", async () => {
    writeViewState(database, { realm: "Coding" });
    await ok("daily.task.add", { text: "fix the parser" });
    const reply = await ok<Today>("daily.tasks");
    expect(reply.tasks.map((task) => task.text)).toEqual(["fix the parser"]);
    expect(reply.tasks[0]?.path).toBe(DAILY);
    expect(await readFile(path.join(vault, "Coding", "Tasks.md"), "utf8")).toContain("- [ ] fix the parser ^");
    // It is Coding's, so another Realm counts it rather than lists it.
    writeViewState(database, { realm: "Core" });
    const other = await ok<Today>("daily.tasks");
    expect(other.tasks).toEqual([]);
    expect(other.others).toBe(1);
  });

  test("daily.task.add falls back to Core when no Realm is in front, and refuses empty text", async () => {
    await ok("daily.task.add", { text: "loose end" });
    expect(await readFile(path.join(vault, "Core", "Tasks.md"), "utf8")).toContain("loose end");
    expect(await code("daily.task.add", {})).toBe("invalid_payload");
  });

  test("a Task added then ticked leaves the list", async () => {
    await ok("daily.task.add", { text: "quick one" });
    const [added] = (await ok<Today>("daily.tasks")).tasks;
    await ok("task.complete", { path: added!.path, line: added!.line, done: true });
    expect((await ok<Today>("daily.tasks")).tasks).toEqual([]);
  });
});

describe("Quick-capture", () => {
  test("a typed line goes through capture.add and shows up in Triage", async () => {
    const reply = await send(CAPTURE_COMMAND, { kind: "text", text: "call the landlord" });
    expect(reply.kind).toBe("response");
    const items = await listInbox({ vault, cacheDirectory: root, database });
    expect(items.map((item) => item.text).join("\n")).toContain("call the landlord");
  });
});
