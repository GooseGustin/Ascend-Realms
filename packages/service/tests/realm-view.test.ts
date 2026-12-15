import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { isLightColour, PALETTES } from "@ascend/shared";
import { migrateDatabase } from "../src/migrate.js";
import { queryRealms, rebuildIndex } from "../src/indexer.js";
import { bootstrapVault } from "../src/vault.js";
import { setRealmViewAndIndex } from "../src/operations.js";

// The theme picker's write: a Realm's `view:` block in its `.realm.md`.

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let database: Database;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-realm-view-"));
  vault = path.join(root, "vault");
  await bootstrapVault(vault);
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  await rebuildIndex(database, vault);
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

const coreConfig = () => readFile(path.join(vault, "Core", ".realm.md"), "utf8");

describe("setRealmViewAndIndex", () => {
  test("rewrites the colours, keeps typography and every other line, and reindexes", async () => {
    const before = await coreConfig();
    const realm = await setRealmViewAndIndex({ vault, database }, "Core", {
      background: "#2a1238",
      accent: "#9333ea",
    });

    const after = await coreConfig();
    expect(after).toContain("background: '#2a1238'");
    expect(after).toContain("accent: '#9333ea'");
    expect(after).toContain("typography: sans");
    // Everything outside `view:` is untouched.
    const outside = (text: string) => text.replace(/view:\n(?: {2}.*\n)+/, "");
    expect(outside(after)).toBe(outside(before));

    const view = realm.config.view as Record<string, unknown>;
    expect(view.background).toBe("#2a1238");
    const listed = queryRealms(database).find((item) => item.path === "Core");
    expect((listed?.config.view as Record<string, unknown>).accent).toBe("#9333ea");
  });

  test("refuses a colour that is not a 6-digit hex, and writes nothing", async () => {
    const before = await coreConfig();
    await expect(
      setRealmViewAndIndex({ vault, database }, "Core", { background: "purple", accent: "#9333ea" }),
    ).rejects.toMatchObject({ code: "invalid_view" });
    expect(await coreConfig()).toBe(before);
  });

  test("refuses a Realm that does not exist or walks out of the vault", async () => {
    const view = { background: "#2a1238", accent: "#9333ea" };
    for (const realm of ["Nowhere", "..", "../outside", ".git"]) {
      await expect(setRealmViewAndIndex({ vault, database }, realm, view)).rejects.toMatchObject({
        code: expect.stringMatching(/unknown_realm|invalid/),
      });
    }
  });

  test("adds a view block to a Realm config that has none", async () => {
    const file = path.join(vault, "Core", ".realm.md");
    await writeFile(file, "---\nrealm: Core\nkind: core\n---\n\n# Core\n");
    await rebuildIndex(database, vault);
    await setRealmViewAndIndex({ vault, database }, "Core", { background: "#0f2747", accent: "#2563eb" });
    const after = await coreConfig();
    expect(after).toContain("view:\n  background: '#0f2747'\n  accent: '#2563eb'");
    expect(after).toContain("# Core");
  });
});

describe("PALETTES", () => {
  test("every theme has a unique id and valid colours", () => {
    const ids = new Set(PALETTES.map((palette) => palette.id));
    expect(ids.size).toBe(PALETTES.length);
    for (const palette of PALETTES) {
      expect(palette.background).toMatch(/^#[0-9a-f]{6}$/);
      expect(palette.accent).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("includes light canvases and black and white, told apart by lightness", () => {
    const light = PALETTES.filter((palette) => isLightColour(palette.background)).map((palette) => palette.id);
    expect(light).toEqual(expect.arrayContaining(["white-black", "grey-black", "ivory-sapphire", "mist-pine"]));
    expect(PALETTES.find((palette) => palette.id === "black-white")).toMatchObject({ background: "#000000" });
    expect(isLightColour("#000000")).toBe(false);
    expect(isLightColour("#1d4475")).toBe(false);
    expect(isLightColour("#ffffff")).toBe(true);
    expect(isLightColour("#d4d4d8")).toBe(true);
    expect(isLightColour("not a colour")).toBe(false);
  });
});
