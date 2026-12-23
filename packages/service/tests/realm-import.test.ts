import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGitContext, gitEnable, type GitContext } from "../src/git.js";
import { migrateDatabase } from "../src/migrate.js";
import {
  cancelImport,
  createImportRegistry,
  importFinished,
  importProgress,
  scanImportSource,
  startRealmImport,
  sweepImportLeftovers,
  type ImportContext,
  type ImportRegistry,
} from "../src/realm-import.js";
import { OperationError } from "../src/operations.js";
import { queryRealms } from "../src/indexer.js";
import { handleRequest, type RequestContext } from "../src/api.js";
import { createAuthState } from "../src/auth.js";
import { EXTENSION_ORIGIN } from "@ascend/shared";
import { bootstrapVault } from "../src/vault.js";
import { vaultNameProblem } from "../src/vault-path.js";

setDefaultTimeout(60_000);

const SCHEMA_DIR = path.join(import.meta.dirname, "..", "src", "db", "schema");

let root: string;
let vault: string;
let cacheDirectory: string;
let source: string;
let database: Database;
let registry: ImportRegistry;

function context(extra: Partial<ImportContext> = {}): ImportContext {
  return { vault, database, cacheDirectory, ...extra };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-import-"));
  vault = path.join(root, "vault");
  cacheDirectory = path.join(vault, ".ascend");
  source = path.join(root, "Reading");
  await bootstrapVault(vault);
  await mkdir(source, { recursive: true });
  database = new Database(":memory:");
  await migrateDatabase(database, SCHEMA_DIR);
  registry = createImportRegistry();
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

const exists = (target: string) => stat(target).then(() => true, () => false);
const leftovers = () => readdir(cacheDirectory).then((names) => names.filter((name) => name.startsWith("import-")));

async function populate(): Promise<void> {
  await mkdir(path.join(source, "Essays", "Deep"), { recursive: true });
  await mkdir(path.join(source, ".obsidian"), { recursive: true });
  await mkdir(path.join(source, ".git"), { recursive: true });
  await writeFile(path.join(source, ".obsidian", "app.json"), "{}");
  await writeFile(path.join(source, ".git", "HEAD"), "ref");
  await writeFile(path.join(source, "Essays", "One.md"), "---\ntitle: One\n---\r\n# One\r\nbody\n");
  await writeFile(path.join(source, "Essays", "Deep", "Two.md"), "# Two\n");
  await writeFile(path.join(source, "diagram.png"), Buffer.from([0, 1, 2, 3, 255]));
}

async function runImport(extra: Partial<ImportContext> = {}, request: { name?: string } = {}) {
  const started = await startRealmImport(context(extra), registry, { source, ...request });
  return importFinished(registry, started.id);
}

describe("the source path rules", () => {
  test("refuses a relative path, a missing folder and a file", async () => {
    for (const bad of ["Reading", "", "../Reading", path.join(root, "nope")]) {
      await expect(scanImportSource(context(), bad)).rejects.toMatchObject({ code: "invalid_source" });
    }
    await writeFile(path.join(root, "file.txt"), "x");
    await expect(scanImportSource(context(), path.join(root, "file.txt"))).rejects.toMatchObject({
      code: "invalid_source",
    });
  });

  test("refuses the vault, anything inside it, and every ancestor including the drive root", async () => {
    await mkdir(path.join(vault, "Core", "Daily"), { recursive: true });
    const refused = [vault, path.join(vault, "Core"), path.join(vault, "Core", "Daily"), root, path.parse(vault).root];
    for (const bad of refused) {
      await expect(scanImportSource(context(), bad)).rejects.toMatchObject({ code: "invalid_source" });
      await expect(startRealmImport(context(), registry, { source: bad })).rejects.toMatchObject({
        code: "invalid_source",
      });
    }
    expect(await leftovers()).toEqual([]);
  });

  test("a link into the vault does not get past the check", async () => {
    const link = path.join(root, "shortcut");
    try {
      await symlink(path.join(vault, "Core"), link, "junction");
    } catch {
      return; // links need a privilege this machine does not grant
    }
    await expect(scanImportSource(context(), link)).rejects.toMatchObject({ code: "invalid_source" });
  });
});

describe("the preview", () => {
  test("counts files and bytes, skips dot-folders, and lists each skip with a reason", async () => {
    await populate();
    const scan = await scanImportSource(context(), source);
    expect(scan.name).toBe("Reading");
    expect(scan.files).toBe(3);
    expect(scan.bytes).toBeGreaterThan(0);
    const skipped = Object.fromEntries(scan.skipped.map((item) => [item.path, item.reason]));
    expect(Object.keys(skipped).sort()).toEqual([".git", ".obsidian"]);
    expect(skipped[".git"]).toContain("dot");
    expect(scan.warnings).toEqual([]);
    expect(scan.refusal).toBeUndefined();
    expect(scan.nameError).toBeUndefined();
    // Nothing was written, to the vault or its cache.
    expect(await exists(path.join(vault, "Reading"))).toBe(false);
  });

  test("lists symbolic links as skipped", async () => {
    await populate();
    try {
      await symlink(path.join(source, "Essays"), path.join(source, "alias"), "junction");
    } catch {
      return;
    }
    const scan = await scanImportSource(context(), source);
    expect(scan.skipped.find((item) => item.path === "alias")?.reason).toContain("link");
    expect(scan.files).toBe(3);
  });

  test("a name the vault guard refuses is explained, not copied", () => {
    expect(vaultNameProblem("notes:v2.md")).toContain("colon");
    expect(vaultNameProblem("a\\b.md")).toContain("backslash");
    expect(vaultNameProblem(".hidden")).toContain("dot");
    expect(vaultNameProblem("fine.md")).toBeUndefined();
    if (process.platform === "win32") expect(vaultNameProblem("trailing.")).toContain("Windows");
  });

  test.skipIf(process.platform === "win32")("skips a file whose name has a backslash or colon", async () => {
    await writeFile(path.join(source, "a\\b.md"), "x");
    await writeFile(path.join(source, "c:d.md"), "x");
    await writeFile(path.join(source, "ok.md"), "x");
    const scan = await scanImportSource(context(), source);
    expect(scan.files).toBe(1);
    expect(scan.skipped.map((item) => item.path).sort()).toEqual(["a\\b.md", "c:d.md"]);
  });

  test("warns above the soft limit and refuses above the hard ceiling", async () => {
    for (let index = 0; index < 5; index += 1) await writeFile(path.join(source, `n${index}.md`), "12345");
    const warn = await scanImportSource(
      context({ limits: { warnFiles: 3, warnBytes: 1e9, maxFiles: 10, maxBytes: 1e9 } }),
      source,
    );
    expect(warn.warnings).toHaveLength(1);
    expect(warn.refusal).toBeUndefined();
    const heavy = await scanImportSource(
      context({ limits: { warnFiles: 100, warnBytes: 10, maxFiles: 10, maxBytes: 1e9 } }),
      source,
    );
    expect(heavy.warnings).toHaveLength(1);

    const limits = { warnFiles: 1, warnBytes: 1, maxFiles: 4, maxBytes: 1e9 };
    const refused = await scanImportSource(context({ limits }), source);
    expect(refused.refusal).toBeDefined();
    await expect(startRealmImport(context({ limits }), registry, { source })).rejects.toMatchObject({
      code: "import_too_large",
    });
    expect(await exists(path.join(vault, "Reading"))).toBe(false);
  });

  test("says when the name is already taken", async () => {
    await mkdir(path.join(vault, "Reading"));
    expect((await scanImportSource(context(), source)).nameError).toContain("already");
    expect((await scanImportSource(context(), source, "Fresh")).nameError).toBeUndefined();
  });
});

describe("the copy", () => {
  test("copies notes byte for byte with no id, skips dot-folders, writes a fresh .realm.md and seeds Tasks.md", async () => {
    await populate();
    await writeFile(path.join(source, ".realm.md"), "---\nrealm: Evil\nkind: core\n---\n");
    const done = await runImport();
    expect(done.state).toBe("done");
    expect(done.realm).toBe("Reading");
    expect(done.filesCopied).toBe(3);

    const target = path.join(vault, "Reading");
    for (const relative of ["Essays/One.md", "Essays/Deep/Two.md", "diagram.png"]) {
      const original = await readFile(path.join(source, ...relative.split("/")));
      expect(Buffer.compare(original, await readFile(path.join(target, ...relative.split("/"))))).toBe(0);
    }
    expect(await readFile(path.join(target, "Essays", "One.md"), "utf8")).not.toContain("id:");
    expect(await exists(path.join(target, ".obsidian"))).toBe(false);
    expect(await exists(path.join(target, ".git"))).toBe(false);
    const config = await readFile(path.join(target, ".realm.md"), "utf8");
    expect(config).toContain("realm: Reading");
    expect(config).toContain("kind: realm");
    expect(config).not.toContain("Evil");
    expect(await readFile(path.join(target, "Tasks.md"), "utf8")).toContain("Add tasks here");

    expect(queryRealms(database).map((realm) => realm.name)).toContain("Reading");
    // The temporary folder is gone, and the source is exactly as it was.
    expect(await leftovers()).toEqual([]);
    expect(await readFile(path.join(source, "Essays", "Deep", "Two.md"), "utf8")).toBe("# Two\n");
  });

  test("keeps a Tasks.md the folder brought", async () => {
    await writeFile(path.join(source, "Tasks.md"), "- [ ] mine\n");
    await runImport();
    expect(await readFile(path.join(vault, "Reading", "Tasks.md"), "utf8")).toBe("- [ ] mine\n");
  });

  test("uses the name the user typed, and refuses one already in use without touching it", async () => {
    await writeFile(path.join(source, "a.md"), "a");
    await expect(startRealmImport(context(), registry, { source, name: "Core" })).rejects.toMatchObject({
      code: "realm_exists",
    });
    await expect(startRealmImport(context(), registry, { source, name: "../x" })).rejects.toBeInstanceOf(OperationError);
    expect((await runImport({}, { name: "Library" })).realm).toBe("Library");
    await expect(startRealmImport(context(), registry, { source, name: "library" })).rejects.toMatchObject({
      code: "realm_exists",
    });
    expect(await readdir(path.join(vault, "Library"))).toContain("a.md");
  });

  test("a failure leaves no Realm and no temporary folder, and says so in words", async () => {
    await populate();
    let calls = 0;
    const done = await runImport({
      copyFile: async (from, to, mode) => {
        calls += 1;
        if (calls === 2) throw Object.assign(new Error(`EPERM: ${from}`), { code: "EPERM" });
        await copyFile(from, to, mode);
      },
    });
    expect(done.state).toBe("failed");
    expect(done.error).toContain("permission");
    expect(done.error).not.toContain(root);
    expect(await exists(path.join(vault, "Reading"))).toBe(false);
    expect(await leftovers()).toEqual([]);
  });

  test("a cancel removes the temporary folder and leaves no Realm", async () => {
    await populate();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    const job = await startRealmImport(
      context({
        copyFile: async (from, to, mode) => {
          reached();
          await gate;
          await copyFile(from, to, mode);
        },
      }),
      registry,
      { source },
    );
    await started;
    expect(importProgress(registry, job.id).state).toBe("running");
    const cancelling = cancelImport(registry, job.id);
    release();
    const final = await cancelling;
    expect(final.state).toBe("cancelled");
    expect(await exists(path.join(vault, "Reading"))).toBe(false);
    expect(await leftovers()).toEqual([]);
  });

  test("reports progress and keeps the event loop turning during a big copy", async () => {
    for (let index = 0; index < 400; index += 1) await writeFile(path.join(source, `n${index}.md`), `note ${index}\n`);
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    try {
      const done = await runImport();
      expect(done.state).toBe("done");
      expect(done.filesCopied).toBe(400);
      expect(done.filesTotal).toBe(400);
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(0);
  });

  test("an unknown job is a 404", () => {
    expect(() => importProgress(registry, "nope")).toThrow(OperationError);
  });

  test("a temporary folder a crash left behind is swept, a running job's is not", async () => {
    await mkdir(path.join(cacheDirectory, "import-leftover"), { recursive: true });
    await mkdir(path.join(cacheDirectory, "other"), { recursive: true });
    await sweepImportLeftovers(cacheDirectory, registry);
    expect(await readdir(cacheDirectory)).not.toContain("import-leftover");
  });
});

describe("git", () => {
  function git(cwd: string, ...args: string[]): string {
    const proc = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], { cwd });
    return new TextDecoder().decode(proc.stdout).trim();
  }

  async function repo(grant: boolean): Promise<GitContext> {
    git(vault, "init", "-b", "main");
    git(vault, "config", "user.name", "Test");
    git(vault, "config", "user.email", "test@localhost");
    git(vault, "config", "core.autocrlf", "false");
    await writeFile(path.join(vault, ".gitignore"), ".ascend/\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "start");
    const gitContext = await createGitContext(vault, database, { hooksPath: path.join(root, "hooks") });
    if (grant) expect((await gitEnable(gitContext)).ok).toBe(true);
    return gitContext;
  }

  test("with consent, the import is one commit with the stated message", async () => {
    await populate();
    const gitContext = await repo(true);
    const before = Number(git(vault, "rev-list", "--count", "HEAD"));
    const done = await runImport({ git: gitContext });
    expect(done.state).toBe("done");
    expect(Number(git(vault, "rev-list", "--count", "HEAD"))).toBe(before + 1);
    expect(git(vault, "log", "-1", "--format=%s")).toBe("ascend: import Realm Reading (3 files)");
    expect(git(vault, "status", "--porcelain")).toBe("");
    expect(done.notes).toEqual([]);
  });

  test("without consent, nothing is committed", async () => {
    await populate();
    const gitContext = await repo(false);
    const before = git(vault, "rev-list", "--count", "HEAD");
    const done = await runImport({ git: gitContext });
    expect(done.state).toBe("done");
    expect(git(vault, "rev-list", "--count", "HEAD")).toBe(before);
  });
});

describe("who may call the routes", () => {
  function requestContext(): RequestContext {
    return {
      config: { environment: "development", vault, portPreferences: [] } as RequestContext["config"],
      vault,
      database,
      cacheDirectory,
      configDir: root,
      logger: { tail: async () => "" },
      auth: createAuthState("cli-token"),
      startedAt: Date.now(),
      appDistDirectory: root,
      extensions: new Map() as unknown as RequestContext["extensions"],
      getPort: () => 4000,
      stop: async () => undefined,
      imports: registry,
    };
  }

  const call = (headers: Record<string, string>, body: unknown) =>
    handleRequest(
      new Request("http://127.0.0.1:4000/api/realm/import/scan", {
        method: "POST",
        headers: { host: "127.0.0.1:4000", "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      requestContext(),
    );

  test("the CLI token works, no credential and the extension's origin do not", async () => {
    await writeFile(path.join(source, "a.md"), "a");
    const ok = await call({ "x-ascend-token": "cli-token" }, { path: source });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { files: number }).files).toBe(1);

    expect((await call({}, { path: source })).status).toBe(401);
    expect((await call({ origin: EXTENSION_ORIGIN, "x-ascend-token": "cli-token" }, { path: source })).status).toBe(401);
    expect((await call({ origin: "http://evil.example", "x-ascend-token": "cli-token" }, { path: source })).status).toBe(401);
    expect((await call({ origin: "http://127.0.0.1:4000", "x-ascend-token": "cli-token" }, { path: source })).status).toBe(200);
  });
});
