/**
 * Card reviews, the Review Log and FSRS scheduling (ADR-0034, issue #83):
 * `POST /api/cards/review`, the schedule on `GET /api/cards`, and
 * `GET /api/cards/queue`. Reviews that need a set clock call `reviewCard`
 * directly, with the same context the route passes.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { CardQueue, CardReviewResult, Note, ScheduledCard } from "@ascend/shared";
import { localDateString } from "@ascend/shared";
import { handleRequest, type RequestContext } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { createExtensionRegistry } from "../src/extensions.js";
import { queryBacklinks, queryTasks, rebuildIndex, scanVault } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { parseReviewLog } from "../src/review-log.js";
import { NEW_CARDS_PER_DAY, reviewCard } from "../src/reviews.js";
import { bootstrapVault } from "../src/vault.js";

const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
const PORT = 45997;
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const DAY = 24 * 60 * 60 * 1000;
const NOTE = "Studying/Anatomy/Upper limb.md";

let vault: string;
let database: Database;
let changes: string[][];

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

const read = (relative: string): Promise<string> => readFile(path.join(vault, relative), "utf8");

function context(): RequestContext {
  return {
    config: { environment: "development" as const, vault, portPreferences: [] },
    vault,
    database,
    cacheDirectory: path.join(vault, ".ascend-dev"),
    configDir: path.join(vault, "config"),
    logger: { tail: async () => "" },
    auth: APP_AUTH,
    startedAt: Date.now(),
    appDistDirectory: path.join(vault, "dist"),
    extensions: createExtensionRegistry(),
    getPort: () => PORT,
    stop: async () => {},
    onChange: (paths) => changes.push(paths),
  };
}

function call(method: string, route: string, body?: unknown): Promise<Response> {
  return handleRequest(
    new Request(`${APP_ORIGIN}${route}`, {
      method,
      headers: { origin: APP_ORIGIN, cookie: APP_SESSION, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    context(),
  );
}

async function review(body: Record<string, unknown>): Promise<CardReviewResult> {
  const response = await call("POST", "/api/cards/review", body);
  expect(response.status).toBe(200);
  return (await response.json()) as CardReviewResult;
}

/** A review at a set time, through the same operation the route runs. */
function reviewAt(at: number, body: Record<string, unknown>): Promise<CardReviewResult> {
  return reviewCard({ vault, database, onChange: (paths) => changes.push(paths), now: () => at }, body);
}

async function cards(route = "/api/cards?realm=Studying"): Promise<ScheduledCard[]> {
  const response = await call("GET", route);
  expect(response.status).toBe(200);
  return ((await response.json()) as { cards: ScheduledCard[] }).cards;
}

async function queue(route = "/api/cards/queue?realm=Studying"): Promise<CardQueue> {
  const response = await call("GET", route);
  expect(response.status).toBe(200);
  return (await response.json()) as CardQueue;
}

/** Each Card's identity with what a rebuild must reproduce: state and due date. */
const schedules = (list: ScheduledCard[]) =>
  list.map((card) => ({ path: card.path, side: card.side, blockId: card.blockId, state: card.state, due: card.due }));

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-card-reviews-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await bootstrapVault(vault);
  await write("Studying/.realm.md", "---\nrealm: Studying\nkind: realm\n---\n");
  changes = [];
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

describe("the block id stamp", () => {
  test("a first review writes the block id once and leaves every other byte alone", async () => {
    const original = "﻿---\r\nid: 5b1d\r\n---\r\n# Upper limb\r\nheart ::: pump\r\nThe end.\r\n";
    await write(NOTE, original);
    await scanVault(database, vault);

    const first = await review({ path: NOTE, side: "fwd", text: "heart ::: pump", line: 5, grade: "good" });
    expect(first.stamped).toBe(true);
    expect(first.blockId).toMatch(/^[A-Za-z0-9]{6}$/);
    const stamped = original.replace("heart ::: pump\r\n", `heart ::: pump ^${first.blockId}\r\n`);
    expect(Buffer.compare(await readFile(path.join(vault, NOTE)), Buffer.from(stamped, "utf8"))).toBe(0);
    expect(changes).toEqual([[NOTE, first.logPath]]);

    // The other side of the line, sent with the text the client saw before the
    // stamp, finds the stamped line and writes nothing more to the note.
    const second = await review({ path: NOTE, side: "rev", text: "heart ::: pump", line: 5, grade: "hard" });
    expect(second).toMatchObject({ stamped: false, blockId: first.blockId });
    const third = await review({ path: NOTE, side: "fwd", blockId: first.blockId, grade: "easy" });
    expect(third.stamped).toBe(false);
    expect(await read(NOTE)).toBe(stamped);
    expect(changes.slice(1)).toEqual([[first.logPath], [first.logPath]]);
  });

  test("a line ending in whitespace and a note with no final newline keep their bytes", async () => {
    await write(NOTE, "front :: back  \nlast :: line");
    await scanVault(database, vault);
    const first = await review({ path: NOTE, side: "fwd", text: "front :: back  ", grade: "good" });
    const last = await review({ path: NOTE, side: "fwd", text: "last :: line", grade: "good" });
    expect(await read(NOTE)).toBe(`front :: back  ^${first.blockId}\nlast :: line ^${last.blockId}`);
  });

  test("of two identical lines, the one nearest the line the client saw is stamped", async () => {
    await write(NOTE, "a :: b\nprose\na :: b\n");
    await scanVault(database, vault);
    const result = await review({ path: NOTE, side: "fwd", text: "a :: b", line: 3, grade: "good" });
    expect(await read(NOTE)).toBe(`a :: b\nprose\na :: b ^${result.blockId}\n`);
  });

  test("a review racing a note save loses neither", async () => {
    await write(NOTE, "# Upper limb\nheart ::: pump\n");
    await scanVault(database, vault);
    const opened = (await (await call("GET", `/api/notes/${encodeURIComponent(NOTE)}`)).json()) as Note & {
      version: string;
    };

    // The review lands first: the editor's save quotes a stale version and is
    // refused with the stamped note, which the note session merges into.
    const reviewed = await review({ path: NOTE, side: "fwd", text: "heart ::: pump", grade: "good" });
    const stale = await call("PUT", `/api/notes/${encodeURIComponent(NOTE)}`, {
      content: "# Upper limb\nheart ::: pump\nNew typing.\n",
      baseVersion: opened.version,
    });
    expect(stale.status).toBe(409);
    const conflict = (await stale.json()) as { details: { current: Note } };
    expect(conflict.details.current.content).toBe(`# Upper limb\nheart ::: pump ^${reviewed.blockId}\n`);

    // A save landing first is stamped on top of, not overwritten.
    const current = conflict.details.current as Note & { version: string };
    const saved = await call("PUT", `/api/notes/${encodeURIComponent(NOTE)}`, {
      content: `${current.content}lung :: breath\n`,
      baseVersion: current.version,
    });
    expect(saved.status).toBe(200);
    const lung = await review({ path: NOTE, side: "fwd", text: "lung :: breath", grade: "good" });
    // A save gives the note its identity block, so only the body is compared.
    expect(await read(NOTE)).toEndWith(
      `\n# Upper limb\nheart ::: pump ^${reviewed.blockId}\nlung :: breath ^${lung.blockId}\n`,
    );
  });

  test("a review and a save sent together keep both, or refuse the save with the stamp in hand", async () => {
    await write(NOTE, "heart ::: pump\n");
    await scanVault(database, vault);
    const opened = (await (await call("GET", `/api/notes/${encodeURIComponent(NOTE)}`)).json()) as {
      version: string;
    };
    const [saveResponse, reviewResponse] = await Promise.all([
      call("PUT", `/api/notes/${encodeURIComponent(NOTE)}`, {
        content: "heart ::: pump\nTyping.\n",
        baseVersion: opened.version,
      }),
      call("POST", "/api/cards/review", { path: NOTE, side: "fwd", text: "heart ::: pump", grade: "good" }),
    ]);
    expect(reviewResponse.status).toBe(200);
    const { blockId } = (await reviewResponse.json()) as CardReviewResult;
    const final = await read(NOTE);
    if (saveResponse.status === 200) {
      // The save gave the note its identity block above the body.
      expect(final).toEndWith(`\nheart ::: pump ^${blockId}\nTyping.\n`);
    } else {
      expect(saveResponse.status).toBe(409);
      expect(final).toBe(`heart ::: pump ^${blockId}\n`);
      const { details } = (await saveResponse.json()) as { details: { current: Note } };
      expect(details.current.content).toBe(final);
    }
  });
});

describe("the Review Log", () => {
  test("appends one line per review to the local day's note", async () => {
    await write(NOTE, "The {{c1::axillary}} nerve ^a1b2c3\n");
    await scanVault(database, vault);
    const at = new Date(2026, 11, 3, 14, 32, 45).getTime();
    const result = await reviewAt(at, { path: NOTE, side: "c1", blockId: "a1b2c3", grade: "good" });
    expect(result.logPath).toBe("Core/Reviews/2026-12-03.md");
    expect(result.reviewedAt).toBe(new Date(2026, 11, 3, 14, 32).toISOString());
    expect(await read(result.logPath)).toBe(
      "# 2026-12-03\n\n- 14:32 good c1 [[Studying/Anatomy/Upper limb#^a1b2c3]]\n",
    );
  });

  test("keeps the log's CRLF endings and adds a missing final newline", async () => {
    await write(NOTE, "heart :: pump ^a1b2c3\n");
    await write("Core/Reviews/2026-12-03.md", "# 2026-12-03\r\n\r\nA remark of mine.");
    await scanVault(database, vault);
    await reviewAt(new Date(2026, 11, 3, 9, 5).getTime(), {
      path: NOTE,
      side: "fwd",
      blockId: "a1b2c3",
      grade: "again",
    });
    expect(await read("Core/Reviews/2026-12-03.md")).toBe(
      "# 2026-12-03\r\n\r\nA remark of mine.\r\n- 09:05 again fwd [[Studying/Anatomy/Upper limb#^a1b2c3]]\r\n",
    );
  });

  test("parses only well-formed entries, dated by the file name", () => {
    const entries = parseReviewLog(
      "Core/Reviews/2026-12-03.md",
      [
        "# 2026-12-03",
        "- 14:32 good c1 [[Studying/Anatomy/Upper limb#^a1b2c3]]",
        "- 25:00 good c1 [[Studying/A#^a1b2c3]]",
        "- 14:33 meh fwd [[Studying/A#^a1b2c3]]",
        "- 14:34 easy rev [[Studying/A#Heading]]",
        "* 14:35 hard rev [[Studying/A.md#^zzzzzz|alias]]",
      ].join("\r\n"),
    );
    expect(entries).toEqual([
      {
        at: new Date(2026, 11, 3, 14, 32).getTime(),
        grade: "good",
        side: "c1",
        notePath: "Studying/Anatomy/Upper limb.md",
        blockId: "a1b2c3",
      },
      { at: new Date(2026, 11, 3, 14, 35).getTime(), grade: "hard", side: "rev", notePath: "Studying/A.md", blockId: "zzzzzz" },
    ]);
    expect(parseReviewLog("Core/Sessions/2026-12-03.md", "- 14:32 good c1 [[A#^a1b2c3]]")).toEqual([]);
  });

  test("is left out of the Task Pool, the Cards and Backlinks", async () => {
    await write(NOTE, "heart :: pump ^a1b2c3\n");
    await write("Core/Reviews/2026-12-01.md", "# 2026-12-01\n\n- [ ] not a task\n- a :: b\n");
    await scanVault(database, vault);
    await review({ path: NOTE, side: "fwd", blockId: "a1b2c3", grade: "good" });
    expect(queryTasks(database, "Core").map((task) => task.text)).not.toContain("not a task");
    expect(queryBacklinks(database, NOTE)).toEqual([]);
    expect((await cards()).map((card) => card.path)).toEqual([NOTE]);
  });
});

describe("scheduling", () => {
  test("a new Card is new, with no due date, and previews every grade", async () => {
    await write(NOTE, "heart :: pump\n");
    await scanVault(database, vault);
    const [card] = await cards();
    expect(card).toMatchObject({ state: "new", text: "heart :: pump" });
    expect(card?.due).toBeUndefined();
    // FSRS's default learning steps are 1 and 10 minutes.
    expect(card?.intervals.again).toBe(1);
    expect(card?.intervals.good).toBe(10);
    expect(card?.intervals.easy).toBeGreaterThan(card?.intervals.good ?? 0);
  });

  test("a review moves the Card on and returns its new schedule", async () => {
    await write(NOTE, "heart :: pump\n");
    await scanVault(database, vault);
    const result = await review({ path: NOTE, side: "fwd", text: "heart :: pump", grade: "good" });
    expect(result.card).toMatchObject({ state: "learning", blockId: result.blockId });
    expect(Date.parse(result.card?.due ?? "") - Date.parse(result.reviewedAt)).toBe(10 * 60 * 1000);
    const easy = await review({ path: NOTE, side: "fwd", blockId: result.blockId, grade: "easy" });
    expect(easy.card?.state).toBe("review");
  });

  async function reviewHistory(): Promise<{ a: string; b: string }> {
    await write(NOTE, "heart ::: pump\nThe {{c1::radial}} and {{c2::ulnar}} nerves\n");
    await write("Studying/Physiology.md", "lung :: breath\n");
    await scanVault(database, vault);
    const start = Date.now() - 40 * DAY;
    const a = (await reviewAt(start, { path: NOTE, side: "fwd", text: "heart ::: pump", grade: "good" })).blockId;
    await reviewAt(start + 10 * 60 * 1000, { path: NOTE, side: "fwd", blockId: a, grade: "good" });
    await reviewAt(start + 3 * DAY, { path: NOTE, side: "fwd", blockId: a, grade: "again" });
    await reviewAt(start + 3 * DAY + 60_000, { path: NOTE, side: "rev", blockId: a, grade: "easy" });
    const b = (
      await reviewAt(start + 5 * DAY, {
        path: NOTE,
        side: "c2",
        text: "The {{c1::radial}} and {{c2::ulnar}} nerves",
        grade: "hard",
      })
    ).blockId;
    await reviewAt(start + 9 * DAY, { path: NOTE, side: "c2", blockId: b, grade: "good" });
    await reviewAt(start + 20 * DAY, { path: NOTE, side: "fwd", blockId: a, grade: "good" });
    await reviewAt(start + 21 * DAY, { path: "Studying/Physiology.md", side: "fwd", text: "lung :: breath", grade: "easy" });
    return { a, b };
  }

  test("deleting the cache and rebuilding gives identical due dates", async () => {
    await reviewHistory();
    const before = schedules(await cards());
    expect(before.filter((card) => card.state !== "new").length).toBe(4);

    // A cache reset replays the Review Log.
    expect((await call("POST", "/api/reset-cache")).status).toBe(200);
    expect(schedules(await cards())).toEqual(before);

    // So does a brand-new cache, as on a second machine.
    database.close();
    database = new Database(":memory:");
    await migrateDatabase(database, SCHEMA_DIR);
    await rebuildIndex(database, vault);
    expect(schedules(await cards())).toEqual(before);
  });

  test("renaming or moving a reviewed note keeps its history", async () => {
    const { a } = await reviewHistory();
    const before = schedules(await cards()).filter((card) => card.path === NOTE);

    const renamed = await call("POST", "/api/rename", { source: NOTE, newName: "Arm" });
    expect(renamed.status).toBe(200);
    const firstLog = path.posix.join("Core/Reviews", localDateString(new Date(Date.now() - 40 * DAY)) + ".md");
    expect(await read(firstLog)).toContain(`[[Studying/Anatomy/Arm#^${a}]]`);
    expect(await read(firstLog)).not.toContain("Upper limb");
    const afterRename = schedules(await cards()).filter((card) => card.path === "Studying/Anatomy/Arm.md");
    expect(afterRename).toEqual(before.map((card) => ({ ...card, path: "Studying/Anatomy/Arm.md" })));

    await mkdir(path.join(vault, "Studying", "Limbs"), { recursive: true });
    const moved = await call("POST", "/api/move", { source: "Studying/Anatomy/Arm.md", destination: "Studying/Limbs" });
    expect(moved.status).toBe(200);
    expect(await read(firstLog)).toContain(`[[Studying/Limbs/Arm#^${a}]]`);
    const afterMove = schedules(await cards()).filter((card) => card.path === "Studying/Limbs/Arm.md");
    expect(afterMove).toEqual(before.map((card) => ({ ...card, path: "Studying/Limbs/Arm.md" })));

    // And the history survives a rebuild from the rewritten log alone.
    expect((await call("POST", "/api/reset-cache")).status).toBe(200);
    expect(schedules(await cards()).filter((card) => card.path === "Studying/Limbs/Arm.md")).toEqual(afterMove);
  });

  test("log entries for a deleted Card are kept and ignored", async () => {
    const { a, b } = await reviewHistory();
    const before = schedules(await cards());
    const note = await read(NOTE);
    const withoutA = note
      .split("\n")
      .filter((line) => !line.includes(`^${a}`))
      .join("\n");
    await write(NOTE, withoutA);
    await scanVault(database, vault);

    const firstLog = path.posix.join("Core/Reviews", localDateString(new Date(Date.now() - 40 * DAY)) + ".md");
    expect(await read(firstLog)).toContain(`#^${a}]]`);
    const after = schedules(await cards());
    expect(after.some((card) => card.blockId === a)).toBe(false);
    expect(after).toEqual(before.filter((card) => card.blockId !== a));
    expect((await queue()).cards.some((card) => card.blockId === a)).toBe(false);

    expect((await call("POST", "/api/reset-cache")).status).toBe(200);
    expect(schedules(await cards())).toEqual(after);
    expect(after.find((card) => card.blockId === b && card.side === "c2")?.state).not.toBe("new");
  });

  test("editing a Card's text keeps its schedule", async () => {
    const { a } = await reviewHistory();
    const before = schedules(await cards()).filter((card) => card.blockId === a);
    const note = await read(NOTE);
    const response = await call("PUT", `/api/notes/${encodeURIComponent(NOTE)}`, {
      content: `# Heart\n\n${note.replace("heart ::: pump", "The heart ::: a muscular pump")}`,
    });
    expect(response.status).toBe(200);
    const after = (await cards()).filter((card) => card.blockId === a);
    expect(after.map((card) => card.front)).toEqual(["The heart", "a muscular pump"]);
    expect(schedules(after)).toEqual(before);
  });

  test("a log edited outside Ascend is replayed", async () => {
    await write(NOTE, "heart :: pump ^a1b2c3\n");
    await scanVault(database, vault);
    expect((await cards())[0]?.state).toBe("new");
    const day = new Date(Date.now() - 3 * DAY);
    await write(
      `Core/Reviews/${localDateString(day)}.md`,
      `# ${localDateString(day)}\n\n- 10:00 easy fwd [[Studying/Anatomy/Upper limb#^a1b2c3]]\n`,
    );
    await scanVault(database, vault);
    expect((await cards())[0]?.state).toBe("review");
  });
});

describe("the queue", () => {
  test("learning, then due, then new up to the daily cap, interleaved across notes", async () => {
    const deck = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}${index} :: answer`).join("\n");
    await write("Studying/Deck A.md", `${deck("a", 14)}\n`);
    await write("Studying/Deck B.md", `${deck("b", 14)}\n`);
    await write("Studying/Old.md", "due :: card\nlearn :: card\n");
    await scanVault(database, vault);

    // A review Card due now: first seen long ago, so it does not count
    // against today's new Cards.
    const dueId = (
      await reviewAt(Date.now() - 30 * DAY, { path: "Studying/Old.md", side: "fwd", text: "due :: card", grade: "easy" })
    ).blockId;
    // A learning Card due now: failed two minutes ago, back after one.
    const learnId = (
      await reviewAt(Date.now() - 2 * 60_000, { path: "Studying/Old.md", side: "fwd", text: "learn :: card", grade: "again" })
    ).blockId;
    // Three new Cards seen today, back in ten minutes.
    for (const text of ["a0 :: answer", "b0 :: answer", "a1 :: answer"]) {
      await review({ path: `Studying/Deck ${text[0]?.toUpperCase()}.md`, side: "fwd", text, grade: "good" });
    }

    const { cards: list, newRemaining } = await queue();
    // Four Cards were introduced today, so sixteen more new ones may be.
    const allowance = NEW_CARDS_PER_DAY - 4;
    expect(list[0]?.blockId).toBe(learnId);
    expect(list[1]?.blockId).toBe(dueId);
    const fresh = list.slice(2, 2 + allowance);
    expect(fresh.every((card) => card.state === "new")).toBe(true);
    expect(fresh.slice(0, 6).map((card) => card.front)).toEqual(["a2", "b1", "a3", "b2", "a4", "b3"]);
    expect(list.slice(2 + allowance).map((card) => card.front)).toEqual(["a0", "b0", "a1"]);
    expect(list.length).toBe(2 + allowance + 3);
    expect(newRemaining).toBe(0);
  });

  test("source narrows the queue but the new-Card cap is the Realm's", async () => {
    const deck = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}${index} :: answer`).join("\n");
    await write("Studying/Deck A.md", `${deck("a", 19)}\n`);
    await write("Studying/Sub/Deck B.md", `${deck("b", 5)}\n`);
    await scanVault(database, vault);
    for (let index = 0; index < 18; index += 1) {
      await review({ path: "Studying/Deck A.md", side: "fwd", text: `a${index} :: answer`, grade: "easy" });
    }
    const narrowed = await queue(`/api/cards/queue?realm=Studying&source=${encodeURIComponent("Studying/Sub/")}`);
    expect(narrowed.cards.map((card) => card.front)).toEqual(["b0", "b1"]);
    expect(narrowed.newRemaining).toBe(0);
  });

  test("a source outside the Realm is refused", async () => {
    expect((await call("GET", "/api/cards/queue?realm=Studying&source=Core/")).status).toBe(400);
    expect((await call("GET", "/api/cards/queue")).status).toBe(400);
  });
});

describe("refusals", () => {
  test("a bad grade or side is a 400 and a missing Card a 404, and nothing is written", async () => {
    await write(NOTE, "heart :: pump\n");
    await write("Core/Notes.md", "core :: card\n");
    await scanVault(database, vault);
    expect((await call("POST", "/api/cards/review", { path: NOTE, side: "fwd", text: "heart :: pump", grade: "great" })).status).toBe(400);
    expect((await call("POST", "/api/cards/review", { path: NOTE, side: "up", text: "heart :: pump", grade: "good" })).status).toBe(400);
    expect((await call("POST", "/api/cards/review", { path: NOTE, side: "fwd", grade: "good" })).status).toBe(400);
    expect((await call("POST", "/api/cards/review", { path: NOTE, side: "rev", text: "heart :: pump", grade: "good" })).status).toBe(404);
    expect((await call("POST", "/api/cards/review", { path: NOTE, side: "fwd", text: "gone :: card", grade: "good" })).status).toBe(404);
    expect((await call("POST", "/api/cards/review", { path: "Core/Notes.md", side: "fwd", text: "core :: card", grade: "good" })).status).toBe(404);
    expect(await read(NOTE)).toBe("heart :: pump\n");
    expect(changes).toEqual([]);
  });
});

describe("footnote-definition Cards", () => {
  const FOOT = [
    "# Anatomy",
    "## Heart",
    "The heart pumps blood.[^c1] It has four chambers.[^2]",
    "",
    "---",
    "",
    "[^2]: an ordinary footnote",
    "[^c1]: What pumps blood? ::: The heart",
    "",
  ].join("\n");

  test("the index finds them with refLine, and ignores the plain footnote", async () => {
    await write(NOTE, FOOT);
    await scanVault(database, vault);
    const list = await cards();
    expect(list.map((card) => [card.side, card.line, card.refLine, card.headings])).toEqual([
      ["fwd", 8, 3, ["Anatomy", "Heart"]],
      ["rev", 8, 3, ["Anatomy", "Heart"]],
    ]);
  });

  test("a first review stamps the definition line, and the id survives a footnote renumber", async () => {
    await write(NOTE, FOOT);
    await scanVault(database, vault);
    const first = await review({
      path: NOTE,
      side: "fwd",
      text: "[^c1]: What pumps blood? ::: The heart",
      line: 8,
      grade: "good",
    });
    expect(first.stamped).toBe(true);
    expect(await read(NOTE)).toBe(FOOT.replace("The heart\n", `The heart ^${first.blockId}\n`));

    // The user renumbers the footnotes in Obsidian: c1 becomes c3 everywhere.
    const renumbered = (await read(NOTE)).replaceAll("[^c1]", "[^c3]");
    await write(NOTE, renumbered);
    await scanVault(database, vault);
    const list = await cards();
    expect(list.map((card) => [card.side, card.blockId, card.state === "new"])).toEqual([
      ["fwd", first.blockId, false],
      ["rev", first.blockId, true],
    ]);
    expect(list[0]?.refLine).toBe(3);
  });
});
