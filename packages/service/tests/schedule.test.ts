import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { parseSchedule, parseTaskTokens, renderScheduleBlock, type RecurrenceRule } from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { OperationError } from "../src/operations.js";
import {
  addScheduleBlock,
  editScheduleBlock,
  queryScheduleBlocks,
  readSchedule,
  removeScheduleBlock,
  reopenScheduleRepeat,
  stopScheduleRepeat,
} from "../src/schedule.js";
import { bootstrapVault, noteVersion } from "../src/vault.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const REALMS = ["Core", "Coding", "Writing"];

function rule(text: string): RecurrenceRule {
  const found = parseTaskTokens(text).rule;
  if (!found) throw new Error(`no rule in ${text}`);
  return found;
}

describe("parseSchedule", () => {
  test("a block keeps its raw line, so a panel can show one it must not rewrite", () => {
    const parsed = parseSchedule("## Coding\n- 09:00-10:00 Deep work   \n- 11:00-12:00 No day\n", ["Coding"]);
    expect(parsed.blocks.map((block) => block.raw)).toEqual(["- 09:00-10:00 Deep work   ", "- 11:00-12:00 No day"]);
  });

  test("reads a repeating block with its days", () => {
    const { blocks, warnings } = parseSchedule("## Coding\n- 09:00-10:30 Deep work @mon @wed\n", REALMS);
    expect(warnings).toEqual([]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      line: 2,
      start: "09:00",
      end: "10:30",
      overnight: false,
      durationMinutes: 90,
      title: "Deep work",
      realm: "Coding",
      orphaned: false,
      warning: undefined,
    });
    expect(blocks[0]?.rule?.weekdays).toEqual(["mon", "wed"]);
  });

  test("reads a one-off, an anchored repeat and an @until", () => {
    const { blocks, warnings } = parseSchedule(
      "- 14:00-15:00 Dentist @2026-12-21\n- 14:00-15:00 Review @weekly @2026-12-21 @until2027-03-01\n",
    );
    expect(warnings).toEqual([]);
    expect(blocks[0]).toMatchObject({ rule: undefined, date: "2026-12-21", title: "Dentist" });
    expect(blocks[1]).toMatchObject({ date: "2026-12-21", until: "2027-03-01", title: "Review" });
    expect(blocks[1]?.rule?.kind).toBe("weekly");
  });

  test("an end earlier than the start crosses midnight", () => {
    const [block] = parseSchedule("- 23:00-07:00 Sleep @daily\n").blocks;
    expect(block).toMatchObject({ overnight: true, durationMinutes: 480, start: "23:00", end: "07:00" });
  });

  test("blocks above any heading belong to every Realm; headings group the rest", () => {
    const { blocks } = parseSchedule(
      "# Schedule\n- 06:00-07:00 Run @daily\n\n## Coding\n- 09:00-10:00 A @daily\n\n## writing\n- 11:00-12:00 B @daily\n",
      REALMS,
    );
    expect(blocks.map((block) => block.realm)).toEqual([undefined, "Coding", "Writing"]);
  });

  test("an unknown Realm heading is a warning and orphans its blocks", () => {
    const { blocks, warnings } = parseSchedule("## Gardening\n- 09:00-10:00 Dig @daily\n", REALMS);
    expect(warnings.map((w) => [w.line, w.kind])).toEqual([[1, "unknown-realm"]]);
    expect(blocks[0]?.orphaned).toBe(true);
  });

  test("a block with neither a date nor a rule is a warning, as is a repeat that needs a start", () => {
    const { blocks, warnings } = parseSchedule("- 09:00-10:00 Floating\n- 09:00-10:00 Weekly thing @weekly\n");
    expect(warnings.map((w) => [w.line, w.kind])).toEqual([
      [1, "no-schedule"],
      [2, "needs-start"],
    ]);
    expect(blocks.map((block) => block.warning?.kind)).toEqual(["no-schedule", "needs-start"]);
  });

  test("an unparseable list item is a warning; prose and checkboxes-free noise are not", () => {
    const { blocks, warnings } = parseSchedule(
      "Some prose\n- buy milk\n- 25:00-26:00 Nope @daily\n- 09:00-09:00 Empty @daily\n> quote\n",
    );
    expect(blocks).toEqual([]);
    expect(warnings.map((w) => [w.line, w.kind])).toEqual([
      [2, "unreadable"],
      [3, "unreadable"],
      [4, "unreadable"],
    ]);
  });

  test("frontmatter, comments and fenced code never yield blocks", () => {
    const text = [
      "---",
      "id: x",
      "---",
      "# Schedule",
      "<!--",
      "- 09:00-10:00 In comment @daily",
      "-->",
      "<!-- - 09:00-10:00 One line @daily -->",
      "```",
      "- 09:00-10:00 In fence @daily",
      "```",
      "- 12:00-13:00 Real @daily",
    ].join("\n");
    const { blocks, warnings } = parseSchedule(text);
    expect(blocks.map((block) => [block.line, block.title])).toEqual([[12, "Real"]]);
    expect(warnings).toEqual([]);
  });

  test("reads CRLF files", () => {
    const { blocks } = parseSchedule("## Coding\r\n- 09:00-10:00 A @daily\r\n");
    expect(blocks[0]?.title).toBe("A");
  });
});

describe("renderScheduleBlock", () => {
  test("writes canonical order and refuses what would not read back", () => {
    expect(
      renderScheduleBlock({ start: "09:00", end: "10:00", title: "Run", rule: rule("@mon @wed"), date: "2026-12-21", until: "2027-01-01" }),
    ).toBe("09:00-10:00 Run @mon @wed @2026-12-21 @until2027-01-01");
    expect(() => renderScheduleBlock({ start: "09:00", end: "09:00", title: "x" })).toThrow(RangeError);
    expect(() => renderScheduleBlock({ start: "09:00", end: "10:00", title: "Call @mon" })).toThrow(RangeError);
    expect(() => renderScheduleBlock({ start: "09:00", end: "10:00", title: "a\nb" })).toThrow(RangeError);
    expect(() => renderScheduleBlock({ start: "9:00", end: "10:00", title: "a" })).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------- the editor

let root: string;
let vault: string;
let context: { vault: string; database: Database; onChange: (paths: string[]) => void };
let changed: string[][];

const FILE = () => path.join(vault, "Core", "Schedule.md");
const NOISE = [
  "---",
  "id: sched-1",
  "---",
  "# Schedule",
  "",
  "<!-- my own notes: keep this -->",
  "- 06:00-07:00 Run @daily",
  "",
  "random prose line   ",
  "- buy milk",
  "## Coding",
  "- 09:00-10:30 Deep work @mon @wed",
  "* 14:00-15:00 Review @weekly @2026-12-21",
  "",
  "## Gardening",
  "- 09:00-10:00 Dig @daily",
  "",
  "- 20:00-21:00 Floating",
  "## Writing",
  "- 11:00-12:00 Draft @fri",
  "",
].join("\n");

async function put(text: string): Promise<string> {
  await writeFile(FILE(), text, "utf8");
  return noteVersion(text);
}

async function read(): Promise<string> {
  return readFile(FILE(), "utf8");
}

/** The lines of `after` that are not in `before`'s way: asserts only `touched` (1-based) differ. */
function onlyLinesChanged(before: string, after: string, touched: number[]): void {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b.length).toBe(a.length);
  a.forEach((line, i) => {
    if (!touched.includes(i + 1)) expect(b[i]).toBe(line);
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-schedule-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  for (const realm of ["Coding", "Writing"]) {
    await mkdir(path.join(vault, realm), { recursive: true });
    await writeFile(path.join(vault, realm, ".realm.md"), `---\nrealm: ${realm}\nkind: realm\nnumber: 2\n---\n\n# ${realm}\n`);
  }
  const database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  changed = [];
  context = { vault, database, onChange: (paths) => changed.push(paths) };
});

afterEach(async () => {
  context.database.close();
  await rm(root, { recursive: true, force: true });
});

describe("seed", () => {
  test("a new vault gets a format note that adds no blocks", async () => {
    const text = await read();
    expect(text).toContain("09:00-10:30 Deep work @mon @wed");
    const state = await readSchedule(context);
    expect(state.blocks).toEqual([]);
    expect(state.warnings).toEqual([]);
  });

  test("bootstrapping again does not overwrite what the user wrote", async () => {
    await put(NOISE);
    await bootstrapVault(vault);
    expect(await read()).toBe(NOISE);
  });
});

describe("edit round-trips over a noisy file", () => {
  test("edit changes only its own line", async () => {
    const before = NOISE;
    const version = await put(before);
    const state = await readSchedule(context);
    const target = state.blocks.find((block) => block.title === "Deep work");
    expect(target?.line).toBe(12);
    await editScheduleBlock(context, { line: 12, baseVersion: version, patch: { title: "Focus", end: "11:00" } });
    const after = await read();
    onlyLinesChanged(before, after, [12]);
    expect(after.split("\n")[11]).toBe("- 09:00-11:00 Focus @mon @wed");
    expect(changed.at(-1)).toEqual(["Core/Schedule.md"]);
  });

  test("edit keeps the bullet the user chose", async () => {
    const version = await put(NOISE);
    await editScheduleBlock(context, { line: 13, baseVersion: version, patch: { title: "Retro" } });
    expect((await read()).split("\n")[12]).toBe("* 14:00-15:00 Retro @weekly @2026-12-21");
  });

  test("remove deletes only its own line", async () => {
    const version = await put(NOISE);
    await removeScheduleBlock(context, { line: 12, baseVersion: version });
    const expected = NOISE.split("\n");
    expected.splice(11, 1);
    expect(await read()).toBe(expected.join("\n"));
  });

  test("stop and reopen write and clear @until on that line only", async () => {
    const version = await put(NOISE);
    const stopped = await stopScheduleRepeat(context, { line: 12, baseVersion: version, until: "2027-01-31" });
    const after = await read();
    onlyLinesChanged(NOISE, after, [12]);
    expect(after.split("\n")[11]).toBe("- 09:00-10:30 Deep work @mon @wed @until2027-01-31");
    await reopenScheduleRepeat(context, { line: 12, baseVersion: stopped.version });
    expect(await read()).toBe(NOISE);
  });

  test("stopping a one-off is refused", async () => {
    const version = await put("- 09:00-10:00 Once @2026-12-21\n");
    await expect(stopScheduleRepeat(context, { line: 1, baseVersion: version, until: "2027-01-01" })).rejects.toMatchObject({
      code: "not_repeating",
    });
  });

  test("add lands at the end of its Realm's section", async () => {
    await put(NOISE);
    await addScheduleBlock(context, { realm: "Coding", start: "16:00", end: "17:00", title: "Pairing", rule: rule("@thu") });
    const expected = NOISE.split("\n");
    expected.splice(13, 0, "- 16:00-17:00 Pairing @thu");
    expect(await read()).toBe(expected.join("\n"));
  });

  test("add above any heading goes after the last line of the top part", async () => {
    await put(NOISE);
    await addScheduleBlock(context, { start: "12:00", end: "12:30", title: "Lunch", rule: rule("@daily") });
    const lines = (await read()).split("\n");
    expect(lines.indexOf("- 12:00-12:30 Lunch @daily")).toBe(10);
    expect(lines.filter((line) => line !== "- 12:00-12:30 Lunch @daily")).toEqual(NOISE.split("\n"));
  });

  test("add for a Realm with no section appends a heading", async () => {
    await put("- 06:00-07:00 Run @daily\n");
    await addScheduleBlock(context, { realm: "writing", start: "10:00", end: "11:00", title: "Draft", rule: rule("@fri") });
    expect(await read()).toBe("- 06:00-07:00 Run @daily\n\n## Writing\n- 10:00-11:00 Draft @fri\n");
  });

  test("add refuses a Realm that does not exist and writes nothing", async () => {
    await put(NOISE);
    await expect(
      addScheduleBlock(context, { realm: "Gardening", start: "10:00", end: "11:00", title: "x", rule: rule("@fri") }),
    ).rejects.toMatchObject({ code: "unknown_realm" });
    expect(await read()).toBe(NOISE);
  });

  test("moving a block to another Realm removes and re-adds only that line", async () => {
    const version = await put(NOISE);
    await editScheduleBlock(context, { line: 12, baseVersion: version, patch: { realm: "Writing" } });
    const expected = NOISE.split("\n");
    const [moved] = expected.splice(11, 1);
    expect(moved).toBe("- 09:00-10:30 Deep work @mon @wed");
    const at = expected.indexOf("- 11:00-12:00 Draft @fri");
    expected.splice(at + 1, 0, moved as string);
    expect(await read()).toBe(expected.join("\n"));
  });

  test("warning lines survive every command byte for byte", async () => {
    const version = await put(NOISE);
    const warned = (await readSchedule(context)).warnings;
    expect(warned.map((w) => w.kind).sort()).toEqual(["no-schedule", "unknown-realm", "unreadable"]);
    const state = await editScheduleBlock(context, { line: 12, baseVersion: version, patch: { title: "X" } });
    const after = await read();
    for (const bad of ["- buy milk", "## Gardening", "- 20:00-21:00 Floating", "random prose line   ", "<!-- my own notes: keep this -->"]) {
      expect(after).toContain(bad);
    }
    expect(state.warnings.map((w) => w.line)).toEqual(warned.map((w) => w.line));
  });

  test("CRLF endings are kept and new lines use them", async () => {
    const crlf = "# Schedule\r\n\r\n- 06:00-07:00 Run @daily\r\n## Coding\r\n- 09:00-10:00 A @daily\r\n";
    const version = await put(crlf);
    await addScheduleBlock(context, { realm: "Coding", start: "11:00", end: "12:00", title: "B", rule: rule("@daily"), baseVersion: version });
    expect(await read()).toBe(`${crlf}- 11:00-12:00 B @daily\r\n`.replace("\r\n- 11", "\r\n- 11"));
    const lines = await read();
    expect(lines.includes("\n") && lines.split("\n").every((l, i, all) => i === all.length - 1 || l.endsWith("\r"))).toBe(true);
  });

  test("a file with no final newline stays that way when its last block is edited", async () => {
    const text = "- 09:00-10:00 A @daily\n- 11:00-12:00 B @daily";
    const version = await put(text);
    await editScheduleBlock(context, { line: 2, baseVersion: version, patch: { title: "C" } });
    expect(await read()).toBe("- 09:00-10:00 A @daily\n- 11:00-12:00 C @daily");
  });

  test("an invalid edit is refused and writes nothing", async () => {
    const version = await put(NOISE);
    await expect(editScheduleBlock(context, { line: 12, baseVersion: version, patch: { end: "09:00" } })).rejects.toMatchObject({ code: "invalid_block" });
    await expect(editScheduleBlock(context, { line: 10, baseVersion: version, patch: { title: "x" } })).rejects.toMatchObject({ code: "block_not_found" });
    expect(await read()).toBe(NOISE);
  });
});

describe("the race", () => {
  test("a hand edit between read and command is refused with the current note", async () => {
    const version = await put(NOISE);
    await writeFile(FILE(), `${NOISE}- 08:00-09:00 Hand added @daily\n`, "utf8");
    const attempt = removeScheduleBlock(context, { line: 12, baseVersion: version });
    await expect(attempt).rejects.toBeInstanceOf(OperationError);
    await expect(attempt).rejects.toMatchObject({ code: "note_conflict", status: 409 });
    expect(await read()).toBe(`${NOISE}- 08:00-09:00 Hand added @daily\n`);
  });

  test("two commands on one version: the second is refused, not applied to shifted lines", async () => {
    const version = await put(NOISE);
    const first = removeScheduleBlock(context, { line: 7, baseVersion: version });
    const second = removeScheduleBlock(context, { line: 12, baseVersion: version });
    const results = await Promise.allSettled([first, second]);
    // The file lock decides which command runs first, so only the count is
    // stable: one wins, and the other is refused rather than applied to lines
    // that have already shifted. Exactly one of the two targets is gone.
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lines = (await read()).split("\n");
    const targets = ["- 06:00-07:00 Run @daily", "- 09:00-10:30 Deep work @mon @wed"];
    expect(targets.filter((target) => lines.includes(target))).toHaveLength(1);
  });

  test("a command without a baseVersion is refused", async () => {
    await put(NOISE);
    await expect(removeScheduleBlock(context, { line: 12, baseVersion: undefined as unknown as string })).rejects.toMatchObject({
      code: "invalid_payload",
    });
  });
});

describe("socket commands", () => {
  test("add and edit take a repeat as tokens and refuse anything else", async () => {
    const { runScheduleCommand } = await import("../src/schedule-commands.js");
    const added = await runScheduleCommand(context, "schedule.block.add", {
      start: "09:00",
      end: "10:00",
      title: "Study",
      repeat: "@mon @wed",
      realm: "Coding",
    });
    expect(added.blocks.map((b) => [b.title, b.realm])).toEqual([["Study", "Coding"]]);
    await expect(
      runScheduleCommand(context, "schedule.block.edit", { line: added.blocks[0]?.line, baseVersion: added.version, repeat: "Study" }),
    ).rejects.toMatchObject({ code: "invalid_payload" });
    const stopped = await runScheduleCommand(context, "schedule.repeat.stop", {
      line: added.blocks[0]?.line,
      baseVersion: added.version,
      until: "2027-01-31",
    });
    expect(stopped.blocks[0]?.until).toBe("2027-01-31");
  });
});

describe("queryScheduleBlocks", () => {
  test("returns blocks for the right Realm and for all", async () => {
    await put(NOISE);
    const titles = (realm: string | undefined) =>
      queryScheduleBlocks(context, "2026-12-21", "2026-12-21", realm, REALMS).map((o) => o.block.title);
    // 2026-12-21 is a Monday.
    expect(titles("Coding").sort()).toEqual(["Deep work", "Review", "Run"]);
    expect(titles("Writing")).toEqual(["Run"]);
    expect(titles(undefined).sort()).toEqual(["Deep work", "Review", "Run"]);
    // Gardening's section is orphaned: shown nowhere.
    expect(titles(undefined)).not.toContain("Dig");
  });

  test("expands one-offs and honours @until", async () => {
    await put("- 09:00-10:00 Once @2026-12-22\n- 09:00-10:00 Stopped @daily @2026-12-20 @until2026-12-22\n");
    const days = queryScheduleBlocks(context, "2026-12-20", "2026-12-24", undefined).map((o) => `${o.date} ${o.block.title}`);
    expect(days).toEqual([
      "2026-12-20 Stopped",
      "2026-12-21 Stopped",
      "2026-12-22 Once",
      "2026-12-22 Stopped",
    ]);
  });
});
