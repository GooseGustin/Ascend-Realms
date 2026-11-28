import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  parseReminderTime,
  type ProtocolEnvelope,
  type Reminder,
  type ReminderFired,
  stripReminderTime,
} from "@ascend/shared";
import { createExtensionRegistry } from "../src/extensions.js";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex, scanVault } from "../src/indexer.js";
import { bootstrapVault, createDailyNote } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import {
  createDedupCache,
  createEventLog,
  EVENTS,
  handleMessage,
  publishEvent,
  type ProtocolContext,
} from "../src/protocol.js";
import {
  createReminderSchedule,
  recomputeReminders,
  type ReminderSchedule,
  stopReminders,
} from "../src/reminders.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

// Every clock in this file is local time on one fixed day, so the Daily Note's
// name and the due moments agree whatever zone the machine runs in.
const DATE = "2026-11-28";
const DAILY = `Core/Daily/${DATE}.md`;
const YESTERDAY = "2026-11-27";
const at = (hours: number, minutes = 0, day = 28): number =>
  new Date(2026, 10, day, hours, minutes).getTime();

describe("the Reminder grammar", () => {
  test("recognises HH:MM and @HHMM at the start, normalised to HH:MM", () => {
    expect(parseReminderTime("14:30 call the bank")).toEqual({ time: "14:30", length: 5 });
    expect(parseReminderTime("@1430 call the bank")).toEqual({ time: "14:30", length: 5 });
    expect(parseReminderTime("09:05")).toEqual({ time: "09:05", length: 5 });
    expect(parseReminderTime("@0000 midnight")?.time).toBe("00:00");
    expect(parseReminderTime("23:59 last call")?.time).toBe("23:59");
  });

  test("never reads a bare four-digit number as a time", () => {
    expect(parseReminderTime("2024 review")).toBeUndefined();
    expect(parseReminderTime("1200 words")).toBeUndefined();
    expect(parseReminderTime("1200")).toBeUndefined();
  });

  test("treats anything malformed, or not at the start, as text", () => {
    for (const text of [
      "24:00 too late",
      "14:60 no such minute",
      "9:30 one-digit hour",
      "14:30pm suffixed",
      "@14300 five digits",
      "@143 three digits",
      "call at 14:30",
      " 14:30 leading space",
    ]) {
      expect(parseReminderTime(text)).toBeUndefined();
    }
  });

  test("strips the time and the space after it, and nothing else", () => {
    expect(stripReminderTime("@1430 call the bank")).toBe("call the bank");
    expect(stripReminderTime("14:30 call the bank")).toBe("call the bank");
    expect(stripReminderTime("2024 review")).toBe("2024 review");
  });
});

// ------------------------------------------------------- the protocol seam

let root: string;
let vault: string;
let database: Database;
let clock: number;
let timers: Array<{ id: number; callback: () => void; delay: number; cleared: boolean }>;
let schedule: ReminderSchedule;
let context: ProtocolContext;

/** A schedule on the fake clock, publishing into the protocol's event log. */
function newSchedule(): ReminderSchedule {
  return createReminderSchedule({
    database,
    clock: {
      now: () => clock,
      setTimer: (callback, delay) => {
        const timer = { id: timers.length + 1, callback, delay, cleared: false };
        timers.push(timer);
        return timer.id;
      },
      clearTimer: (handle) => {
        const timer = timers.find((candidate) => candidate.id === handle);
        if (timer) timer.cleared = true;
      },
    },
    publish: (reminder) => {
      publishEvent(context.events, EVENTS.reminderFired, reminder);
    },
    refresh: () => scanVault(database, vault),
  });
}

/** The armed timer, if any; there is never more than one live. */
function armed(): (typeof timers)[number] | undefined {
  const live = timers.filter((timer) => !timer.cleared);
  expect(live.length).toBeLessThanOrEqual(1);
  return live[0];
}

/** Moves the clock to `time` and lets the armed timer fire, as setTimeout would. */
async function advanceTo(time: number): Promise<void> {
  clock = time;
  const timer = armed();
  if (!timer) return;
  timer.cleared = true;
  timer.callback();
  // The callback rescans before it recomputes; let that settle.
  await new Promise((resolve) => setTimeout(resolve, 20));
}

function fired(): ReminderFired[] {
  return context.events.buffer
    .filter((event) => event.type === EVENTS.reminderFired)
    .map((event) => event.payload as ReminderFired);
}

function command(id: string, type: string, payload: unknown = {}): string {
  return JSON.stringify({ v: 1, id, kind: "command", type, payload });
}

async function only(raw: string): Promise<ProtocolEnvelope> {
  const replies = await handleMessage(context, raw);
  expect(replies).toHaveLength(1);
  return replies[0]!;
}

/** Writes today's Daily Note through the socket, the way the app saves one. */
async function saveDaily(lines: string[], date = DATE): Promise<void> {
  await createDailyNote(vault, date);
  const reply = await only(
    command(crypto.randomUUID(), "note.save", {
      path: `Core/Daily/${date}.md`,
      content: [`# ${date}`, "", "## Plan", ...lines, "", "## Notes", ""].join("\n"),
    }),
  );
  expect(reply.kind).toBe("response");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-reminders-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  clock = at(9);
  timers = [];
  context = {
    vault,
    database,
    // As in server.ts: every write recomputes the schedule from the index.
    onChange: () => void recomputeReminders(schedule),
    logger: { tail: async (count) => `last ${count}` },
    events: createEventLog(100),
    dedup: createDedupCache(60_000),
    extensions: createExtensionRegistry(),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () =>
      serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
    now: () => clock,
  };
  schedule = newSchedule();
  // The Service's first look at this vault: it sets the watermark at 09:00.
  recomputeReminders(schedule);
});

afterEach(async () => {
  stopReminders(schedule);
  database.close();
  await rm(root, { recursive: true, force: true });
});

describe("Reminder scheduling", () => {
  test("only open, timed Task lines in today's Daily Note are scheduled", async () => {
    await writeFile(
      path.join(vault, "Core", "Tasks.md"),
      "# Tasks\n\n- [ ] 10:00 not a Daily Note, so no Reminder\n",
    );
    await scanVault(database, vault);
    await saveDaily([
      "- [ ] 14:30 call the bank",
      "- [ ] @1600 pick up the parcel",
      "- [x] 11:00 already done",
      "- [>] 12:00 deferred",
      "- [ ] 2024 review",
      "- [ ] 1200 words of the draft",
      "- [ ] lunch at 13:00",
      "14:00 not a task line",
    ]);

    const reply = await only(command("list", "reminder.list"));
    const { reminders } = reply.payload as { reminders: Reminder[] };
    expect(reminders.map((reminder) => [reminder.time, reminder.text, reminder.line])).toEqual([
      ["14:30", "call the bank", 4],
      ["16:00", "pick up the parcel", 5],
    ]);
    expect(reminders[0]?.path).toBe(DAILY);
    expect(reminders[0]?.dueAt).toBe(at(14, 30));
  });

  test("arms one timer for the next Reminder and fires it on time", async () => {
    await saveDaily(["- [ ] 14:30 call the bank", "- [ ] @1600 pick up the parcel"]);
    expect(schedule.nextAt).toBe(at(14, 30));
    // Capped at an hour; each wake-up before the due time fires nothing and rearms.
    expect(armed()?.delay).toBe(60 * 60 * 1000);
    while (clock < at(14, 30)) {
      await advanceTo(Math.min(clock + (armed()?.delay ?? 0), at(14, 30)));
      if (clock < at(14, 30)) expect(fired()).toEqual([]);
    }
    expect(fired()).toHaveLength(1);
    expect(fired()[0]).toMatchObject({ time: "14:30", text: "call the bank", missed: false });
    expect(fired()[0]?.firedAt).toBe(at(14, 30));
    expect(schedule.nextAt).toBe(at(16));
  });

  test("fires each Reminder once, however often the schedule is recomputed", async () => {
    await saveDaily(["- [ ] 09:30 stand-up"]);
    clock = at(9, 30);
    recomputeReminders(schedule);
    recomputeReminders(schedule);
    clock = at(9, 45);
    recomputeReminders(schedule);
    expect(fired()).toHaveLength(1);
  });

  test("recomputes after a rescan picks up an edit made outside Ascend", async () => {
    await createDailyNote(vault, DATE);
    await writeFile(
      path.join(vault, "Core", "Daily", `${DATE}.md`),
      `# ${DATE}\n\n## Plan\n- [ ] 10:15 written in Obsidian\n`,
    );
    expect(schedule.nextAt).toBeUndefined();
    await scanVault(database, vault);
    recomputeReminders(schedule);
    expect(schedule.nextAt).toBe(at(10, 15));
  });

  test("a Task completed before its time cancels its Reminder", async () => {
    await saveDaily(["- [ ] 10:00 send the invoice"]);
    expect(schedule.nextAt).toBe(at(10));

    const reply = await only(command("done", "task.complete", { path: DAILY, line: 4 }));
    expect(reply.kind).toBe("response");
    expect(schedule.nextAt).toBeUndefined();
    expect(armed()).toBeUndefined();

    clock = at(10, 5);
    recomputeReminders(schedule);
    expect(fired()).toEqual([]);
  });

  test("a removed Task cancels its Reminder", async () => {
    await saveDaily(["- [ ] 10:00 send the invoice", "- [ ] 11:00 water the plants"]);
    await only(command("rm", "task.remove", { path: DAILY, line: 4 }));
    expect(schedule.nextAt).toBe(at(11));
  });

  test("a Task ticked outside Ascend is caught by the rescan the timer runs first", async () => {
    await saveDaily(["- [ ] 10:00 send the invoice"]);
    // Ticked in Obsidian a moment before the time, with no poll in between.
    await writeFile(
      path.join(vault, "Core", "Daily", `${DATE}.md`),
      `# ${DATE}\n\n## Plan\n- [x] 10:00 send the invoice\n`,
    );
    await advanceTo(at(10));
    expect(fired()).toEqual([]);
  });

  test("a time already past when the line is written stays quiet", async () => {
    clock = at(15);
    recomputeReminders(schedule);
    clock = at(15, 5);
    await saveDaily(["- [ ] 14:30 call the bank"]);
    expect(fired()).toEqual([]);
    expect(schedule.nextAt).toBeUndefined();
  });

  test("the first look at a vault does not fire the morning's Reminders", async () => {
    const fresh = new Database(":memory:");
    await migrateDatabase(fresh, SCHEMA_DIR);
    await createDailyNote(vault, DATE);
    await writeFile(
      path.join(vault, "Core", "Daily", `${DATE}.md`),
      `# ${DATE}\n\n## Plan\n- [ ] 08:00 earlier today\n`,
    );
    await rebuildIndex(fresh, vault);
    const result = recomputeReminders(
      createReminderSchedule({
        database: fresh,
        clock: { now: () => at(12), setTimer: () => 0, clearTimer: () => undefined },
        publish: () => undefined,
      }),
    );
    expect(result.fired).toEqual([]);
    fresh.close();
  });
});

describe("Reminders missed while the Service was down", () => {
  test("fire once, late, marked missed, when the Service starts again", async () => {
    await saveDaily(["- [ ] 14:30 call the bank", "- [ ] 18:00 still to come"]);
    // The Service stops at 10:00 and comes back at 15:00.
    clock = at(10);
    recomputeReminders(schedule);
    stopReminders(schedule);

    clock = at(15);
    schedule = newSchedule();
    const { fired: late } = recomputeReminders(schedule);
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ time: "14:30", missed: true, firedAt: at(15) });
    expect(schedule.nextAt).toBe(at(18));

    // A second restart the same afternoon does not ring it again.
    stopReminders(schedule);
    clock = at(15, 10);
    schedule = newSchedule();
    expect(recomputeReminders(schedule).fired).toEqual([]);
    expect(fired()).toHaveLength(1);
  });

  test("a Reminder completed while the Service was down never fires", async () => {
    await saveDaily(["- [ ] 14:30 call the bank"]);
    stopReminders(schedule);
    await writeFile(
      path.join(vault, "Core", "Daily", `${DATE}.md`),
      `# ${DATE}\n\n## Plan\n- [x] 14:30 call the bank\n`,
    );
    await scanVault(database, vault);
    clock = at(15);
    schedule = newSchedule();
    expect(recomputeReminders(schedule).fired).toEqual([]);
  });

  test("fire the same day only: yesterday's miss stays quiet today", async () => {
    // Yesterday the Service looked last at 14:00, with a 15:00 still to come.
    // The watermark beforeEach set is this morning's, so start from none.
    database.run("DELETE FROM meta WHERE key = 'reminders_watermark'");
    clock = at(14, 0, 27);
    await saveDaily(["- [ ] 15:00 yesterday's call"], YESTERDAY);
    recomputeReminders(schedule);
    stopReminders(schedule);

    // It is next started this morning, after today's 08:00 has passed.
    await saveDaily(["- [ ] 08:00 today's early one", "- [ ] 17:00 later"]);
    clock = at(9);
    schedule = newSchedule();
    const { fired: late } = recomputeReminders(schedule);
    expect(late.map((reminder) => [reminder.date, reminder.time, reminder.missed])).toEqual([
      [DATE, "08:00", true],
    ]);
  });
});
