/**
 * The one vault path guard. Every route that takes a path from a request goes
 * through it, so these cases are the contract: what it accepts, what it turns
 * into a canonical vault-relative path, and what it refuses.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { assertPlainName, resolveVaultNote, resolveVaultEntry } from "../src/vault-path.js";

let root: string;
let vault: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-vault-path-"));
  vault = path.join(root, "vault");
  outside = path.join(root, "outside");
  await mkdir(path.join(vault, "Core", "Daily"), { recursive: true });
  await mkdir(path.join(vault, ".git"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(vault, "Core", "Welcome.md"), "# Welcome\n", "utf8");
  await writeFile(path.join(vault, "Core", ".realm.md"), "---\nrealm: Core\n---\n", "utf8");
  await writeFile(path.join(vault, ".git", "config"), "[core]\n", "utf8");
  await writeFile(path.join(outside, "secret.md"), "secret\n", "utf8");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Links a folder inside the vault to one outside it. A junction needs no
 * privilege on Windows; elsewhere a directory symlink is ordinary. Returns
 * false when the OS refuses anyway, so the caller can skip.
 */
async function linkOutside(at: string): Promise<boolean> {
  try {
    await symlink(outside, at, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    return false;
  }
}

test("a note path inside the vault resolves to itself", async () => {
  const resolved = await resolveVaultNote(vault, "Core/Welcome.md");
  expect(resolved.relative).toBe("Core/Welcome.md");
  expect(resolved.absolute).toBe(path.join(vault, "Core", "Welcome.md"));
});

test("a note that does not exist yet, in folders that do not exist yet, resolves", async () => {
  const resolved = await resolveVaultNote(vault, "Writing/Drafts/new.md");
  expect(resolved.relative).toBe("Writing/Drafts/new.md");
});

test("a Realm's .realm.md is a note path, but no other dot name is", async () => {
  expect((await resolveVaultNote(vault, "Core/.realm.md")).relative).toBe("Core/.realm.md");
  await expect(resolveVaultNote(vault, "Core/.hidden.md")).rejects.toThrow();
});

const refused: Array<[string, string]> = [
  ["a parent step", "../outside/secret.md"],
  ["a parent step after a real folder", "Core/Daily/../../../outside/secret.md"],
  ["a parent step that stays inside", "Core/Daily/../Welcome.md"],
  ["a current-folder step", "Core/./Welcome.md"],
  ["a backslash separator", "..\\outside\\secret.md"],
  ["a backslash inside a name", "Core\\Welcome.md"],
  ["a drive letter", "C:/Windows/win.md"],
  ["a drive-relative path", "C:secret.md"],
  ["a leading slash", "/etc/passwd.md"],
  ["a UNC path", "//server/share/x.md"],
  ["the git folder", ".git/config"],
  ["the git folder in capitals", ".GIT/config"],
  ["the git folder in mixed case", ".Git/config"],
  ["the cache folder", ".ascend/notes.md"],
  ["the dev cache folder in capitals", ".ASCEND-DEV/notes.md"],
  ["the Obsidian folder", ".obsidian/workspace.md"],
  ["a nested dot-folder", "Core/.obsidian/x.md"],
  ["a file that is not Markdown", "Core/Welcome.txt"],
  ["no extension", "Core/Welcome"],
  ["an empty path", ""],
  ["a trailing separator", "Core/Welcome.md/"],
  ["an empty segment", "Core//Welcome.md"],
  ["a NUL byte", "Core/Wel\u0000come.md"],
  ["an alternate data stream", "Core/Welcome.md:hidden"],
  ...(process.platform === "win32"
    ? ([
        ["a trailing dot that Windows would strip", "Core./Welcome.md"],
        ["a trailing space that Windows would strip", "Core /Welcome.md"],
      ] as Array<[string, string]>)
    : []),
];

for (const [label, value] of refused) {
  test(`a note path with ${label} is refused`, async () => {
    await expect(resolveVaultNote(vault, value)).rejects.toThrow();
  });
}

test("a path that is not a string is refused", async () => {
  await expect(resolveVaultNote(vault, undefined)).rejects.toThrow();
  await expect(resolveVaultNote(vault, 42)).rejects.toThrow();
});

test("a folder path may name the vault root; a note path may not", async () => {
  expect((await resolveVaultEntry(vault, "", "folder")).relative).toBe("");
  await expect(resolveVaultEntry(vault, "", "entry")).rejects.toThrow();
});

test("an entry may be any non-dot path, Markdown or not", async () => {
  expect((await resolveVaultEntry(vault, "Core/Daily", "entry")).relative).toBe("Core/Daily");
  await expect(resolveVaultEntry(vault, "Core/.realm.md", "entry")).rejects.toThrow();
});

test("a folder linked to somewhere outside the vault is refused", async () => {
  if (!(await linkOutside(path.join(vault, "Core", "link")))) {
    console.warn("skipped: the OS refused to create a link");
    return;
  }
  await expect(resolveVaultNote(vault, "Core/link/secret.md")).rejects.toThrow();
  await expect(resolveVaultNote(vault, "Core/link/new.md")).rejects.toThrow();
  await expect(resolveVaultEntry(vault, "Core/link", "entry")).rejects.toThrow();
});

test("a file linked to somewhere outside the vault is refused", async () => {
  try {
    await symlink(path.join(outside, "secret.md"), path.join(vault, "Core", "linked.md"), "file");
  } catch {
    console.warn("skipped: the OS refused to create a file symlink without privileges");
    return;
  }
  await expect(resolveVaultNote(vault, "Core/linked.md")).rejects.toThrow();
});

test("a dangling link is refused rather than written through", async () => {
  try {
    await symlink(path.join(outside, "missing.md"), path.join(vault, "Core", "dangling.md"), "file");
  } catch {
    console.warn("skipped: the OS refused to create a file symlink without privileges");
    return;
  }
  await expect(resolveVaultNote(vault, "Core/dangling.md")).rejects.toThrow();
});

test("a link to a folder inside the vault is followed to its real place", async () => {
  try {
    await symlink(
      path.join(vault, "Core", "Daily"),
      path.join(vault, "Core", "Days"),
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch {
    console.warn("skipped: the OS refused to create a link");
    return;
  }
  const resolved = await resolveVaultNote(vault, "Core/Days/2026-01-01.md");
  expect(resolved.relative).toBe("Core/Daily/2026-01-01.md");
});

test("a link into the git folder is refused", async () => {
  try {
    await symlink(
      path.join(vault, ".git"),
      path.join(vault, "Core", "g"),
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch {
    console.warn("skipped: the OS refused to create a link");
    return;
  }
  await expect(resolveVaultEntry(vault, "Core/g/config", "entry")).rejects.toThrow();
});

test("on a case-insensitive filesystem the resolved path takes the real case", async () => {
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  const resolved = await resolveVaultNote(vault, "core/daily/2026-01-01.md");
  expect(resolved.relative).toBe("Core/Daily/2026-01-01.md");
});

test("a vault at a drive root is refused", async () => {
  await expect(resolveVaultNote(path.parse(vault).root, "x.md")).rejects.toThrow();
});

test("plain names refuse anything that walks or hides", () => {
  expect(assertPlainName("  Coding ", "Realm")).toBe("Coding");
  for (const bad of ["", " ", ".", "..", ".git", ".GIT", "a/b", "a\\b", "C:", "x.", "x\u0000"]) {
    expect(() => assertPlainName(bad, "Realm")).toThrow();
  }
});
