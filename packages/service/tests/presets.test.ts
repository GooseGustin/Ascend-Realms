import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { Preset, ProtocolEnvelope } from "@ascend/shared";
import { normaliseHost, presetBlocks } from "@ascend/shared";
import { createExtensionRegistry } from "../src/extensions.js";
import { migrateDatabase } from "../src/migrate.js";
import { queryRealms, rebuildIndex, scanVault } from "../src/indexer.js";
import { bootstrapVault, writeFileAtomic } from "../src/vault.js";
import { serviceState } from "../src/operations.js";
import { createDedupCache, createEventLog, handleMessage, type ProtocolContext } from "../src/protocol.js";
import { parseFrontmatter, renderFrontmatterEntry, replaceFrontmatterEntry } from "../src/frontmatter.js";
import { handleRequest } from "../src/api.js";
import { createAuthState } from "../src/auth.js";

// The app tab calls with its own origin and the session cookie it was handed.
const APP_AUTH = createAuthState("app-test-token");
const APP_SESSION = `ascend_session=${APP_AUTH.sessionSecret}`;
import { PRESETS_PATH } from "@ascend/shared";
import { updatePreset } from "../src/presets.js";

// Presets through their public seam — socket commands and HTTP routes over a
// real bootstrapped vault — asserting what the user could see: the list the
// Focus settings page draws, and the text of Core/Presets.md on disk.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let database: Database;
let context: ProtocolContext;
let commandId = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-presets-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
  context = {
    vault,
    database,
    logger: { tail: async () => "" },
    events: createEventLog(100),
    extensions: createExtensionRegistry(),
    dedup: createDedupCache(60_000),
    describe: () => ({ vault, environment: "development", port: 0 }),
    snapshot: () =>
      serviceState({ vault, database }, { port: 0, environment: "development", startedAt: 0 }),
  };
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function send(type: string, payload: Record<string, unknown> = {}): Promise<ProtocolEnvelope> {
  commandId += 1;
  const replies = await handleMessage(
    context,
    JSON.stringify({ v: 1, id: `p${commandId}`, kind: "command", type, payload }),
  );
  expect(replies).toHaveLength(1);
  return replies[0]!;
}

async function ok(type: string, payload: Record<string, unknown> = {}): Promise<Preset[]> {
  const reply = await send(type, payload);
  if (reply.kind !== "response") throw new Error(`${type} failed: ${JSON.stringify(reply.payload)}`);
  return (reply.payload as { presets: Preset[] }).presets;
}

async function failure(type: string, payload: Record<string, unknown>): Promise<string> {
  const reply = await send(type, payload);
  expect(reply.kind).toBe("error");
  return (reply.payload as { code: string }).code;
}

async function file(): Promise<string> {
  return readFile(path.join(vault, PRESETS_PATH), "utf8");
}

const READING: Preset = {
  name: "Reading",
  allowlist: ["https://Scholar.Google.com/scholar?q=x"],
  blocklist: ["youtube.com"],
  hard: [],
  soft: ["news.ycombinator.com"],
  phrase: "I'm leaving the paper",
  suggestedMinutes: 25,
};

describe("listing", () => {
  test("lists the seeded Deep Preset from the index", async () => {
    const presets = await ok("preset.list");
    expect(presets.map((preset) => preset.name)).toEqual(["Deep"]);
    expect(presets[0]?.suggestedMinutes).toBe(50);
  });

  test("is open to the socket", async () => {
    const { COMMANDS } = await import("../src/protocol.js");
    for (const type of ["preset.list", "preset.create", "preset.update", "preset.delete"]) {
      expect(COMMANDS).toContain(type as (typeof COMMANDS)[number]);
    }
  });
});

describe("the round trip to Core/Presets.md", () => {
  test("creating writes the file at once, normalised, keeping the id and body", async () => {
    const before = parseFrontmatter(await file()).frontmatter;
    const presets = await ok("preset.create", { preset: READING });
    expect(presets.map((preset) => preset.name)).toEqual(["Deep", "Reading"]);

    const text = await file();
    const { frontmatter } = parseFrontmatter(text);
    expect(frontmatter.id).toBe(before.id);
    const written = (frontmatter.presets as Record<string, unknown>[])[1];
    expect(written).toEqual({
      name: "Reading",
      allowlist: ["scholar.google.com"],
      blocklist: ["news.ycombinator.com", "youtube.com"],
      hard: ["youtube.com"],
      soft: ["news.ycombinator.com"],
      phrase: "I'm leaving the paper",
      "suggested-duration-minutes": 25,
    });
    // Plain YAML an Obsidian reader takes the same way: block lists, and an
    // apostrophe mid-scalar, which YAML needs no quotes for.
    expect(text).toContain(`  - name: Reading
    allowlist:
      - scholar.google.com
    blocklist:
      - news.ycombinator.com
      - youtube.com
    hard:
      - youtube.com
    soft:
      - news.ycombinator.com
    phrase: I'm leaving the paper
    suggested-duration-minutes: 25`);
  });

  test("the Dungeon launcher sees a new Preset without a rescan", async () => {
    await ok("preset.create", { preset: READING });
    const reply = await send("dungeon.state");
    const names = (reply.payload as { presets: Preset[] }).presets.map((preset) => preset.name);
    expect(names).toEqual(["Deep", "Reading"]);
  });

  test("editing renames in place and keeps keys the page does not know", async () => {
    const original = await file();
    await writeFile(
      path.join(vault, PRESETS_PATH),
      original.replace("    suggested-duration-minutes: 50", "    suggested-duration-minutes: 50\n    colour: teal"),
      "utf8",
    );
    await ok("preset.create", { preset: READING });

    const deep = (await ok("preset.list"))[0]!;
    const presets = await ok("preset.update", {
      name: "Deep",
      preset: { ...deep, name: "Deep Work", suggestedMinutes: 90, soft: [...deep.soft, "youtube.com"] },
    });
    expect(presets.map((preset) => preset.name)).toEqual(["Deep Work", "Reading"]);
    const entry = (parseFrontmatter(await file()).frontmatter.presets as Record<string, unknown>[])[0];
    expect(entry?.name).toBe("Deep Work");
    expect(entry?.colour).toBe("teal");
    expect(entry?.["suggested-duration-minutes"]).toBe(90);
    expect(entry?.soft).toEqual(["reddit.com", "x.com", "youtube.com"]);
    expect(entry?.phrase).toBe("I am choosing distraction over my goal");
  });

  test("deleting removes the entry and nothing else", async () => {
    await ok("preset.create", { preset: READING });
    const presets = await ok("preset.delete", { name: "Deep" });
    expect(presets.map((preset) => preset.name)).toEqual(["Reading"]);
    const text = await file();
    expect(text).not.toContain("facebook.com");
    expect(parseFrontmatter(text).frontmatter.id).toBeString();

    expect(await ok("preset.delete", { name: "Reading" })).toEqual([]);
    expect(parseFrontmatter(await file()).frontmatter.presets).toEqual([]);
  });

  test("a hand edit shows up after a rescan, and the next write builds on it", async () => {
    const text = await file();
    await writeFile(
      path.join(vault, PRESETS_PATH),
      text.replace(/\n---\n/, "\n  - name: Obsidian\n    blocklist: [twitch.tv]\n---\n"),
      "utf8",
    );
    // The index has not seen the edit yet.
    expect((await ok("preset.list")).map((preset) => preset.name)).toEqual(["Deep"]);
    await scanVault(database, vault);
    const presets = await ok("preset.list");
    expect(presets.map((preset) => preset.name)).toEqual(["Deep", "Obsidian"]);
    expect(presetBlocks(presets[1]!)).toEqual([{ host: "twitch.tv", kind: "hard" }]);

    await ok("preset.create", { preset: READING });
    expect((await ok("preset.list")).map((preset) => preset.name)).toEqual(["Deep", "Obsidian", "Reading"]);
  });

  test("a hand-edited host is read in the one form a Dungeon enforces", async () => {
    const text = await file();
    await writeFile(
      path.join(vault, PRESETS_PATH),
      text.replace(
        /\n---\n/,
        '\n  - name: Messy\n    allowlist: ["https://www.GitHub.com/me"]\n    blocklist: [YouTube.com/, www.reddit.com, "not a site"]\n    soft: [WWW.Reddit.com]\n---\n',
      ),
      "utf8",
    );
    await scanVault(database, vault);
    const messy = (await ok("preset.list")).find((preset) => preset.name === "Messy")!;
    expect(messy.allowlist).toEqual(["github.com"]);
    expect(presetBlocks(messy)).toEqual([
      { host: "reddit.com", kind: "soft" },
      { host: "youtube.com", kind: "hard" },
    ]);
  });

  test("a write the index has not caught up with is not overwritten", async () => {
    const text = await file();
    await writeFile(
      path.join(vault, PRESETS_PATH),
      text.replace(/\n---\n/, "\n  - name: Unscanned\n    blocklist: []\n---\n"),
      "utf8",
    );
    const presets = await ok("preset.create", { preset: READING });
    expect(presets.map((preset) => preset.name)).toEqual(["Deep", "Unscanned", "Reading"]);
  });

  test("a missing file is created with the Preset", async () => {
    await rm(path.join(vault, PRESETS_PATH));
    const presets = await ok("preset.create", { preset: READING });
    expect(presets.map((preset) => preset.name)).toEqual(["Reading"]);
    expect(parseFrontmatter(await file()).frontmatter.id).toBeString();
  });
});

describe("renaming a Preset carries the Realms that name it", () => {
  const CODING = "---\r\nrealm: Coding\r\nkind: realm\r\npresets: [Deep, Skim]\r\ndefault-preset: Deep\r\nallowlist: [github.com]\r\n---\r\n\r\n# Coding\r\n";
  const WRITING = "---\nrealm: Writing\nkind: realm\npresets: [Skim]\ndefault-preset: Skim\n---\n\n# Writing\n";

  async function realmFile(name: string): Promise<string> {
    return readFile(path.join(vault, name, ".realm.md"), "utf8");
  }

  beforeEach(async () => {
    for (const [name, text] of [["Coding", CODING], ["Writing", WRITING]] as const) {
      await mkdir(path.join(vault, name), { recursive: true });
      await writeFile(path.join(vault, name, ".realm.md"), text, "utf8");
    }
    await rebuildIndex(database, vault);
  });

  async function renameDeep(write?: (filePath: string, contents: string) => Promise<void>) {
    const deep = (await ok("preset.list"))[0]!;
    return updatePreset({ vault, database, ...(write ? { write } : {}) }, "Deep", { ...deep, name: "Deep Work" });
  }

  test("rewrites presets: and default-preset:, and nothing else in the file", async () => {
    const core = await realmFile("Core");
    await renameDeep();

    const coding = await realmFile("Coding");
    const config = parseFrontmatter(coding).frontmatter;
    expect(config.presets).toEqual(["Deep Work", "Skim"]);
    expect(config["default-preset"]).toBe("Deep Work");
    expect(config.allowlist).toEqual(["github.com"]);
    // Only the two keys moved; the rest, and the file's own line endings, stay.
    expect(coding).toBe(
      "---\r\nrealm: Coding\r\nkind: realm\r\npresets:\r\n  - Deep Work\r\n  - Skim\r\ndefault-preset: Deep Work\r\nallowlist: [github.com]\r\n---\r\n\r\n# Coding\r\n",
    );
    // Core names Deep only as its default; its empty list is left as it was.
    expect(await realmFile("Core")).toBe(core.replace("default-preset: Deep\n", "default-preset: Deep Work\n"));
    // The index sees the new names at once, so the launcher keeps its default.
    const indexed = queryRealms(database).find((realm) => realm.path === "Coding");
    expect(indexed?.config["default-preset"]).toBe("Deep Work");
  });

  test("a Realm that does not name the Preset is left byte for byte", async () => {
    await renameDeep();
    expect(await realmFile("Writing")).toBe(WRITING);
  });

  test("a failed Realm write puts every file back", async () => {
    const before = {
      presets: await file(),
      core: await realmFile("Core"),
      coding: await realmFile("Coding"),
    };
    // Core is written first and succeeds; Coding then fails.
    const failing = async (filePath: string, contents: string) => {
      if (filePath.includes(`${path.sep}Coding${path.sep}`)) throw new Error("disk full");
      await writeFileAtomic(filePath, contents);
    };
    await expect(renameDeep(failing)).rejects.toThrow("disk full");

    expect(await file()).toBe(before.presets);
    expect(await realmFile("Core")).toBe(before.core);
    expect(await realmFile("Coding")).toBe(before.coding);
    expect((await ok("preset.list")).map((preset) => preset.name)).toEqual(["Deep"]);
    expect(queryRealms(database).find((realm) => realm.path === "Core")?.config["default-preset"]).toBe("Deep");
  });

  test("an edit that keeps the name writes no Realm", async () => {
    const deep = (await ok("preset.list"))[0]!;
    await ok("preset.update", { name: "Deep", preset: { ...deep, suggestedMinutes: 25 } });
    expect(await realmFile("Coding")).toBe(CODING);
  });
});

describe("what the page may not write", () => {
  test("a duplicate name, in any case", async () => {
    expect(await failure("preset.create", { preset: { ...READING, name: "deep" } })).toBe("preset_exists");
  });

  test("a site that is not a hostname", async () => {
    expect(
      await failure("preset.create", { preset: { ...READING, blocklist: ["not a site"] } }),
    ).toBe("invalid_preset");
  });

  test("a phrase only an escape could write", async () => {
    expect(
      await failure("preset.create", { preset: { ...READING, phrase: `it's "quoted": really` } }),
    ).toBe("invalid_preset");
  });

  test("a duration outside the Dungeon's range", async () => {
    expect(await failure("preset.create", { preset: { ...READING, suggestedMinutes: 0 } })).toBe("invalid_preset");
    expect(await failure("preset.create", { preset: { ...READING, suggestedMinutes: 481 } })).toBe(
      "invalid_preset",
    );
  });

  test("an edit or delete of a Preset that is not there", async () => {
    expect(await failure("preset.update", { name: "Nope", preset: READING })).toBe("unknown_preset");
    expect(await failure("preset.delete", { name: "Nope" })).toBe("unknown_preset");
  });

  test("a failed write leaves the file untouched", async () => {
    const before = await file();
    await failure("preset.create", { preset: { ...READING, name: "" } });
    expect(await file()).toBe(before);
  });
});

describe("the HTTP routes the Focus settings page uses", () => {
  const PORT = 45998;
  const ORIGIN = `http://127.0.0.1:${PORT}`;

  function call(method: string, route: string, body?: unknown): Promise<Response> {
    return handleRequest(
      new Request(`${ORIGIN}${route}`, {
        method,
        headers: { origin: ORIGIN, cookie: APP_SESSION, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      {
        config: { environment: "development", vault, portPreferences: [] },
        vault,
        database,
        cacheDirectory: path.join(vault, ".ascend-dev"),
        configDir: path.join(root, "config"),
        logger: { tail: async () => "" },
        auth: APP_AUTH,
        startedAt: 0,
        appDistDirectory: path.join(root, "dist"),
        extensions: createExtensionRegistry(),
        getPort: () => PORT,
        stop: async () => {},
      },
    );
  }

  test("run the same commands as the socket", async () => {
    const listed = (await (await call("GET", "/api/presets")).json()) as { presets: Preset[] };
    expect(listed.presets.map((preset) => preset.name)).toEqual(["Deep"]);

    const created = await call("POST", "/api/presets/create", { preset: READING });
    expect(created.status).toBe(200);
    const updated = await call("POST", "/api/presets/update", {
      name: "Reading",
      preset: { ...READING, suggestedMinutes: 30 },
    });
    expect(((await updated.json()) as { presets: Preset[] }).presets[1]?.suggestedMinutes).toBe(30);

    const duplicate = await call("POST", "/api/presets/create", { preset: READING });
    expect(duplicate.status).toBe(409);

    const removed = await call("POST", "/api/presets/delete", { name: "Reading" });
    expect(((await removed.json()) as { presets: Preset[] }).presets).toHaveLength(1);
  });
});

describe("the frontmatter writer", () => {
  const roundTrip = (value: unknown) =>
    parseFrontmatter(`---\n${renderFrontmatterEntry("value", value).join("\n")}\n---\n`).frontmatter.value;

  test("reads back what it writes", () => {
    const values: unknown[] = [
      "plain text",
      "with: colon",
      "#tag",
      "trailing #comment",
      "50",
      "true",
      "[not a list]",
      " padded ",
      "it's",
      42,
      false,
      ["a: b", "plain", "'quoted'"],
      [{ name: "Deep", list: ["x.com"], nested: { deeper: [1, 2] } }, { name: "Two" }],
      { map: { inner: "value" }, empty: [] },
    ];
    for (const value of values) expect(roundTrip(value)).toEqual(value);
  });

  test("refuses what only an escape could write", () => {
    expect(() => renderFrontmatterEntry("value", "two\nlines")).toThrow();
    expect(() => renderFrontmatterEntry("value", `both ' and " with: colon`)).toThrow();
  });

  test("replaces one key and leaves the rest of the note alone", () => {
    const note = "---\nid: abc\npresets:\n  - name: Old\n\n# a comment\nother: kept\n---\n\n# Body\n";
    const next = replaceFrontmatterEntry(note, "presets", [{ name: "New" }]);
    expect(next).toBe("---\nid: abc\npresets:\n  - name: New\n\n# a comment\nother: kept\n---\n\n# Body\n");
  });

  test("adds a key, or a whole frontmatter block, where there is none", () => {
    expect(replaceFrontmatterEntry("---\nid: abc\n---\nBody\n", "presets", [])).toBe(
      "---\nid: abc\npresets: []\n---\nBody\n",
    );
    expect(replaceFrontmatterEntry("Body\n", "presets", [])).toBe("---\npresets: []\n---\n\nBody\n");
    expect(replaceFrontmatterEntry("", "presets", [])).toBe("---\npresets: []\n---\n");
  });
});

describe("hostnames", () => {
  test("are normalised from what a user pastes", () => {
    expect(normaliseHost(" https://WWW.Reddit.com/r/all?x=1 ")).toBe("reddit.com");
    expect(normaliseHost("localhost:5173")).toBe("localhost");
    expect(normaliseHost("x.com.")).toBe("x.com");
    expect(normaliseHost("not a site")).toBeUndefined();
    expect(normaliseHost("-bad.com")).toBeUndefined();
    expect(normaliseHost("")).toBeUndefined();
  });
});
