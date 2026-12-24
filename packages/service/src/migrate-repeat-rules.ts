import { readFile } from "node:fs/promises";
import type { Database } from "bun:sqlite";
import {
  WEEKDAYS,
  parseTaskTokens,
  renderTaskText,
  type RecurrenceRule,
  type Weekday,
} from "@ascend/shared";
import { gitCommitAll, type GitContext } from "./git.js";
import { listMarkdownFiles, parseTaskLine, writeFileAtomic } from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";
import { withFileLock } from "./write-lock.js";

/** The `meta` key that records the migration ran, so it never runs twice. */
export const REPEAT_MIGRATION_KEY = "repeat_rules_migrated";

/** The commit message the migration lands with (issue #147). */
export const REPEAT_MIGRATION_COMMIT = "ascend: migrate repeat rules";

// A checklist line, split at the end of its checkbox so the prefix (indent,
// bullet, the user's `[x]` or `[X]`) is kept byte for byte. `>` (deferred) is
// left out on purpose: the issue converts open and done Tasks only.
const CHECKLIST_PREFIX = /^(\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+)(.*)$/;
const OLD_TAG = /(^|\s)#(daily|weekly)(?=\s|$)/gi;
const OLD_DAYS_MARKER = /(^|\s)%%days:([^%]*)%%(?=\s|$)/gi;
const FENCE = /^\s*(```|~~~)/;

/**
 * Converts one line from the ADR-0028 repeat form to the `@` grammar, or
 * returns it untouched when it is not a checklist item or carries no old tag.
 *
 * `#weekly %%days:mon,wed%%` becomes `@mon @wed`; `#daily` becomes `@daily`;
 * `#weekly` with no usable marker becomes `@daily`, because ADR-0028 defined a
 * missing marker as every day. The line is rebuilt through the shared token
 * parser and renderer so the result is canonical, and the `%%carried:N%%` and
 * `^id` tail tokens survive. A line that already has an `@` recurrence keeps
 * it; only the old tags go.
 *
 * `line` must not carry its line ending.
 */
export function convertRepeatLine(line: string): string {
  const split = CHECKLIST_PREFIX.exec(line);
  if (!split) return line;
  const [, prefix = "", remainder = ""] = split;
  if (!/(^|\s)#(?:daily|weekly)(?=\s|$)/i.test(remainder)) return line;

  const parsed = parseTaskLine(line, 0);
  if (!parsed) return line;

  let weekly = false;
  let daily = false;
  const days = new Set<Weekday>();
  const stripped = parsed.text
    .replace(OLD_DAYS_MARKER, (_match, lead: string, list: string) => {
      for (const name of list.split(",")) {
        const day = name.trim().toLowerCase();
        if ((WEEKDAYS as readonly string[]).includes(day)) days.add(day as Weekday);
      }
      return lead;
    })
    .replace(OLD_TAG, (_match, lead: string, tag: string) => {
      if (tag.toLowerCase() === "weekly") weekly = true;
      else daily = true;
      return lead;
    })
    // A removed word leaves its neighbours' spaces behind; one pass tidies them.
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!weekly && !daily) return line;

  const tokens = parseTaskTokens(stripped);
  let rule: RecurrenceRule | undefined = tokens.rule;
  if (!rule) {
    const chosen = WEEKDAYS.filter((day) => days.has(day));
    rule =
      weekly && chosen.length > 0
        ? { kind: "weekdays", weekdays: chosen, interval: 1, unit: "days", anchor: tokens.date, until: tokens.until }
        : { kind: "daily", weekdays: [], interval: 1, unit: "days", anchor: tokens.date, until: tokens.until };
  }

  const text = renderTaskText({ ...tokens, rule });
  const carried = parsed.carried === undefined ? "" : ` %%carried:${parsed.carried}%%`;
  const blockId = parsed.blockId ? ` ^${parsed.blockId}` : "";
  return `${prefix}${text}${carried}${blockId}`;
}

/**
 * Converts every old repeat tag in a note's text. Lines keep their own
 * endings, so a CRLF note stays CRLF and a mixed one stays mixed. Lines inside
 * a fenced code block are left alone: a code sample is not a Task.
 */
export function convertRepeatText(content: string): string {
  const parts = content.split(/(\r\n|\n)/);
  let fenced = false;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i] ?? "";
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) parts[i] = convertRepeatLine(line);
  }
  return parts.join("");
}

function readFlag(database: Database): boolean {
  try {
    const row = database.query("SELECT value FROM meta WHERE key = ?").get(REPEAT_MIGRATION_KEY) as {
      value?: string;
    } | null;
    return row?.value === "1";
  } catch {
    return false;
  }
}

/**
 * The one-time vault migration from `#daily` and `#weekly %%days:...%%` to the
 * `@` grammar (spec #145). Runs at most once per cache: the done flag lives in
 * `meta`, so a user who later types an old tag on purpose is not rewritten
 * behind their back. Every Markdown note counts, Private ones and Core
 * included, because they are the user's own files; hidden folders (`.ascend/`,
 * the trash's parent) are never listed. Each file is rewritten atomically
 * under its file lock, and a file that cannot be read is skipped, never
 * written.
 *
 * Returns the vault-relative paths it rewrote. Call {@link commitRepeatMigration}
 * with them once git is available.
 */
export async function migrateRepeatRules(vault: string, database: Database): Promise<string[]> {
  if (readFlag(database)) return [];
  const changed: string[] = [];
  for (const file of await listMarkdownFiles(vault)) {
    if (file.split("/").some((segment) => segment.startsWith("."))) continue;
    const absolute = await resolveVaultNote(vault, file).then(
      (resolved) => resolved.absolute,
      () => undefined,
    );
    if (absolute === undefined) continue;
    const rewrote = await withFileLock(absolute, async () => {
      const content = await readFile(absolute, "utf8").catch(() => undefined);
      if (content === undefined) return false;
      const converted = convertRepeatText(content);
      if (converted === content) return false;
      await writeFileAtomic(absolute, converted);
      return true;
    });
    if (rewrote) changed.push(file);
  }
  // The flag is set only after the whole walk, so a crash midway reruns the
  // migration, which is safe because converted lines no longer match.
  database.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, '1')", [REPEAT_MIGRATION_KEY]);
  return changed;
}

/**
 * Lands the migration as its own commit. `gitCommitAll` already refuses when
 * git is missing, the vault is not a repository, consent was not granted or
 * the layer is halted, so "only when git is on" needs no second check here; the
 * commit also ignores the commit-frequency setting because it is called
 * directly. Returns whether a commit was made. A refusal is not an error: the
 * rewritten files stay dirty and the next auto-commit carries them.
 */
export async function commitRepeatMigration(context: GitContext, changed: string[]): Promise<boolean> {
  if (changed.length === 0) return false;
  const result = await gitCommitAll(context, REPEAT_MIGRATION_COMMIT);
  return result.committed;
}
