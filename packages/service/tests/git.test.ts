import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isNotice, syncHaltedNotice } from "@ascend/shared";
import {
  createGitContext,
  detectGit,
  gitAutoPull,
  gitAutoSave,
  gitCommitAll,
  gitEnable,
  gitInit,
  gitResume,
  gitStatus,
  gitSync,
  parseStatus,
  setCommitFrequency,
  type GitContext,
} from "../src/git.js";
import { describeGitState } from "../src/operations.js";

// These tests drive real repositories in temp directories. ADR-0014's halt is
// only as good as git's own reporting of a conflict, so faking git's output
// would test the parser against what we think git says, not what it says.
// Real git is slow to spawn on Windows, so these get more than the default 5 s.
setDefaultTimeout(60_000);

let root: string;
let vault: string;
let database: Database;
let halts: Array<{ paths: string[]; message: string }>;

/** Runs git in a test repository, with an identity so commits work anywhere. */
function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return new TextDecoder().decode(proc.stdout).trim();
}

/** Makes `dir` a repository on `main` with a local identity. */
function initRepo(dir: string): void {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@localhost");
  git(dir, "config", "core.autocrlf", "false");
}

async function context(overrides: Partial<Parameters<typeof createGitContext>[2]> = {}): Promise<GitContext> {
  return createGitContext(vault, database, {
    hooksPath: path.join(root, "empty-hooks"),
    onHalted: (halt) => halts.push(halt),
    ...overrides,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-git-test-"));
  vault = path.join(root, "vault");
  await mkdir(vault, { recursive: true });
  database = new Database(":memory:");
  database.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  halts = [];
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

describe("parseStatus", () => {
  test("reads every unmerged XY code, untracked files and paths with spaces", () => {
    const entries = [
      "# branch.oid abc",
      "# branch.head main",
      "# branch.ab +2 -1",
      "1 .M N... 100644 100644 100644 aaa bbb notes/edited note.md",
      "2 R. N... 100644 100644 100644 aaa bbb R100 renamed.md",
      "was.md",
      "? new file.md",
      "! ignored.md",
      ...["DD", "AU", "UD", "UA", "DU", "AA", "UU"].map(
        (code) => `u ${code} N... 100644 100644 100644 100644 h1 h2 h3 ${code.toLowerCase()} conflict.md`,
      ),
    ];
    const parsed = parseStatus(entries.join("\0") + "\0");
    expect(parsed.branch).toBe("main");
    expect(parsed.ahead).toBe(2);
    expect(parsed.behind).toBe(1);
    expect(parsed.conflicted).toEqual([
      "dd conflict.md",
      "au conflict.md",
      "ud conflict.md",
      "ua conflict.md",
      "du conflict.md",
      "aa conflict.md",
      "uu conflict.md",
    ]);
    // Two tracked changes, one untracked file and seven unmerged paths; the
    // ignored file and the rename's original path are not counted.
    expect(parsed.dirty).toBe(10);
  });
});

describe("status in a real repository", () => {
  test("a vault that is no repository reports so", async () => {
    const status = await gitStatus(await context());
    expect(status.repo).toBe(false);
    expect(describeGitState(status)).toBe("unavailable");
  });

  // Each unmerged XY code is a different combination of index stages: 1 the
  // common base, 2 ours, 3 theirs. Writing the stages directly produces every
  // code in a real index, including DD and AU, which are awkward to reach
  // through a merge.
  const stagesFor: Record<string, number[]> = {
    DD: [1],
    AU: [2],
    UD: [1, 2],
    UA: [3],
    DU: [1, 3],
    AA: [2, 3],
    UU: [1, 2, 3],
  };
  for (const [code, stages] of Object.entries(stagesFor)) {
    test(`an unmerged ${code} path is conflicted, and commit refuses`, async () => {
      initRepo(vault);
      await writeFile(path.join(vault, "base.md"), "base\n");
      git(vault, "add", "-A");
      git(vault, "commit", "-m", "base");
      await writeFile(path.join(root, "blob.txt"), "conflicting\n");
      const blob = git(vault, "hash-object", "-w", path.join(root, "blob.txt"));
      const info = stages.map((stage) => `100644 ${blob} ${stage}\tclash.md`).join("\n") + "\n";
      Bun.spawnSync(["git", "update-index", "--index-info"], { cwd: vault, stdin: new TextEncoder().encode(info) });
      await writeFile(path.join(vault, "clash.md"), "<<<<<<< ours\n=======\n>>>>>>> theirs\n");

      const ctx = await context();
      expect((await gitEnable(ctx)).ok).toBe(true);
      const status = await gitStatus(ctx);
      expect(status.conflicted).toEqual(["clash.md"]);
      expect(describeGitState(status)).toBe("conflict");

      const result = await gitCommitAll(ctx, "ascend: save");
      expect(result.committed).toBe(false);
      expect(result.ok).toBe(false);
      expect(git(vault, "log", "--format=%s")).toBe("base");
    });
  }
});

describe("refusing while an operation is in progress", () => {
  async function conflictedRebase(): Promise<void> {
    initRepo(vault);
    await writeFile(path.join(vault, "note.md"), "base\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "base");
    git(vault, "checkout", "-b", "other");
    await writeFile(path.join(vault, "note.md"), "other\n");
    git(vault, "commit", "-am", "other");
    git(vault, "checkout", "main");
    await writeFile(path.join(vault, "note.md"), "main\n");
    git(vault, "commit", "-am", "main");
    git(vault, "rebase", "other");
  }

  test("a commit mid-rebase is refused and the status says rebase", async () => {
    await conflictedRebase();
    const ctx = await context();
    await gitEnable(ctx);
    const status = await gitStatus(ctx);
    expect(status.operation).toBe("rebase");
    expect(describeGitState(status)).toBe("conflict");

    const head = git(vault, "rev-parse", "HEAD");
    const result = await gitCommitAll(ctx, "ascend: save");
    expect(result).toMatchObject({ ok: false, committed: false });
    expect(result.message).toContain("rebase");
    expect(git(vault, "rev-parse", "HEAD")).toBe(head);
    // The markers stay in the working tree, unstaged: nothing was added.
    expect(await readFile(path.join(vault, "note.md"), "utf8")).toContain("<<<<<<<");
  });

  test("a commit mid-rebase is refused even once the conflict is staged", async () => {
    await conflictedRebase();
    await writeFile(path.join(vault, "note.md"), "resolved\n");
    git(vault, "add", "note.md");
    const ctx = await context();
    await gitEnable(ctx);
    const head = git(vault, "rev-parse", "HEAD");
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(false);
    expect((await gitSync(ctx)).ok).toBe(false);
    expect(git(vault, "rev-parse", "HEAD")).toBe(head);
  });

  test("a commit during a merge is refused", async () => {
    initRepo(vault);
    await writeFile(path.join(vault, "note.md"), "base\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "base");
    git(vault, "checkout", "-b", "other");
    await writeFile(path.join(vault, "other.md"), "other\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "other");
    git(vault, "checkout", "main");
    git(vault, "merge", "--no-ff", "--no-commit", "other");

    const ctx = await context();
    await gitEnable(ctx);
    expect((await gitStatus(ctx)).operation).toBe("merge");
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(false);
  });
});

describe("sync against a remote", () => {
  let remote: string;
  let other: string;

  beforeEach(async () => {
    remote = path.join(root, "remote.git");
    other = path.join(root, "other");
    git(root, "init", "--bare", "-b", "main", remote);
    git(root, "clone", remote, vault);
    initRepo(vault);
    await writeFile(path.join(vault, "Daily.md"), "base\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "base");
    git(vault, "push", "-u", "origin", "main");
    git(root, "clone", remote, other);
    initRepo(other);
  });

  async function pushFromOther(change: (dir: string) => Promise<void>): Promise<void> {
    await change(other);
    git(other, "add", "-A");
    git(other, "commit", "-m", "from the other machine");
    git(other, "push", "origin", "main");
  }

  test("a clean pull-rebase pushes", async () => {
    await pushFromOther((dir) => writeFile(path.join(dir, "Other.md"), "other\n"));
    await writeFile(path.join(vault, "Mine.md"), "mine\n");
    const ctx = await context();
    await gitEnable(ctx);
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(true);
    expect(await gitSync(ctx)).toMatchObject({ ok: true });
    expect(ctx.phase).toBe("idle");
    expect(git(remote, "log", "--format=%s", "-1", "main")).toBe("ascend: save");
  });

  const conflicts: Record<string, { theirs: (dir: string) => Promise<void>; ours: () => Promise<void> }> = {
    "both modified": {
      theirs: (dir) => writeFile(path.join(dir, "Daily.md"), "theirs\n"),
      ours: () => writeFile(path.join(vault, "Daily.md"), "ours\n"),
    },
    "they deleted, we modified": {
      theirs: (dir) => rm(path.join(dir, "Daily.md")),
      ours: () => writeFile(path.join(vault, "Daily.md"), "ours\n"),
    },
    "they modified, we deleted": {
      theirs: (dir) => writeFile(path.join(dir, "Daily.md"), "theirs\n"),
      ours: () => rm(path.join(vault, "Daily.md")),
    },
    "both added": {
      theirs: (dir) => writeFile(path.join(dir, "New.md"), "theirs\n"),
      ours: () => writeFile(path.join(vault, "New.md"), "ours\n"),
    },
  };
  for (const [name, { theirs, ours }] of Object.entries(conflicts)) {
    test(`a conflicting pull-rebase (${name}) aborts, halts and notifies`, async () => {
      await pushFromOther(theirs);
      await ours();
      const ctx = await context();
      await gitEnable(ctx);
      expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(true);
      const ourHead = git(vault, "rev-parse", "HEAD");

      const result = await gitSync(ctx);
      expect(result.ok).toBe(false);
      expect(ctx.phase).toBe("halted");
      // Aborted: not left mid-rebase, our commit is back where it was, and
      // their commit is still on the remote. Both versions are kept.
      expect(existsSync(path.join(vault, ".git", "rebase-merge"))).toBe(false);
      expect(existsSync(path.join(vault, ".git", "rebase-apply"))).toBe(false);
      expect(git(vault, "rev-parse", "HEAD")).toBe(ourHead);
      expect(git(remote, "log", "--format=%s", "-1", "main")).toBe("from the other machine");
      expect(halts).toHaveLength(1);
      expect(halts[0]?.paths.length).toBeGreaterThan(0);

      const status = await gitStatus(ctx);
      expect(status.halted).toBe(true);
      expect(status.phase).toBe("halted");
      expect(status.haltedPaths).toEqual(halts[0]?.paths ?? []);
      expect(describeGitState(status)).toBe("conflict");
    });
  }

  test("auto-commit does nothing while halted, and resume lifts the halt", async () => {
    await pushFromOther((dir) => writeFile(path.join(dir, "Daily.md"), "theirs\n"));
    await writeFile(path.join(vault, "Daily.md"), "ours\n");
    const ctx = await context();
    await gitEnable(ctx);
    await gitAutoSave(ctx);
    expect(ctx.phase).toBe("halted");
    const head = git(vault, "rev-parse", "HEAD");

    await writeFile(path.join(vault, "Later.md"), "edited after the halt\n");
    await gitAutoSave(ctx);
    expect(git(vault, "rev-parse", "HEAD")).toBe(head);
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(false);
    expect((await gitSync(ctx)).ok).toBe(false);

    // The halt survives a restart: it is in the database, not only in memory.
    expect((await context()).phase).toBe("halted");

    gitResume(ctx);
    expect(ctx.phase).toBe("idle");
    expect((await gitStatus(ctx)).haltedPaths).toEqual([]);
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(true);
  });

  describe("pulling when nothing local changed (#194)", () => {
    test("a clean, idle vault gets the other machine's commit with no local edit", async () => {
      await pushFromOther((dir) => writeFile(path.join(dir, "Other.md"), "other\n"));
      const ctx = await context();
      await gitEnable(ctx);
      expect(existsSync(path.join(vault, "Other.md"))).toBe(false);

      await gitAutoPull(ctx);

      expect(await readFile(path.join(vault, "Other.md"), "utf8")).toBe("other\n");
      expect(ctx.phase).toBe("idle");
    });

    test("does nothing without consent", async () => {
      await pushFromOther((dir) => writeFile(path.join(dir, "Other.md"), "other\n"));
      const ctx = await context();

      await gitAutoPull(ctx);

      expect(existsSync(path.join(vault, "Other.md"))).toBe(false);
    });

    test("leaves an uncommitted edit to the next save, which commits before it pulls", async () => {
      await pushFromOther((dir) => writeFile(path.join(dir, "Other.md"), "other\n"));
      await writeFile(path.join(vault, "Mine.md"), "mine\n");
      const ctx = await context();
      await gitEnable(ctx);

      await gitAutoPull(ctx);

      expect(existsSync(path.join(vault, "Other.md"))).toBe(false);
      expect(await readFile(path.join(vault, "Mine.md"), "utf8")).toBe("mine\n");
    });

    test("does nothing when the user commits by hand", async () => {
      await pushFromOther((dir) => writeFile(path.join(dir, "Other.md"), "other\n"));
      const ctx = await context();
      await gitEnable(ctx);
      setCommitFrequency(database, "manual");

      await gitAutoPull(ctx);

      expect(existsSync(path.join(vault, "Other.md"))).toBe(false);
    });

    test("does nothing without a remote", async () => {
      git(vault, "remote", "remove", "origin");
      const ctx = await context();
      await gitEnable(ctx);

      await gitAutoPull(ctx);

      expect(ctx.phase).toBe("idle");
    });

    test("a pull that conflicts with a local commit halts and resolves nothing", async () => {
      await pushFromOther((dir) => writeFile(path.join(dir, "Daily.md"), "theirs\n"));
      await writeFile(path.join(vault, "Daily.md"), "ours\n");
      const ctx = await context();
      await gitEnable(ctx);
      await gitCommitAll(ctx, "ascend: save");
      const ourHead = git(vault, "rev-parse", "HEAD");

      await gitAutoPull(ctx);

      expect(ctx.phase).toBe("halted");
      expect(git(vault, "rev-parse", "HEAD")).toBe(ourHead);
      expect(halts).toHaveLength(1);
    });

    test("does nothing while halted", async () => {
      await pushFromOther((dir) => writeFile(path.join(dir, "Other.md"), "other\n"));
      const ctx = await context();
      await gitEnable(ctx);
      ctx.phase = "halted";

      await gitAutoPull(ctx);

      expect(existsSync(path.join(vault, "Other.md"))).toBe(false);
    });
  });

  test("a pull that times out reports failure and leaves the layer idle", async () => {
    await writeFile(path.join(vault, "Mine.md"), "mine\n");
    const ctx = await context({ networkTimeoutMs: 1 });
    await gitEnable(ctx);
    await gitCommitAll(ctx, "ascend: save");
    const result = await gitSync(ctx);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("timed out");
    expect(ctx.phase).toBe("idle");
  });
});

describe("unattended safety", () => {
  test("the vault's own hooks never run", async () => {
    initRepo(vault);
    await writeFile(path.join(vault, "note.md"), "base\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "base");
    const marker = path.join(root, "hook-ran").replace(/\\/g, "/");
    const hook = path.join(vault, ".git", "hooks", "pre-commit");
    await writeFile(hook, `#!/bin/sh\necho ran > "${marker}"\nexit 1\n`, { mode: 0o755 });

    await writeFile(path.join(vault, "note.md"), "edited\n");
    const ctx = await context();
    await gitEnable(ctx);
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("commit needs consent", async () => {
    initRepo(vault);
    await writeFile(path.join(vault, "note.md"), "base\n");
    const ctx = await context();
    expect((await gitCommitAll(ctx, "ascend: save")).committed).toBe(false);
  });
});

describe("gitInit", () => {
  test("appends to an existing .gitignore instead of overwriting it", async () => {
    await writeFile(path.join(vault, ".gitignore"), "node_modules/\n*.log");
    await writeFile(path.join(vault, "note.md"), "hello\n");
    const ctx = await context();
    expect((await gitInit(ctx)).ok).toBe(true);
    const ignore = await readFile(path.join(vault, ".gitignore"), "utf8");
    expect(ignore).toBe("node_modules/\n*.log\n.ascend/\n.ascend-dev/\n");
    expect(git(vault, "log", "--format=%s")).toBe("ascend: initial vault snapshot");
  });

  test("leaves a .gitignore alone that already ignores the cache", async () => {
    await writeFile(path.join(vault, ".gitignore"), ".ascend/\n.ascend-dev/\nprivate/\n");
    const ctx = await context();
    expect((await gitInit(ctx)).ok).toBe(true);
    expect(await readFile(path.join(vault, ".gitignore"), "utf8")).toBe(".ascend/\n.ascend-dev/\nprivate/\n");
  });

  test("writes a new .gitignore when there is none", async () => {
    await writeFile(path.join(vault, "note.md"), "hello\n");
    const ctx = await context();
    expect((await gitInit(ctx)).ok).toBe(true);
    expect(await readFile(path.join(vault, ".gitignore"), "utf8")).toBe(".ascend/\n.ascend-dev/\n");
  });
});

describe("git is not installed", () => {
  /** A context whose probe points at a program name that does not exist. */
  async function missing(): Promise<GitContext> {
    return createGitContext(vault, database, {
      hooksPath: path.join(root, "hooks"),
      gitBinary: "ascend-no-such-git-program",
    });
  }

  test("reports available: false and never throws out of a route function", async () => {
    const ctx = await missing();
    expect(ctx.available).toBe(false);
    const status = await gitStatus(ctx);
    expect(status.available).toBe(false);
    expect(status.repo).toBe(false);
    expect(describeGitState(status)).toBe("missing");
    expect((await gitInit(ctx)).ok).toBe(false);
    expect((await gitEnable(ctx)).ok).toBe(false);
    expect((await gitCommitAll(ctx, "x")).committed).toBe(false);
    expect((await gitSync(ctx)).ok).toBe(false);
    expect(existsSync(path.join(vault, ".git"))).toBe(false);
  });

  test("a later probe notices git, and a recorded decline survives", async () => {
    database.run("INSERT INTO meta (key, value) VALUES ('git_consent', 'declined')");
    const ctx = await missing();
    expect((await gitStatus(ctx)).consent).toBe("declined");
    ctx.gitBinary = "git";
    expect(await detectGit(ctx)).toBe(true);
    const status = await gitStatus(ctx);
    expect(status.available).toBe(true);
    expect(status.consent).toBe("declined");
  });

  test("an installed git reports available: true at start", async () => {
    const ctx = await context();
    expect(ctx.available).toBe(true);
    expect((await gitStatus(ctx)).available).toBe(true);
  });
});

test("the sync-halted notice is a valid notice", () => {
  const notice = syncHaltedNotice(["Daily.md"], 1000);
  expect(isNotice(notice)).toBe(true);
  expect(notice.body).toContain("Daily.md");
});
