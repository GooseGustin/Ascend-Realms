import { createExtensionRegistry } from "../src/extensions.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { InboxItem } from "@ascend/shared";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import {
  countInboxItems,
  dropInboxItem,
  fileInboxItem,
  keepInboxItem,
  listInbox,
  parseInbox,
  sweepReviewed,
  taskTextOf,
  type InboxContext,
} from "../src/inbox.js";
import { rebuildIndex } from "../src/indexer.js";
import { migrateDatabase } from "../src/migrate.js";
import { listTrash } from "../src/trash.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");
const INBOX = "Core/Inbox.md";
const SEEDED = "---\nid: 00000000-0000-4000-8000-000000000000\n---\n\nCaptured links and text land here.\n";

let vault: string;
let database: Database;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-inbox-"));
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await write("Core/.realm.md", "---\nrealm: Core\nkind: core\n---\n");
  await write("Coding/.realm.md", "---\nrealm: Coding\nkind: realm\n---\n");
  await write("Coding/Tasks.md", "- [ ] Existing task ^aaaaaa\n");
  await write(
    "Coding/Projects/Launch/index.md",
    "---\nname: Launch\n---\n\n# Launch\n\n## Tasks\n- [ ] Pick a date ^bbbbbb\n\n## Notes\nSome prose.\n",
  );
  await write("Coding/Reading.md", "# Reading\n\nA list of things.\n");
});

afterEach(async () => {
  database.close();
  await rm(vault, { recursive: true, force: true });
});

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function read(relative: string): Promise<string> {
  return readFile(path.join(vault, relative), "utf8");
}

function ctx(): InboxContext {
  return { vault, database, cacheDirectory: path.join(vault, ".ascend-dev") };
}

async function items(): Promise<InboxItem[]> {
  return parseInbox(await read(INBOX));
}

async function itemWith(text: string): Promise<InboxItem> {
  const found = (await items()).find((item) => item.text.includes(text));
  if (!found) throw new Error(`No inbox item containing ${text}`);
  return found;
}

describe("parsing", () => {
  test("blank-line blocks are items; frontmatter, headings and the seed sentence are not", () => {
    const parsed = parseInbox(
      `${SEEDED}\n# Captures\n\nhttps://example.com/article\nA note about it\n\nSecond capture\n`,
    );
    expect(parsed.map((item) => item.text)).toEqual([
      "https://example.com/article\nA note about it",
      "Second capture",
    ]);
    expect(parsed[0]?.line).toBe(9);
  });

  test("a block that starts with a bullet splits at each top-level bullet", () => {
    const parsed = parseInbox("- First thing\n  with detail\n- Second thing\n* Third thing\n");
    expect(parsed.map((item) => item.text)).toEqual([
      "- First thing\n  with detail",
      "- Second thing",
      "* Third thing",
    ]);
  });

  test("a block that starts with prose keeps its bullets", () => {
    const parsed = parseInbox("Ideas for the talk:\n- one\n- two\n");
    expect(parsed).toHaveLength(1);
  });

  test("the hash ignores the reviewed marker, and the marker is read off", () => {
    const [plain] = parseInbox("Call the bank\n");
    const [kept] = parseInbox("Call the bank %%reviewed:2026-11-25T09:30%%\n");
    expect(kept?.hash).toBe(plain?.hash ?? "");
    expect(kept?.text).toBe("Call the bank");
    expect(kept?.reviewedAt).toBe("2026-11-25T09:30");
    expect(plain?.reviewedAt).toBeUndefined();
  });

  test("an item becomes task text without quote, bullet or checkbox markers", () => {
    expect(taskTextOf("> Quoted capture\n> second line")).toBe("Quoted capture second line");
    expect(taskTextOf("- [ ] Already a task")).toBe("Already a task");
    expect(taskTextOf("1. Numbered %%reviewed:2026-11-25T09:30%%")).toBe("Numbered");
  });

  test("the badge counts unreviewed items only", async () => {
    await write(INBOX, `${SEEDED}\nOne\n\nTwo %%reviewed:2026-11-25T09:30%%\n\nThree\n`);
    expect(await countInboxItems(vault)).toBe(2);
  });

  test("a missing inbox is empty rather than an error", async () => {
    expect(await countInboxItems(vault)).toBe(0);
    expect(await listInbox(ctx())).toEqual([]);
  });
});

describe("filing", () => {
  beforeEach(async () => {
    await write(INBOX, `${SEEDED}\nBuy a domain name\n\nRead the RFC\nhttps://example.com/rfc\n\nLast one\n`);
    await rebuildIndex(database, vault);
  });

  test("into a Realm's Tasks.md as a top-level task, removing exactly that item", async () => {
    const item = await itemWith("Buy a domain");
    const result = await fileInboxItem(ctx(), item, { kind: "realm-tasks", realm: "Coding" });

    expect(result).toEqual({ ok: true, written: ["Coding/Tasks.md", INBOX] });
    const tasks = await read("Coding/Tasks.md");
    expect(tasks).toContain("- [ ] Existing task ^aaaaaa");
    expect(tasks).toMatch(/^- \[ \] Buy a domain name \^[a-z0-9]{6}$/m);
    expect((await items()).map((left) => left.text)).toEqual([
      "Read the RFC\nhttps://example.com/rfc",
      "Last one",
    ]);
    // One blank line still separates what is left; draining leaves no gaps.
    expect(await read(INBOX)).toBe(`${SEEDED}\nRead the RFC\nhttps://example.com/rfc\n\nLast one\n`);
  });

  test("a multi-line item becomes one task, its lines joined", async () => {
    await fileInboxItem(ctx(), await itemWith("Read the RFC"), { kind: "realm-tasks", realm: "Coding" });
    expect(await read("Coding/Tasks.md")).toContain("- [ ] Read the RFC https://example.com/rfc ^");
  });

  test("into a project's index under ## Tasks", async () => {
    await fileInboxItem(ctx(), await itemWith("Last one"), {
      kind: "project",
      realm: "Coding",
      project: "Launch",
    });
    const index = await read("Coding/Projects/Launch/index.md");
    expect(index).toMatch(/## Tasks\n- \[ \] Pick a date \^bbbbbb\n- \[ \] Last one \^[a-z0-9]{6}\n/);
  });

  test("into a chosen note, verbatim after a blank line", async () => {
    await fileInboxItem(ctx(), await itemWith("Read the RFC"), {
      kind: "note",
      path: "Coding/Reading.md",
    });
    expect(await read("Coding/Reading.md")).toBe(
      "# Reading\n\nA list of things.\n\nRead the RFC\nhttps://example.com/rfc\n",
    );
  });

  test("a failed destination write leaves the inbox byte-identical", async () => {
    // A directory where Tasks.md should be: the write itself fails, which is
    // the case the destination-first order exists for.
    await rm(path.join(vault, "Coding", "Tasks.md"));
    await mkdir(path.join(vault, "Coding", "Tasks.md"));
    const before = await read(INBOX);

    await expect(
      fileInboxItem(ctx(), await itemWith("Buy a domain"), { kind: "realm-tasks", realm: "Coding" }),
    ).rejects.toThrow();
    expect(await read(INBOX)).toBe(before);
  });

  test("an unknown Realm, project or note is refused without creating anything", async () => {
    const item = await itemWith("Buy a domain");
    const before = await read(INBOX);
    await expect(fileInboxItem(ctx(), item, { kind: "realm-tasks", realm: "Nope" })).rejects.toThrow();
    await expect(
      fileInboxItem(ctx(), item, { kind: "project", realm: "Coding", project: "Nope" }),
    ).rejects.toThrow();
    await expect(fileInboxItem(ctx(), item, { kind: "note", path: "Coding/Nope.md" })).rejects.toThrow();
    await expect(fileInboxItem(ctx(), item, { kind: "realm-tasks", realm: "../Coding" })).rejects.toThrow();
    expect(await stat(path.join(vault, "Nope")).catch(() => null)).toBeNull();
    expect(await read(INBOX)).toBe(before);
  });

  test("an item that changed since it was read is a conflict, and nothing is written", async () => {
    const item = await itemWith("Buy a domain");
    await write(INBOX, (await read(INBOX)).replace("Buy a domain name", "Buy two domain names"));
    const tasksBefore = await read("Coding/Tasks.md");

    const result = await fileInboxItem(ctx(), item, { kind: "realm-tasks", realm: "Coding" });
    expect(result.ok).toBe(false);
    expect(await read("Coding/Tasks.md")).toBe(tasksBefore);
  });

  test("an item that only moved is still found by its hash", async () => {
    const item = await itemWith("Last one");
    await write(INBOX, (await read(INBOX)).replace("Buy a domain name\n", "Buy a domain name\nand a host\n\nNew capture\n"));
    const result = await fileInboxItem(ctx(), item, { kind: "realm-tasks", realm: "Coding" });
    expect(result.ok).toBe(true);
    expect((await items()).map((left) => left.text)).not.toContain("Last one");
    expect((await items()).map((left) => left.text)).toContain("New capture");
  });

  test("Windows line endings survive the rewrite", async () => {
    await write(INBOX, "First\r\n\r\nSecond\r\n");
    await fileInboxItem(ctx(), await itemWith("First"), { kind: "realm-tasks", realm: "Coding" });
    expect(await read(INBOX)).toBe("Second\r\n");
  });
});

describe("keep and drop", () => {
  beforeEach(async () => {
    await write(INBOX, `${SEEDED}\nKeep me\n\nDrop me\n`);
  });

  test("keep marks the item reviewed on its last line and takes it off the badge", async () => {
    const now = new Date(2026, 10, 25, 9, 5);
    await keepInboxItem(ctx(), await itemWith("Keep me"), now);
    expect(await read(INBOX)).toContain("Keep me %%reviewed:2026-11-25T09:05%%\n");
    expect(await countInboxItems(vault)).toBe(1);

    // Keeping again restarts the clock rather than stacking markers.
    await keepInboxItem(ctx(), await itemWith("Keep me"), new Date(2026, 10, 26, 10, 0));
    const content = await read(INBOX);
    expect(content).toContain("Keep me %%reviewed:2026-11-26T10:00%%\n");
    expect(content.match(/%%reviewed/g)).toHaveLength(1);
  });

  test("drop moves the item to the trash and out of the inbox", async () => {
    await dropInboxItem(ctx(), await itemWith("Drop me"));
    expect(await read(INBOX)).toBe(`${SEEDED}\nKeep me\n`);
    const trash = await listTrash({ ...ctx() });
    expect(trash).toHaveLength(1);
    expect(trash[0]?.kind).toBe("inbox-block");
    const entryDir = path.join(vault, ".ascend-dev", "trash", trash[0]?.id ?? "");
    expect(await readFile(path.join(entryDir, "content"), "utf8")).toBe("Drop me\n");
  });

  test("reviewed items leave for the trash after 24 hours, not before", async () => {
    await write(
      INBOX,
      `${SEEDED}\nOld %%reviewed:2026-11-24T08:00%%\n\nRecent %%reviewed:2026-11-25T08:00%%\n\nFresh\n`,
    );
    const now = new Date(2026, 10, 25, 9, 0);
    expect(await sweepReviewed(ctx(), now)).toBe(1);
    expect((await items()).map((item) => item.text)).toEqual(["Recent", "Fresh"]);
    expect(await readdir(path.join(vault, ".ascend-dev", "trash"))).toHaveLength(1);
  });
});

describe("routes", () => {
  function context() {
    return {
      config: { environment: "development" as const, vault, portPreferences: [] },
      vault,
      database,
      cacheDirectory: path.join(vault, ".ascend-dev"),
      configDir: path.join(vault, "config"),
      logger: { tail: async () => "" },
      auth: createAuthState("t"),
      startedAt: Date.now(),
      appDistDirectory: path.join(vault, "dist"),
      extensions: createExtensionRegistry(),
      getPort: () => 45998,
      stop: async () => {},
    };
  }

  function call(method: string, route: string, body?: unknown): Promise<Response> {
    return handleRequest(
      new Request(`http://127.0.0.1:45998${route}`, {
        method,
        headers: { "x-ascend-token": "t", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      context(),
    );
  }

  test("list, file and a stale request that answers 409", async () => {
    await write(INBOX, `${SEEDED}\nFile me\n\nLeave me\n`);
    await rebuildIndex(database, vault);

    const listed = (await (await call("GET", "/api/inbox")).json()) as {
      items: InboxItem[];
      inboxCount: number;
    };
    expect(listed.inboxCount).toBe(2);
    const item = listed.items[0];
    if (!item) throw new Error("expected an item");

    const filed = await call("POST", "/api/inbox/file", {
      line: item.line,
      hash: item.hash,
      destination: { kind: "realm-tasks", realm: "Coding" },
    });
    expect(filed.status).toBe(200);
    expect(((await filed.json()) as { inboxCount: number }).inboxCount).toBe(1);

    const again = await call("DELETE", "/api/inbox", { line: item.line, hash: item.hash });
    expect(again.status).toBe(409);
  });
});
