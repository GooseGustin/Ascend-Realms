import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { CalendarRange, ProtocolEnvelope } from "@ascend/shared";
import { rebuildIndex } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { serviceState } from "../src/operations.js";
import { createDedupCache, createEventLog, handleMessage, type ProtocolContext } from "../src/protocol.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { bootstrapVault } from "../src/vault.js";
import { writeViewState } from "../src/view-state.js";
import { renderSession } from "../src/dungeon.js";

// Issue #148: `calendar.range` at the protocol seam. Notes are written to a
// real vault and indexed, so the expansion runs over what the indexer stored.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
// 2026-12-21 is a Monday.
const FROM = "2026-12-21";
const TO = "2026-12-27";

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-calendar-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  for (const realm of ["Coding", "Writing"]) {
    await mkdir(path.join(vault, realm), { recursive: true });
    await writeFile(path.join(vault, realm, ".realm.md"), `---\nrealm: ${realm}\nkind: realm\n---\n\n# ${realm}\n`, "utf8");
  }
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
    now: () => 0,
  };
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function write(relative: string, content: string): Promise<void> {
  const file = path.join(vault, ...relative.split("/"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

async function reply(payload: Record<string, unknown>): Promise<ProtocolEnvelope> {
  await rebuildIndex(database, vault);
  counter += 1;
  const [envelope] = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `c${counter}`, kind: "command", type: "calendar.range", payload }),
  );
  return envelope!;
}

async function range(payload: Record<string, unknown> = {}): Promise<CalendarRange> {
  const envelope = await reply({ from: FROM, to: TO, scope: "all", ...payload });
  if (envelope.kind !== "response") throw new Error(JSON.stringify(envelope.payload));
  return envelope.payload as CalendarRange;
}

const texts = (result: CalendarRange, date: string) => result.days[date]?.tasks.map((t) => t.text);

describe("calendar.range", () => {
  test("answers every date in the range, empty days included", async () => {
    const result = await range();
    expect(Object.keys(result.days)).toEqual([
      "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27",
    ]);
    expect(result.days[FROM]).toEqual({ tasks: [], sessions: [], blocks: [] });
  });

  test("a one-off planned Task is on its date only, with its time, length and block id", async () => {
    await write("Coding/Tasks.md", "- [ ] 09:30+45m Review PR @2026-12-23 ^abc123\n- [ ] Later @2027-01-05\n");
    const result = await range();
    expect(texts(result, "2026-12-23")).toEqual(["Review PR"]);
    expect(result.days["2026-12-23"]?.tasks[0]).toMatchObject({
      kind: "planned",
      path: "Coding/Tasks.md",
      line: 1,
      blockId: "abc123",
      time: "09:30",
      durationMinutes: 45,
      done: false,
      realm: "Coding",
    });
    expect(Object.values(result.days).flatMap((d) => d.tasks)).toHaveLength(1);
  });

  test("a Task in a Daily Note is on that note's date", async () => {
    await write("Core/Daily/2026-12-22.md", "# 2026-12-22\n\n- [ ] typed by hand\n- [x] finished one\n");
    const result = await range();
    expect(texts(result, "2026-12-22")).toEqual(["typed by hand", "finished one"]);
    expect(result.days["2026-12-22"]?.tasks.map((t) => [t.kind, t.done])).toEqual([["daily", false], ["daily", true]]);
  });

  test("a planned Task also committed to its Daily Note is shown once", async () => {
    await write("Coding/Tasks.md", "- [ ] Ship @2026-12-23 ^abc123\n");
    await write("Core/Daily/2026-12-23.md", "# 2026-12-23\n\n- [x] Ship @2026-12-23 ^abc123\n");
    const result = await range();
    expect(result.days["2026-12-23"]?.tasks).toHaveLength(1);
    expect(result.days["2026-12-23"]?.tasks[0]).toMatchObject({ kind: "planned", done: true });
  });

  test("a repeating Task is expanded across the range, and a ticked Daily copy marks only that occurrence done", async () => {
    await write("Coding/Tasks.md", "- [ ] Gym @mon @wed @fri @2026-12-01 ^gym001\n");
    await write("Core/Daily/2026-12-23.md", "# 2026-12-23\n\n- [x] Gym @mon @wed @fri @2026-12-01 ^gym001\n");
    await write("Core/Daily/2026-12-25.md", "# 2026-12-25\n\n- [ ] Gym @mon @wed @fri @2026-12-01 ^gym001\n");
    const result = await range();
    const gym = (date: string) => result.days[date]?.tasks.map((t) => [t.kind, t.done]);
    expect(gym("2026-12-21")).toEqual([["repeat", false]]);
    expect(gym("2026-12-22")).toEqual([]);
    expect(gym("2026-12-23")).toEqual([["repeat", true]]);
    expect(gym("2026-12-25")).toEqual([["repeat", false]]);
    expect(texts(result, "2026-12-21")).toEqual(["Gym"]);
  });

  test("a rule stops after its @until and flags the last occurrence as ended", async () => {
    await write("Coding/Tasks.md", "- [ ] Standup @daily @2026-12-01 @until2026-12-23 ^std001\n");
    const result = await range();
    expect(Object.entries(result.days).filter(([, d]) => d.tasks.length > 0).map(([date]) => date)).toEqual([
      "2026-12-21", "2026-12-22", "2026-12-23",
    ]);
    expect(result.days["2026-12-22"]?.tasks[0]?.ended).toBe(false);
    expect(result.days["2026-12-23"]?.tasks[0]).toMatchObject({ ended: true, until: "2026-12-23" });
  });

  test("a rule that needs a start date produces no occurrences and is listed apart", async () => {
    await write("Coding/Tasks.md", "- [ ] Water plants @weekly ^plt001\n");
    const result = await range();
    expect(Object.values(result.days).flatMap((d) => d.tasks)).toEqual([]);
    expect(result.needsStart).toHaveLength(1);
    expect(result.needsStart[0]).toMatchObject({ text: "Water plants", needsStart: true });
  });

  test("a rule that needs a start date takes it from its first Daily commit", async () => {
    await write("Coding/Tasks.md", "- [ ] Water plants @weekly ^plt001\n");
    await write("Core/Daily/2026-12-22.md", "# 2026-12-22\n\n- [ ] Water plants @weekly ^plt001\n");
    const result = await range();
    expect(result.needsStart).toEqual([]);
    expect(result.days["2026-12-22"]?.tasks.map((t) => t.kind)).toEqual(["repeat"]);
  });

  test("Sessions show on the date they started, with Realm, Preset, minutes and end reason", async () => {
    const at = (h: number, m: number) => new Date(2026, 11, 22, h, m).getTime();
    const base = { id: "r", interruptions: 0, overrides: 0, blockedAttempts: 0, path: "Core/Sessions/2026-12-22.md" };
    const text = [
      "# 2026-12-22\n",
      renderSession({ ...base, realm: "Coding", preset: "Deep", startedAt: at(14, 32), endedAt: at(14, 52), focusMinutes: 20, reason: "completed" }),
      renderSession({ ...base, realm: "Writing", preset: undefined, startedAt: at(16, 0), endedAt: at(16, 10), focusMinutes: 8, reason: "ended-early" }),
    ].join("\n");
    await write("Core/Sessions/2026-12-22.md", text);
    const result = await range();
    expect(result.days["2026-12-22"]?.sessions).toEqual([
      { realm: "Coding", preset: "Deep", start: "14:32", end: "14:52", focusMinutes: 20, reason: "completed", path: "Core/Sessions/2026-12-22.md" },
      { realm: "Writing", preset: null, start: "16:00", end: "16:10", focusMinutes: 8, reason: "ended-early", path: "Core/Sessions/2026-12-22.md" },
    ]);
    expect(result.days["2026-12-21"]?.sessions).toEqual([]);
  });

  test("no Schedule.md means no blocks", async () => {
    const result = await range();
    expect(Object.values(result.days).every((d) => d.blocks.length === 0)).toBe(true);
  });

  const SCHEDULE = [
    "# Schedule",
    "",
    "- 23:00-07:00 Sleep @daily",
    "",
    "## Coding",
    "- 09:00-10:30 Deep work @mon @wed",
    "",
    "## Writing",
    "- 14:00-15:00 Draft @2026-12-22",
    "",
    "## Nowhere",
    "- 08:00-09:00 Ghost @daily",
    "",
  ].join("\n");

  test("Schedule blocks are expanded onto their dates with Realm, source line and overnight", async () => {
    await write("Core/Schedule.md", SCHEDULE);
    const result = await range();
    const monday = result.days["2026-12-21"]?.blocks.map((b) => [b.start, b.title, b.realm, b.sourceLine]);
    expect(monday).toEqual([["09:00", "Deep work", "Coding", 6], ["23:00", "Sleep", null, 3]]);
    expect(result.days["2026-12-21"]?.blocks[1]).toMatchObject({ overnight: true, durationMinutes: 480, warning: false });
    expect(result.days["2026-12-22"]?.blocks.map((b) => b.title)).toEqual(["Draft", "Sleep"]);
    expect(result.days["2026-12-22"]?.blocks.some((b) => b.title === "Ghost")).toBe(false);
  });

  test("scope realm keeps that Realm's blocks and the ones above any heading, never an unknown heading's", async () => {
    await write("Core/Schedule.md", SCHEDULE);
    writeViewState(database, { realm: "Writing" });
    const result = await range({ scope: "realm" });
    const titles = Object.values(result.days).flatMap((d) => d.blocks.map((b) => b.title));
    expect(new Set(titles)).toEqual(new Set(["Sleep", "Draft"]));
  });
});

describe("calendar.range scope", () => {
  beforeEach(async () => {
    await write("Coding/Tasks.md", "- [ ] code thing @2026-12-22 ^cod001\n");
    await write("Writing/Tasks.md", "- [ ] write thing @2026-12-22 ^wri001\n");
    await write("Core/Misc.md", "- [ ] core thing @2026-12-22 ^cor001\n");
    await write(
      "Core/Daily/2026-12-22.md",
      "# 2026-12-22\n\n- [ ] code copy ^cod002\n- [ ] typed by hand\n",
    );
    await write("Coding/Notes.md", "- [ ] code copy ^cod002\n");
  });

  test("scope all shows every Realm", async () => {
    const result = await range({ scope: "all" });
    expect(result.realm).toBeNull();
    expect(texts(result, "2026-12-22")?.sort()).toEqual(
      ["code copy", "code thing", "core thing", "typed by hand", "write thing"],
    );
  });

  test("scope realm follows the Realm in front: its own paths and Daily lines it owns or nobody owns, never Core's", async () => {
    writeViewState(database, { realm: "Coding" });
    const result = await range({ scope: "realm" });
    expect(result.realm).toBe("Coding");
    expect(texts(result, "2026-12-22")?.sort()).toEqual(["code copy", "code thing", "typed by hand"]);
  });

  test("scope realm with no Realm in front filters nothing, as daily.tasks does", async () => {
    const result = await range({ scope: "realm" });
    expect(result.realm).toBeNull();
    expect(texts(result, "2026-12-22")).toHaveLength(5);
  });

  test("Sessions are filtered to the Realm in front", async () => {
    const at = new Date(2026, 11, 22, 9, 0).getTime();
    const base = { id: "r", interruptions: 0, overrides: 0, blockedAttempts: 0, path: "Core/Sessions/2026-12-22.md", preset: undefined, startedAt: at, endedAt: at + 60_000, focusMinutes: 1, reason: "completed" as const };
    await write(
      "Core/Sessions/2026-12-22.md",
      `# 2026-12-22\n\n${renderSession({ ...base, realm: "Coding" })}\n${renderSession({ ...base, realm: "Writing" })}`,
    );
    writeViewState(database, { realm: "Writing" });
    const result = await range({ scope: "realm" });
    expect(result.days["2026-12-22"]?.sessions.map((s) => s.realm)).toEqual(["Writing"]);
  });
});

describe("calendar.range validation", () => {
  const code = async (payload: Record<string, unknown>) => {
    const envelope = await reply(payload);
    expect(envelope.kind).toBe("error");
    return (envelope.payload as { code: string }).code;
  };

  test("62 days is the widest range and 63 is refused", async () => {
    const ok = await reply({ from: "2026-12-01", to: "2027-01-31", scope: "all" });
    expect(ok.kind).toBe("response");
    expect(Object.keys((ok.payload as CalendarRange).days)).toHaveLength(62);
    expect(await code({ from: "2026-12-01", to: "2027-02-01", scope: "all" })).toBe("invalid_payload");
  });

  test("a bad, missing or reversed date is invalid_payload", async () => {
    expect(await code({ from: "2026-02-30", to: "2026-03-02" })).toBe("invalid_payload");
    expect(await code({ from: "2026-12-21" })).toBe("invalid_payload");
    expect(await code({ from: "tomorrow", to: "2026-12-22" })).toBe("invalid_payload");
    expect(await code({ from: "2026-12-22", to: "2026-12-21" })).toBe("invalid_payload");
  });

  test("an unknown scope is invalid_payload, and a missing one means the Realm in front", async () => {
    expect(await code({ from: FROM, to: TO, scope: "everywhere" })).toBe("invalid_payload");
    const envelope = await reply({ from: FROM, to: TO });
    expect((envelope.payload as CalendarRange).scope).toBe("realm");
  });
});
