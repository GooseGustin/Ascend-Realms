import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { replaceFrontmatterEntry } from "../src/frontmatter.js";
import { createGitContext, type GitContext } from "../src/git.js";
import { addPrivate, isPrivate, listPrivate, removePrivate } from "../src/private-notes.js";
import { moveEntry, renameEntry } from "../src/relocate.js";

setDefaultTimeout(60_000);

let root: string;
let vault: string;
let database: Database;

const ignorePath = () => path.join(vault, ".gitignore");
const readIgnore = () => readFile(ignorePath(), "utf8");

async function write(relative: string, contents = "# note\n"): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

function git(...args: string[]): string {
  const proc = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@localhost", ...args], { cwd: vault });
  return new TextDecoder().decode(proc.stdout).trim();
}

async function gitContext(binary?: string): Promise<GitContext> {
  return createGitContext(vault, database, {
    hooksPath: path.join(root, "hooks"),
    ...(binary ? { gitBinary: binary } : {}),
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-private-"));
  vault = path.join(root, "vault");
  await mkdir(vault, { recursive: true });
  database = new Database(":memory:");
  database.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

describe(".gitignore edits", () => {
  test("add, list and remove keep the user's own lines byte for byte", async () => {
    const mine = "# mine\r\n*.log\r\n/build\r\n";
    await writeFile(ignorePath(), mine, "utf8");
    await write("Coding/secret.md");
    await write("Coding/other.md");

    expect((await addPrivate(vault, "Coding/secret.md")).added).toBe(true);
    await addPrivate(vault, "Coding/other.md");
    expect(await listPrivate(vault)).toEqual(["Coding/secret.md", "Coding/other.md"]);
    const text = await readIgnore();
    expect(text.startsWith(mine)).toBe(true);
    expect(text).toContain("/Coding/secret.md\r\n");

    expect(await removePrivate(vault, "Coding/secret.md")).toBe(true);
    expect(await listPrivate(vault)).toEqual(["Coding/other.md"]);
    expect(await removePrivate(vault, "Coding/other.md")).toBe(true);
    // The block goes with its last entry and the file is the user's again.
    expect(await readIgnore()).toBe(mine);
  });

  test("a user line that looks like an entry, outside the block, is never listed or removed", async () => {
    await writeFile(ignorePath(), "/Coding/secret.md\n", "utf8");
    await write("Coding/secret.md");
    expect(await listPrivate(vault)).toEqual([]);
    await addPrivate(vault, "Coding/secret.md");
    expect(await removePrivate(vault, "Coding/secret.md")).toBe(true);
    expect(await readIgnore()).toBe("/Coding/secret.md\n");
  });

  test("adding twice writes one line and says it was already there", async () => {
    await addPrivate(vault, "Coding/a.md");
    const again = await addPrivate(vault, "Coding/a.md");
    expect(again.added).toBe(false);
    expect((await readIgnore()).match(/\/Coding\/a\.md/g)).toHaveLength(1);
  });

  test("the line is written without git installed", async () => {
    const result = await addPrivate(vault, "Coding/a.md", await gitContext("ascend-no-such-git"));
    expect(result).toMatchObject({ added: true, tracked: false, untracked: false });
    expect(await listPrivate(vault)).toEqual(["Coding/a.md"]);
  });

  test("a path outside the vault is refused", async () => {
    await expect(addPrivate(vault, "../x.md")).rejects.toThrow();
    await expect(addPrivate(vault, ".git/config")).rejects.toThrow();
  });

  test("glob characters in a name are escaped and read back", async () => {
    await addPrivate(vault, "Coding/a[1]x.md");
    expect(await readIgnore()).toContain("/Coding/a\\[1\\]x.md");
    expect(await listPrivate(vault)).toEqual(["Coding/a[1]x.md"]);
  });

  test("isPrivate covers exact paths and anything beneath a listed folder or Realm", () => {
    expect(isPrivate(["Coding/a.md", "Journal"], "Coding/a.md")).toBe(true);
    expect(isPrivate(["Journal"], "Journal/2026/x.md")).toBe(true);
    expect(isPrivate(["Journal"], "Journal2/x.md")).toBe(false);
  });
});

describe("git rm --cached", () => {
  test("a tracked path is untracked and reported, and stays on disk", async () => {
    git("init", "-b", "main");
    await write("Coding/secret.md", "hush\n");
    await write("Coding/open.md");
    git("add", "-A");
    git("commit", "-m", "first");
    database.run("INSERT INTO meta VALUES ('git_consent','granted')");
    const context = await gitContext();

    const result = await addPrivate(vault, "Coding/secret.md", context);
    expect(result).toMatchObject({ tracked: true, untracked: true });
    expect(git("ls-files")).not.toContain("secret.md");
    expect(git("ls-files")).toContain("open.md");
    expect(await readFile(path.join(vault, "Coding/secret.md"), "utf8")).toBe("hush\n");
    // Earlier commits keep it: that is what the app warns about.
    expect(git("log", "--oneline", "--", "Coding/secret.md")).not.toBe("");
  });

  test("a tracked folder is untracked whole", async () => {
    git("init", "-b", "main");
    await write("Coding/dir/a.md");
    await write("Coding/dir/b.md");
    git("add", "-A");
    git("commit", "-m", "first");
    database.run("INSERT INTO meta VALUES ('git_consent','granted')");
    const result = await addPrivate(vault, "Coding/dir", await gitContext());
    expect(result.untracked).toBe(true);
    expect(git("ls-files")).toBe("");
  });

  test("without consent the path stays tracked and the result says why", async () => {
    git("init", "-b", "main");
    await write("Coding/secret.md");
    git("add", "-A");
    git("commit", "-m", "first");
    const result = await addPrivate(vault, "Coding/secret.md", await gitContext());
    expect(result).toMatchObject({ tracked: true, untracked: false });
    expect(result.message).toContain("consent");
    expect(await listPrivate(vault)).toEqual(["Coding/secret.md"]);
  });
});

describe("steward: never", () => {
  test("the frontmatter entry is added to a new note, with or without a block", () => {
    expect(replaceFrontmatterEntry("", "steward", "never")).toBe("---\nsteward: never\n---\n");
    expect(replaceFrontmatterEntry("---\ntags: [a]\n---\n\n# Hi\n", "steward", "never")).toBe(
      "---\ntags: [a]\nsteward: never\n---\n\n# Hi\n",
    );
  });
});

describe("rename and move", () => {
  test("renaming a private note moves its line, and a folder's entry covers its contents", async () => {
    await write("Coding/secret.md");
    await write("Coding/dir/a.md");
    await addPrivate(vault, "Coding/secret.md");
    await addPrivate(vault, "Coding/dir");

    await renameEntry(vault, "Coding/secret.md", "hidden.md");
    await renameEntry(vault, "Coding/dir", "vault2");
    expect(await listPrivate(vault)).toEqual(["Coding/hidden.md", "Coding/vault2"]);

    await mkdir(path.join(vault, "Coding/sub"), { recursive: true });
    await moveEntry(vault, "Coding/vault2", "Coding/sub");
    await moveEntry(vault, "Coding/hidden.md", "Coding/sub");
    expect(await listPrivate(vault)).toEqual(["Coding/sub/hidden.md", "Coding/sub/vault2"]);
  });

  test("a note that is not private leaves the file alone", async () => {
    await write("Coding/a.md");
    await renameEntry(vault, "Coding/a.md", "b.md");
    expect(await Bun.file(ignorePath()).exists()).toBe(false);
  });
});
