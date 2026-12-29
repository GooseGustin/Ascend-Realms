import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createGitContext,
  gitAutoPull,
  gitAutoSave,
  gitEnable,
  gitResume,
  gitStatus,
  gitSync,
  type GitContext,
} from "../src/git.js";

// One person, two machines, one remote (ADR-0014, #197). Each machine is a
// real clone with its own SQLite database and its own git layer, which is all
// the state a Service keeps about git. The remote is a real bare repository,
// so these tests prove that the two layers converge, or halt without losing
// anything, with git's own behaviour rather than a fake of it. They run the git
// layer directly: the HTTP server adds no sync logic of its own.
setDefaultTimeout(60_000);

interface Machine {
  name: string;
  vault: string;
  database: Database;
  ctx: GitContext;
  halts: Array<{ paths: string[]; message: string }>;
}

let root: string;
let remote: string;
let machines: Machine[];

/** Runs git with an identity, so commits work on a machine with no git config. */
function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return new TextDecoder().decode(proc.stdout).trim();
}

/** Clones the remote into a new machine and gives it a git layer that has consent. */
async function addMachine(name: string): Promise<Machine> {
  const vault = path.join(root, name);
  // A Windows machine's global `core.autocrlf=true` would rewrite the seeded
  // files to CRLF on checkout and leave every clone looking dirty before the
  // test touches anything; the Service itself runs git with it off.
  git(root, "-c", "core.autocrlf=false", "clone", remote, vault);
  git(vault, "config", "user.name", name);
  git(vault, "config", "user.email", `${name}@localhost`);
  git(vault, "config", "core.autocrlf", "false");
  const database = new Database(":memory:");
  database.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const halts: Machine["halts"] = [];
  const ctx = await createGitContext(vault, database, {
    hooksPath: path.join(root, `${name}-hooks`),
    onHalted: (halt) => halts.push(halt),
  });
  await gitEnable(ctx);
  const machine = { name, vault, database, ctx, halts };
  machines.push(machine);
  return machine;
}

/** Every file in a vault except git's own directory, as path to content. */
async function snapshot(vault: string, dir = vault): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(files, await snapshot(vault, full));
    else files[path.relative(vault, full).replace(/\\/g, "/")] = await readFile(full, "utf8");
  }
  return files;
}

let a: Machine;
let b: Machine;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-two-machines-"));
  remote = path.join(root, "remote.git");
  machines = [];
  git(root, "init", "--bare", "-b", "main", remote);
  // Seed the remote with a first commit, the way the first machine's push would.
  const seed = path.join(root, "seed");
  await mkdir(seed);
  git(seed, "init", "-b", "main");
  await writeFile(path.join(seed, "Daily.md"), "base\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "base");
  git(seed, "push", remote, "main");
  a = await addMachine("A");
  b = await addMachine("B");
});

afterEach(async () => {
  for (const machine of machines) machine.database.close();
  await rm(root, { recursive: true, force: true });
});

describe("two machines, one remote", () => {
  test("a change on A appears on B, which had nothing to save", async () => {
    await writeFile(path.join(a.vault, "FromA.md"), "from A\n");
    await gitAutoSave(a.ctx);

    await gitAutoPull(b.ctx);

    expect(await readFile(path.join(b.vault, "FromA.md"), "utf8")).toBe("from A\n");
    expect(b.ctx.phase).toBe("idle");
  });

  test("edits to different files converge, whichever machine syncs first", async () => {
    await writeFile(path.join(a.vault, "FromA.md"), "from A\n");
    await writeFile(path.join(b.vault, "FromB.md"), "from B\n");

    await gitAutoSave(a.ctx);
    await gitAutoSave(b.ctx);
    await gitAutoPull(a.ctx);

    const [onA, onB] = [await snapshot(a.vault), await snapshot(b.vault)];
    expect(onA).toEqual(onB);
    expect(onA["FromA.md"]).toBe("from A\n");
    expect(onA["FromB.md"]).toBe("from B\n");
    expect(a.ctx.phase).toBe("idle");
    expect(b.ctx.phase).toBe("idle");
    expect(git(a.vault, "rev-parse", "HEAD")).toBe(git(remote, "rev-parse", "main"));
  });

  test("the same Daily Note edited on both halts the second machine and loses nothing", async () => {
    await writeFile(path.join(a.vault, "Daily.md"), "from A\n");
    await writeFile(path.join(b.vault, "Daily.md"), "from B\n");

    await gitAutoSave(a.ctx);
    await gitAutoSave(b.ctx);

    expect(a.ctx.phase).toBe("idle");
    expect(b.ctx.phase).toBe("halted");
    expect(b.halts).toHaveLength(1);
    expect(b.halts[0]?.paths).toContain("Daily.md");
    // Both versions are kept: A's on the remote, B's in B's own commit and file.
    expect(git(remote, "show", "main:Daily.md")).toBe("from A");
    expect(await readFile(path.join(b.vault, "Daily.md"), "utf8")).toBe("from B\n");
    expect(git(b.vault, "show", "HEAD:Daily.md")).toBe("from B");
    // Nothing is left half-done and no conflict markers reached the note.
    const status = await gitStatus(b.ctx);
    expect(status.operation).toBeUndefined();
    expect(status.conflicted).toEqual([]);
    expect(await readFile(path.join(b.vault, "Daily.md"), "utf8")).not.toContain("<<<<<<<");
  });

  test("a halted machine stays put until it is resumed, then syncs once the user has merged", async () => {
    await writeFile(path.join(a.vault, "Daily.md"), "from A\n");
    await writeFile(path.join(b.vault, "Daily.md"), "from B\n");
    await gitAutoSave(a.ctx);
    await gitAutoSave(b.ctx);
    expect(b.ctx.phase).toBe("halted");

    // While halted, neither the timer's save nor the idle pull may touch anything.
    const head = git(b.vault, "rev-parse", "HEAD");
    await writeFile(path.join(b.vault, "Later.md"), "later\n");
    await gitAutoSave(b.ctx);
    await gitAutoPull(b.ctx);
    expect(git(b.vault, "rev-parse", "HEAD")).toBe(head);

    // The user merges by hand, the way ADR-0014 leaves it to them.
    git(b.vault, "add", "-A");
    git(b.vault, "commit", "-m", "user: keep the later file");
    git(b.vault, "fetch", "origin");
    git(b.vault, "-c", "core.editor=true", "rebase", "origin/main");
    await writeFile(path.join(b.vault, "Daily.md"), "from A\nfrom B\n");
    git(b.vault, "add", "-A");
    git(b.vault, "-c", "core.editor=true", "rebase", "--continue");

    gitResume(b.ctx);
    expect(b.ctx.phase).toBe("idle");
    expect((await gitSync(b.ctx)).ok).toBe(true);
    await gitAutoPull(a.ctx);

    expect(await snapshot(a.vault)).toEqual(await snapshot(b.vault));
    expect(await readFile(path.join(a.vault, "Daily.md"), "utf8")).toBe("from A\nfrom B\n");
  });

  test("a machine with no remote commits as before and never halts", async () => {
    git(a.vault, "remote", "remove", "origin");
    await writeFile(path.join(a.vault, "Local.md"), "local\n");

    await gitAutoSave(a.ctx);
    await gitAutoPull(a.ctx);

    expect(git(a.vault, "log", "--format=%s", "-1")).toMatch(/^ascend: save/);
    expect(a.ctx.phase).toBe("idle");
    expect(a.halts).toHaveLength(0);
  });
});
