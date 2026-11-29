import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseFrontmatter } from "../src/frontmatter.js";
import { countInboxItems, sweepReviewed } from "../src/inbox.js";
import { copyEntry, moveEntry, renameEntry } from "../src/relocate.js";
import { startService, type RunningService } from "../src/server.js";
import {
  bootstrapVault,
  createTask,
  ensureNoteIdentity,
  ensureVaultIdentity,
  listRealms,
  saveNote,
} from "../src/vault.js";

// A few of these start a real Service, which can pass Bun's 5 s default
// under a loaded full-suite run.
setDefaultTimeout(30_000);

/**
 * Issue #44: the vault's bootstrap and its identity frontmatter could destroy
 * or move what the user owns. Each test here pins one way that happened.
 */

let root: string;
let vault: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-integrity-"));
  vault = path.join(root, "vault");
  await mkdir(vault, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function read(relative: string): Promise<string> {
  return readFile(path.join(vault, relative), "utf8");
}

async function exists(relative: string): Promise<boolean> {
  return stat(path.join(vault, relative)).then(
    () => true,
    () => false,
  );
}

async function temporaries(relative: string): Promise<string[]> {
  return (await readdir(path.join(vault, relative))).filter((name) => name.endsWith(".tmp"));
}

const ID_LINE = /^id: [0-9a-f-]{36}$/m;

/**
 * A path that exists and cannot be read as a file stands in for an `EBUSY` or
 * `EPERM` from antivirus or a sync client: the read fails with something
 * other than `ENOENT`. A real lock cannot be held portably from a test.
 */
describe("a failed read never becomes an empty file", () => {
  it("createTask surfaces the error and writes nothing", async () => {
    await mkdir(path.join(vault, "Core", "Busy.md", "inside"), { recursive: true });

    await expect(createTask(vault, "Core/Busy.md", "New task")).rejects.toThrow();

    // Before the fix the read became "" and an atomic write was attempted,
    // which on a real file would have replaced the note with one task line.
    expect(await temporaries("Core")).toEqual([]);
    expect((await stat(path.join(vault, "Core", "Busy.md"))).isDirectory()).toBe(true);
  });

  it("createTask still starts a note that does not exist", async () => {
    await createTask(vault, "Core/Fresh.md", "First task");
    const content = await read("Core/Fresh.md");
    expect(content).toMatch(ID_LINE);
    expect(content).toContain("- [ ] First task ^");
  });

  it("the inbox surfaces an unreadable file instead of reading it as empty", async () => {
    await mkdir(path.join(vault, "Core", "Inbox.md", "inside"), { recursive: true });
    const context = { vault, cacheDirectory: path.join(vault, ".ascend-dev"), database: undefined as never };

    // The sweep rewrites the inbox, so it must not run on an inbox it never read.
    await expect(sweepReviewed(context)).rejects.toThrow();
    await expect(countInboxItems(vault)).rejects.toThrow();
    expect(await temporaries("Core")).toEqual([]);
  });

  it("listRealms surfaces an unreadable Core config instead of reading it as empty", async () => {
    await mkdir(path.join(vault, "Core", ".realm.md", "inside"), { recursive: true });
    await expect(listRealms(vault)).rejects.toThrow();
  });
});

describe("frontmatter with a byte-order mark or CRLF endings", () => {
  const crlf = "---\r\ntitle: Windows note\r\n---\r\n\r\n# Heading\r\n\r\nBody line.\r\n";

  it("keeps one block in a CRLF note and adds the id inside it", () => {
    const result = ensureNoteIdentity(crlf);
    expect(result.match(/^---\r?$/gm)).toHaveLength(2);
    expect(result).toMatch(/^id: [0-9a-f-]{36}\r$/m);
    expect(result).toContain("title: Windows note\r\n");
    // Every line ending is still CRLF: no bare LF was introduced.
    expect(result.replace(/\r\n/g, "")).not.toContain("\n");
    expect(parseFrontmatter(result).frontmatter.title).toBe("Windows note");
  });

  it("keeps one block in a note with a BOM, and keeps the BOM", () => {
    const result = ensureNoteIdentity("﻿---\ntitle: Marked\n---\n\nBody\n");
    expect(result.startsWith("﻿---\nid: ")).toBe(true);
    expect(result.match(/^﻿?---$/gm)).toHaveLength(2);
    expect(parseFrontmatter(result).frontmatter.title).toBe("Marked");
  });

  it("keeps one block with both a BOM and CRLF", () => {
    const result = ensureNoteIdentity(`﻿${crlf}`);
    expect(result.startsWith("﻿---\r\nid: ")).toBe(true);
    expect(result.match(/^﻿?---\r$/gm)).toHaveLength(2);
    expect(result.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("leaves a CRLF or BOM note that already has an id byte for byte alone", () => {
    const withId = "﻿---\r\nid: 0f9a3c1e-1111-4222-8333-944455556666\r\ntitle: Done\r\n---\r\nBody\r\n";
    expect(ensureNoteIdentity(withId)).toBe(withId);
  });

  it("gives a CRLF note without frontmatter a CRLF block", () => {
    const result = ensureNoteIdentity("# Plain\r\nText\r\n");
    expect(result).toMatch(/^---\r\nid: [0-9a-f-]{36}\r\ncreated: \S+\r\n---\r\n\r\n# Plain\r\nText\r\n$/);
  });

  it("saveNote round-trips a BOM and CRLF note with one block", async () => {
    await saveNote(vault, "Core/Windows.md", `﻿${crlf}`);
    const first = await read("Core/Windows.md");
    await saveNote(vault, "Core/Windows.md", first);
    const second = await read("Core/Windows.md");

    expect(second).toBe(first);
    expect(second.startsWith("﻿---\r\n")).toBe(true);
    expect(second.match(/^﻿?---\r$/gm)).toHaveLength(2);
    expect(second.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("the vault-wide identity migration does not duplicate a CRLF block", async () => {
    await write("Core/Old.md", crlf);
    await ensureVaultIdentity(vault);
    await ensureVaultIdentity(vault);
    const content = await read("Core/Old.md");
    expect(content.match(/^---\r?$/gm)).toHaveLength(2);
    expect(content.match(/^id: /gm)).toHaveLength(1);
  });

  it("a copied CRLF note gets an id of its own", async () => {
    await write("Coding/.realm.md", "---\nrealm: Coding\n---\n");
    const id = "0f9a3c1e-1111-4222-8333-944455556666";
    await write("Coding/A.md", `﻿---\r\nid: ${id}\r\n---\r\nBody\r\n`);
    await mkdir(path.join(vault, "Coding", "Copies"), { recursive: true });

    await copyEntry(vault, "Coding/A.md", "Coding/Copies");

    const copy = await read("Coding/Copies/A.md");
    expect(copy).not.toContain(id);
    expect(copy).toMatch(/^﻿---\r\nid: [0-9a-f-]{36}\r\n---\r\nBody\r\n$/);
  });
});

describe("root notes", () => {
  it("are adopted into Core on the first bootstrap, except the vault's own description files", async () => {
    await write("Old.md", "old\n");
    await write("README.md", "readme\n");
    await write("CLAUDE.md", "claude\n");
    await write("AGENTS.md", "agents\n");

    await bootstrapVault(vault, "development");

    expect(await read("Core/Old.md")).toBe("old\n");
    expect(await exists("Old.md")).toBe(false);
    expect(await read("README.md")).toBe("readme\n");
    expect(await read("CLAUDE.md")).toBe("claude\n");
    expect(await read("AGENTS.md")).toBe("agents\n");
  });

  it("are not moved again on later starts", async () => {
    await bootstrapVault(vault, "development");
    await write("Later.md", "put back at the root\n");

    await bootstrapVault(vault, "development");

    expect(await read("Later.md")).toBe("put back at the root\n");
    expect(await exists("Core/Later.md")).toBe(false);
  });

  it("are not moved again when the cache is deleted", async () => {
    await bootstrapVault(vault, "development");
    await write("Later.md", "still here\n");
    await rm(path.join(vault, ".ascend-dev"), { recursive: true, force: true });

    await bootstrapVault(vault, "development");

    expect(await read("Later.md")).toBe("still here\n");
  });

  it("can be moved from the explorer, since a root note is not a Realm", async () => {
    await bootstrapVault(vault, "development");
    await write("README.md", "readme\n");
    await moveEntry(vault, "README.md", "Core");
    expect(await read("Core/README.md")).toBe("readme\n");
  });
});

describe("the lock comes before bootstrap", () => {
  let first: RunningService | undefined;

  afterEach(async () => {
    await first?.stop();
    first = undefined;
  });

  it("a second start fails without touching its vault", async () => {
    const configDir = path.join(root, "config");
    first = await startService({ vault, configDir, environment: "development" });

    const second = path.join(root, "second");
    await mkdir(second);
    await writeFile(path.join(second, "Loose.md"), "loose\n", "utf8");

    await expect(
      startService({ vault: second, configDir, environment: "development" }),
    ).rejects.toThrow();

    expect((await readdir(second)).sort()).toEqual(["Loose.md"]);
  });
});

describe("renameEntry", () => {
  beforeEach(async () => {
    await write("Coding/.realm.md", "---\nrealm: Coding\n---\n");
    await write("Core/.realm.md", "---\nrealm: Core\n---\n");
  });

  it("refuses to rename a Realm root or Core", async () => {
    await expect(renameEntry(vault, "Coding", "Programming")).rejects.toThrow(/Realm/);
    await expect(renameEntry(vault, "Core", "Hub")).rejects.toThrow(/Realm/);
    expect(await exists("Coding/.realm.md")).toBe(true);
    expect(await exists("Core/.realm.md")).toBe(true);
  });

  it("refuses to rename a Realm's .realm.md", async () => {
    await expect(renameEntry(vault, "Coding/.realm.md", "config")).rejects.toThrow();
    expect(await exists("Coding/.realm.md")).toBe(true);
  });

  it("changes only the case of a note's name", async () => {
    await write("Coding/note.md", "body\n");
    const result = await renameEntry(vault, "Coding/note.md", "Note");
    expect(result.to).toBe("Coding/Note.md");
    expect(await readdir(path.join(vault, "Coding"))).toContain("Note.md");
    expect(await readdir(path.join(vault, "Coding"))).not.toContain("note.md");
    expect(await read("Coding/Note.md")).toBe("body\n");
  });

  it("changes only the case of a folder's name", async () => {
    await write("Coding/ideas/a.md", "a\n");
    await renameEntry(vault, "Coding/ideas", "Ideas");
    expect(await readdir(path.join(vault, "Coding"))).toContain("Ideas");
    expect(await read("Coding/Ideas/a.md")).toBe("a\n");
  });

  it("still refuses a different file that already holds the name", async () => {
    await write("Coding/B.md", "b\n");
    await write("Coding/C.md", "c\n");
    await expect(renameEntry(vault, "Coding/B.md", "C")).rejects.toThrow("already exists");
    expect(await read("Coding/C.md")).toBe("c\n");
  });
});

describe("stray .tmp files", () => {
  const uuid = "0f9a3c1e-1111-4222-8333-944455556666";

  it("are swept from the vault, leaving the user's own .tmp files and the trash alone", async () => {
    await write(`Coding/Note.md.1234.${uuid}.tmp`, "half a write");
    await write(`Note.md.99.${uuid}.tmp`, "half a write");
    await write("Coding/mine.tmp", "the user's");
    const trashed = `.ascend-dev/trash/20260101-folder/content/Draft.md.1234.${uuid}.tmp`;
    await write(trashed, "part of a trashed folder");
    await write(`.ascend-dev/leftover.${uuid}.tmp`, "cache leftover");

    await bootstrapVault(vault, "development");

    expect(await exists(`Coding/Note.md.1234.${uuid}.tmp`)).toBe(false);
    expect(await exists(`Note.md.99.${uuid}.tmp`)).toBe(false);
    expect(await read("Coding/mine.tmp")).toBe("the user's");
    expect(await read(trashed)).toBe("part of a trashed folder");
    expect(await exists(`.ascend-dev/leftover.${uuid}.tmp`)).toBe(false);
  });

  it("are gitignored in a vault that is a repository, keeping the user's rules", async () => {
    await mkdir(path.join(vault, ".git"));
    await write(".gitignore", "node_modules/");

    await bootstrapVault(vault, "development");
    await bootstrapVault(vault, "development");

    expect(await read(".gitignore")).toBe("node_modules/\n*.tmp\n");
  });

  it("leave a vault that is not a repository without a .gitignore", async () => {
    await bootstrapVault(vault, "development");
    expect(await exists(".gitignore")).toBe(false);
  });
});
