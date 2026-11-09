import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  bootstrapVault,
  createProject,
  createRealm,
  createTask,
  ensureVaultIdentity,
  parseFrontmatter,
} from "../src/vault.js";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let vault: string;

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-identity-"));
});

afterEach(async () => {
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

async function frontmatterOf(relative: string): Promise<Record<string, unknown>> {
  return parseFrontmatter(await read(relative)).frontmatter;
}

describe("bootstrap", () => {
  test("does not overwrite a seeded note the user has since edited", async () => {
    await bootstrapVault(vault, "development");
    const mine = "---\nid: 3f1c0b64-1f3e-4a2b-9a6f-2c3d4e5f6a7b\n---\n\n# Goals\n\nShip Ascend.\n";
    await write("Core/Goals.md", mine);

    await bootstrapVault(vault, "development");

    expect(await read("Core/Goals.md")).toBe(mine);
  });

  test("gives every seeded note an id, and the Daily folder none", async () => {
    await bootstrapVault(vault, "development");

    for (const note of [
      "Core/Tasks.md",
      "Core/Inbox.md",
      "Core/Welcome.md",
      "Core/Goals.md",
      "Core/Profile.md",
    ]) {
      expect(String((await frontmatterOf(note)).id)).toMatch(ID);
    }
  });

  test("keeps Presets.md's own frontmatter when adding an id", async () => {
    await bootstrapVault(vault, "development");

    const contents = await read("Core/Presets.md");
    expect(String((await frontmatterOf("Core/Presets.md")).id)).toMatch(ID);
    expect(contents).toContain("presets:");
    expect(contents).toContain("name: Deep");
  });

  test("leaves .realm.md without an id, because it is configuration", async () => {
    await bootstrapVault(vault, "development");

    // The widget entries have their own `id:` keys, so this asks the parsed
    // frontmatter rather than the raw text.
    expect((await frontmatterOf("Core/.realm.md")).id).toBeUndefined();
    expect(await read("Core/.realm.md")).toContain("realm: Core");
  });
});

describe("creation paths", () => {
  test("a new Realm's Tasks.md carries an id", async () => {
    await bootstrapVault(vault, "development");
    await createRealm(vault, "Coding");

    expect(String((await frontmatterOf("Coding/Tasks.md")).id)).toMatch(ID);
  });

  test("a new Realm has no Inbox.md — there is one inbox, in Core", async () => {
    await bootstrapVault(vault, "development");
    await createRealm(vault, "Coding");

    expect(await read("Coding/Inbox.md").catch(() => null)).toBeNull();
    expect(String((await frontmatterOf("Core/Inbox.md")).id)).toMatch(ID);
  });

  test("Core is seeded with a Welcome note", async () => {
    await bootstrapVault(vault, "development");

    expect(await read("Core/Welcome.md")).toContain("# Welcome to Ascend");
  });

  test("a project index keeps its own keys and gains an id", async () => {
    await bootstrapVault(vault, "development");
    await createRealm(vault, "Coding");

    const project = await createProject(vault, "Coding", "Launch");
    const frontmatter = await frontmatterOf(project.index_path);

    expect(String(frontmatter.id)).toMatch(ID);
    expect(frontmatter.name).toBe("Launch");
    expect(frontmatter.status).toBe("active");
  });

  test("a task written into a file that does not exist creates it with an id", async () => {
    await bootstrapVault(vault, "development");

    await createTask(vault, "Core/new-list.md", "First task");

    expect(String((await frontmatterOf("Core/new-list.md")).id)).toMatch(ID);
    expect(await read("Core/new-list.md")).toContain("- [ ] First task ^");
  });
});

describe("ensureVaultIdentity", () => {
  test("adds an id without disturbing the rest of the note", async () => {
    await write("Coding/plan.md", "# Plan\n\nBody text.\n\n- [ ] A task ^aaa111\n");

    const changed = await ensureVaultIdentity(vault);

    expect(changed).toEqual(["Coding/plan.md"]);
    const contents = await read("Coding/plan.md");
    expect(String((await frontmatterOf("Coding/plan.md")).id)).toMatch(ID);
    expect(contents).toContain("# Plan");
    expect(contents).toContain("Body text.");
    expect(contents).toContain("- [ ] A task ^aaa111");
  });

  test("keeps existing frontmatter keys", async () => {
    await write("Coding/note.md", "---\nstatus: draft\ntags: [one, two]\n---\n\n# Note\n");

    await ensureVaultIdentity(vault);

    const frontmatter = await frontmatterOf("Coding/note.md");
    expect(String(frontmatter.id)).toMatch(ID);
    expect(frontmatter.status).toBe("draft");
    expect(frontmatter.tags).toEqual(["one", "two"]);
  });

  test("runs once: a second pass changes nothing and rewrites no file", async () => {
    await write("Coding/plan.md", "# Plan\n");
    await ensureVaultIdentity(vault);
    const afterFirst = await read("Coding/plan.md");

    expect(await ensureVaultIdentity(vault)).toEqual([]);
    expect(await read("Coding/plan.md")).toBe(afterFirst);
  });

  test("never touches a Daily Note", async () => {
    const daily = "# 2026-09-22\n\n## Plan\n\n## Notes\n";
    await write("Core/Daily/2026-09-22.md", daily);

    expect(await ensureVaultIdentity(vault)).toEqual([]);
    expect(await read("Core/Daily/2026-09-22.md")).toBe(daily);
  });

  test("never touches a dotfile note", async () => {
    const config = "---\nrealm: Coding\nkind: realm\n---\n\n# Coding\n";
    await write("Coding/.realm.md", config);

    expect(await ensureVaultIdentity(vault)).toEqual([]);
    expect(await read("Coding/.realm.md")).toBe(config);
  });
});
