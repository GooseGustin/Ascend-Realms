import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { migrateDatabase } from "../src/migrate.js";
import { rebuildIndex } from "../src/indexer.js";
import { bootstrapVault } from "../src/vault.js";
import { imageCandidates, isWebp, readVaultImage, saveAttachment } from "../src/attachments.js";

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let database: Database;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-attachments-"));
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

/** The smallest byte string that passes the WebP check. */
function webp(extra = "x"): Uint8Array {
  return new TextEncoder().encode(`RIFF\0\0\0\0WEBPVP8 ${extra}`);
}

describe("imageCandidates", () => {
  test("looks beside the note, then from the root, then in attachments folders", () => {
    expect(imageCandidates("pic.png", "Coding/Notes/a.md")).toEqual([
      "Coding/Notes/pic.png",
      "pic.png",
      "Coding/attachments/pic.png",
      "Core/attachments/pic.png",
    ]);
  });

  test("follows ../ within the vault, decodes %20, and drops paths that leave it", () => {
    expect(imageCandidates("../attachments/my%20pic.webp", "Coding/Notes/a.md")[0]).toBe(
      "Coding/attachments/my pic.webp",
    );
    expect(imageCandidates("../../../etc/passwd.png", "Coding/a.md")).not.toContain("../etc/passwd.png");
    expect(imageCandidates("/Core/x.png", "Coding/a.md")).toEqual(["Core/x.png"]);
  });
});

describe("readVaultImage", () => {
  test("serves an image beside the note, with its type", async () => {
    await writeFile(path.join(vault, "Core", "pic.png"), "png-bytes");
    const image = await readVaultImage(vault, "pic.png", "Core/Inbox.md");
    expect(image.type).toBe("image/png");
    expect(new TextDecoder().decode(image.bytes)).toBe("png-bytes");
  });

  test("never serves a note, config or a dot-folder, whatever the reference says", async () => {
    for (const reference of ["Inbox.md", ".realm.md", "../.ascend/cache.png", "/.git/config"]) {
      await expect(readVaultImage(vault, reference, "Core/Inbox.md")).rejects.toMatchObject({ status: 404 });
    }
  });

  test("a missing image is a 404", async () => {
    await expect(readVaultImage(vault, "nope.png", "Core/Inbox.md")).rejects.toMatchObject({ status: 404 });
  });
});

describe("saveAttachment", () => {
  test("stores WebP by content hash in the Realm's attachments folder, once", async () => {
    const changed: string[][] = [];
    const context = { vault, database, onChange: (paths: string[]) => changed.push(paths) };
    const first = await saveAttachment(context, "Core", webp());
    expect(first.path).toMatch(/^Core\/attachments\/[0-9a-f]{64}\.webp$/);
    expect(isWebp(new Uint8Array(await readFile(path.join(vault, first.path))))).toBe(true);
    const again = await saveAttachment(context, "Core", webp());
    expect(again.path).toBe(first.path);
    expect(changed).toEqual([[first.path]]);
  });

  test("refuses bytes that are not WebP, and an unknown Realm", async () => {
    const context = { vault, database };
    await expect(saveAttachment(context, "Core", new TextEncoder().encode("<svg/>"))).rejects.toMatchObject({
      code: "invalid_payload",
    });
    await mkdir(path.join(vault, "Loose"), { recursive: true });
    await expect(saveAttachment(context, "Loose", webp())).rejects.toMatchObject({ code: "unknown_realm" });
    await expect(saveAttachment(context, "../outside", webp())).rejects.toMatchObject({ code: "unknown_realm" });
  });
});
