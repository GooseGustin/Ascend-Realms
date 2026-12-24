import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGitContext } from "../src/git.js";
import {
  REPEAT_MIGRATION_COMMIT,
  commitRepeatMigration,
  convertRepeatLine,
  convertRepeatText,
  migrateRepeatRules,
} from "../src/migrate-repeat-rules.js";

setDefaultTimeout(60_000);

describe("convertRepeatLine", () => {
  test("#daily becomes @daily", () => {
    expect(convertRepeatLine("- [ ] Stretch #daily")).toBe("- [ ] Stretch @daily");
  });

  test("#weekly with days becomes weekday tokens", () => {
    expect(convertRepeatLine("- [ ] 09:30 Stand-up #weekly %%days:mon,wed%% %%carried:2%% ^t7f3a2")).toBe(
      "- [ ] 09:30 Stand-up @mon @wed %%carried:2%% ^t7f3a2",
    );
  });

  test("days come out Monday first whatever order they were written", () => {
    expect(convertRepeatLine("- [ ] Run #weekly %%days:fri,mon%%")).toBe("- [ ] Run @mon @fri");
  });

  test("#weekly with no marker means every day", () => {
    expect(convertRepeatLine("- [ ] Review #weekly")).toBe("- [ ] Review @daily");
    expect(convertRepeatLine("- [ ] Review #weekly %%days:%%")).toBe("- [ ] Review @daily");
  });

  test("done lines convert and keep their box and tail tokens", () => {
    expect(convertRepeatLine("  * [X] Water plants #daily ^abc123")).toBe("  * [X] Water plants @daily ^abc123");
  });

  test("an old tag in the middle moves to the end, spacing tidy", () => {
    expect(convertRepeatLine("- [ ] Read #daily before bed")).toBe("- [ ] Read before bed @daily");
  });

  test("prose and non-checklist lines are left alone", () => {
    for (const line of [
      "We used #daily and #weekly tags once.",
      "- A bullet about #daily",
      "- [>] Deferred #daily",
      "- [ ] Not a tag #dailyish",
    ]) {
      expect(convertRepeatLine(line)).toBe(line);
    }
  });

  test("is idempotent", () => {
    const once = convertRepeatLine("- [ ] A #weekly %%days:tue%% ^a1b2c3");
    expect(convertRepeatLine(once)).toBe(once);
  });
});

describe("convertRepeatText", () => {
  test("keeps CRLF endings and leaves fenced code alone", () => {
    const input = "# Notes\r\n- [ ] A #daily\r\n```\r\n- [ ] B #daily\r\n```\r\n- [ ] C #daily";
    expect(convertRepeatText(input)).toBe(
      "# Notes\r\n- [ ] A @daily\r\n```\r\n- [ ] B #daily\r\n```\r\n- [ ] C @daily",
    );
  });
});

let root: string;
let vault: string;
let database: Database;

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], { cwd });
  return new TextDecoder().decode(proc.stdout).trim();
}

async function put(relative: string, content: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

const read = (relative: string) => readFile(path.join(vault, relative), "utf8");

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-repeat-migration-"));
  vault = path.join(root, "vault");
  await mkdir(vault, { recursive: true });
  database = new Database(":memory:");
  database.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

describe("migrateRepeatRules", () => {
  test("converts Daily Notes, Realm notes, Core and Private notes; skips hidden folders", async () => {
    await put("Daily Notes/2026-01-05.md", "- [ ] Stretch #daily ^d1a2b3\n");
    await put("Coding/Tasks.md", "- [ ] Stand-up #weekly %%days:mon,wed%%\n- [x] Floss #weekly\n");
    await put("Core/Habits.md", "- [ ] Water #daily\r\n- [ ] Walk #daily\r\n");
    await put("Coding/Secret.md", "---\nprivate: true\n---\n- [ ] Diary #daily\n");
    await put("Coding/Prose.md", "We stopped using #daily.\n");
    await put(".ascend/cache.md", "- [ ] Hidden #daily\n");

    const changed = await migrateRepeatRules(vault, database);

    expect(changed.sort()).toEqual([
      "Coding/Secret.md",
      "Coding/Tasks.md",
      "Core/Habits.md",
      "Daily Notes/2026-01-05.md",
    ]);
    expect(await read("Daily Notes/2026-01-05.md")).toBe("- [ ] Stretch @daily ^d1a2b3\n");
    expect(await read("Coding/Tasks.md")).toBe("- [ ] Stand-up @mon @wed\n- [x] Floss @daily\n");
    expect(await read("Core/Habits.md")).toBe("- [ ] Water @daily\r\n- [ ] Walk @daily\r\n");
    expect(await read("Coding/Secret.md")).toContain("- [ ] Diary @daily");
    expect(await read("Coding/Prose.md")).toBe("We stopped using #daily.\n");
    expect(await read(".ascend/cache.md")).toBe("- [ ] Hidden #daily\n");
  });

  test("runs once: the flag stops a second run, even after an old tag is typed on purpose", async () => {
    await put("Tasks.md", "- [ ] A #daily\n");
    expect(await migrateRepeatRules(vault, database)).toEqual(["Tasks.md"]);
    await put("Tasks.md", "- [ ] A #daily\n");
    expect(await migrateRepeatRules(vault, database)).toEqual([]);
    expect(await read("Tasks.md")).toBe("- [ ] A #daily\n");
  });

  test("with the flag cleared, a rerun changes nothing", async () => {
    await put("Tasks.md", "- [ ] A #daily\n");
    await migrateRepeatRules(vault, database);
    database.run("DELETE FROM meta");
    expect(await migrateRepeatRules(vault, database)).toEqual([]);
  });
});

describe("commitRepeatMigration", () => {
  async function repo() {
    git(vault, "init", "-b", "main");
    git(vault, "config", "user.name", "Test");
    git(vault, "config", "user.email", "test@localhost");
    git(vault, "config", "core.autocrlf", "false");
    await put("Tasks.md", "- [ ] A #daily\n- [ ] B #weekly %%days:tue%%\n");
    git(vault, "add", "-A");
    git(vault, "commit", "-m", "start");
    database.run("INSERT INTO meta(key, value) VALUES ('git_consent', 'granted')");
    return createGitContext(vault, database, { hooksPath: path.join(root, "hooks") });
  }

  test("lands one commit, and a second run makes none", async () => {
    const context = await repo();
    const changed = await migrateRepeatRules(vault, database);
    expect(await commitRepeatMigration(context, changed)).toBe(true);
    expect(git(vault, "log", "--format=%s", "-1")).toBe(REPEAT_MIGRATION_COMMIT);
    expect(git(vault, "rev-list", "--count", "HEAD")).toBe("2");

    const again = await migrateRepeatRules(vault, database);
    expect(again).toEqual([]);
    expect(await commitRepeatMigration(context, again)).toBe(false);
    expect(git(vault, "rev-list", "--count", "HEAD")).toBe("2");
    expect(await read("Tasks.md")).toBe("- [ ] A @daily\n- [ ] B @tue\n");
  });

  test("makes no commit when git consent was not given", async () => {
    const context = await repo();
    database.run("DELETE FROM meta WHERE key = 'git_consent'");
    const changed = await migrateRepeatRules(vault, database);
    expect(await commitRepeatMigration(context, changed)).toBe(false);
    expect(git(vault, "rev-list", "--count", "HEAD")).toBe("1");
  });
});
