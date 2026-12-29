import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "bun:test";
import { createGitContext, gitAutoSave, gitEnable, type GitContext } from "../src/git.js";

// Two machines sharing one bare remote, for the tests of a halted sync. Real
// git throughout, for the reason given in git-two-machines.test.ts.

export interface Machine {
  vault: string;
  database: Database;
  ctx: GitContext;
}

export interface World {
  root: string;
  remote: string;
  a: Machine;
  b: Machine;
  /** Both machines edit the notes, A syncs first, and B halts on them. A `null` deletes the note. */
  halted: (files: Record<string, { a?: string | null; b?: string | null }>) => Promise<void>;
  dispose: () => Promise<void>;
}

/** Runs git with an identity, so commits work on a machine with no git config. */
export function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return new TextDecoder().decode(proc.stdout).trim();
}

/** Seeds a remote with `Daily.md` and `Other.md`, then clones it twice. */
export async function makeWorld(): Promise<World> {
  const root = await mkdtemp(path.join(tmpdir(), "ascend-conflicts-"));
  const remote = path.join(root, "remote.git");
  const machines: Machine[] = [];
  git(root, "init", "--bare", "-b", "main", remote);
  const seed = path.join(root, "seed");
  await mkdir(seed);
  git(seed, "init", "-b", "main");
  await writeFile(path.join(seed, "Daily.md"), "base\n");
  await writeFile(path.join(seed, "Other.md"), "other base\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "base");
  git(seed, "push", remote, "main");

  const addMachine = async (name: string): Promise<Machine> => {
    const vault = path.join(root, name);
    // The Service runs git with autocrlf off; a Windows global setting must not
    // make the fresh clone look modified.
    git(root, "-c", "core.autocrlf=false", "clone", remote, vault);
    git(vault, "config", "user.name", name);
    git(vault, "config", "user.email", `${name}@localhost`);
    git(vault, "config", "core.autocrlf", "false");
    const database = new Database(":memory:");
    database.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const ctx = await createGitContext(vault, database, { hooksPath: path.join(root, `${name}-hooks`) });
    await gitEnable(ctx);
    const machine = { vault, database, ctx };
    machines.push(machine);
    return machine;
  };
  const a = await addMachine("A");
  const b = await addMachine("B");

  return {
    root,
    remote,
    a,
    b,
    halted: async (files) => {
      for (const [file, edit] of Object.entries(files)) {
        for (const [machine, value] of [[a, edit.a], [b, edit.b]] as const) {
          if (value === undefined) continue;
          const target = path.join(machine.vault, file);
          if (value === null) await rm(target, { force: true });
          else {
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, value);
          }
        }
      }
      await gitAutoSave(a.ctx);
      await gitAutoSave(b.ctx);
      expect(b.ctx.phase).toBe("halted");
    },
    dispose: async () => {
      for (const machine of machines) machine.database.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
