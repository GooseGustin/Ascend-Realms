import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { Database } from "bun:sqlite";
import type { Capture, InboxDestination, InboxItem } from "@ascend/shared";
import { queryTasksByBlockId } from "./indexer.js";
import { trashText } from "./trash.js";
import { createTask, readTextIfExists, writeFileAtomic } from "./vault.js";
import { assertPlainName, resolveVaultNote } from "./vault-path.js";
import { withFileLock, withFileLocks } from "./write-lock.js";

/**
 * Triage: draining `Core/Inbox.md`, the one inbox above the Realms (ADR-0025),
 * by the rules ADR-0031 sets down.
 *
 * An item is a blank-line-separated block, identified by a hash of its text
 * rather than by its line, because any capture or edit above an item shifts
 * every line below it. Headings and the seeded sentence are not items.
 *
 * One deliberate refinement: a block that *starts* with a top-level bullet is
 * split at each top-level bullet. A list typed by hand in Obsidian has no blank
 * lines between its entries, and reading five bullets as one capture would make
 * Triage file five unrelated things as a single task. A block that starts with
 * prose stays whole, bullets and all, because there the bullets belong to it.
 *
 * Every rewrite of the inbox preserves its line endings and goes through
 * temp-file-and-rename. Filing writes the destination first and only then
 * removes the item, so a failure part-way leaves the item in the inbox — at
 * worst it is filed twice, never lost.
 */

/** What every inbox operation needs. It is the trash's context, since Drop and the sweep use it. */
export interface InboxContext {
  vault: string;
  cacheDirectory: string;
  database: Database;
}

/** Which item a request means: its hash, plus the line it was read at. */
export interface InboxRef {
  line: number;
  hash: string;
}

/** The outcome of a Triage action. `changed` means the item is no longer where the client saw it. */
export type InboxResult =
  | { ok: true; written: string[] }
  | { ok: false; reason: "changed"; message: string };

/** Vault-relative path of the one inbox. */
export const INBOX_PATH = "Core/Inbox.md";

const SEED_SENTENCE = "Captured links and text land here.";
const HEADING = /^#{1,6}\s/;
const TOP_LEVEL_BULLET = /^([-*+]|\d+[.)])\s/;
const REVIEWED = /\s*%%reviewed:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})%%/g;
const REVIEWED_ONE = /%%reviewed:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})%%/;
const EXPIRY_MS = 24 * 60 * 60 * 1000;

const CHANGED: InboxResult = {
  ok: false,
  reason: "changed",
  message: "The inbox changed since it was read. Refresh and try again.",
};

/** An item together with the 0-based line range it occupies. */
interface Block extends InboxItem {
  start: number;
  end: number;
}

interface InboxFile {
  lines: string[];
  eol: string;
  blocks: Block[];
}

function hashOf(text: string): string {
  return createHash("sha256").update(text.replace(REVIEWED, "").trim()).digest("hex");
}

/** The first line after the frontmatter, which the seeded inbox has. */
function bodyStart(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return 0;
  const closing = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return closing === -1 ? 0 : closing + 1;
}

function toBlock(lines: string[], start: number, end: number): Block {
  const text = lines.slice(start, end + 1).join("\n").trim();
  return {
    hash: hashOf(text),
    line: start + 1,
    text: text.replace(REVIEWED, "").trim(),
    reviewedAt: text.match(REVIEWED_ONE)?.[1] ?? undefined,
    start,
    end,
  };
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let start = -1;
  let splitsOnBullets = false;
  const close = (end: number) => {
    if (start !== -1) blocks.push(toBlock(lines, start, end));
    start = -1;
  };

  for (let index = bodyStart(lines); index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.trim() || HEADING.test(line) || line.trim() === SEED_SENTENCE) {
      close(index - 1);
      continue;
    }
    if (start !== -1 && splitsOnBullets && TOP_LEVEL_BULLET.test(line)) close(index - 1);
    if (start === -1) {
      start = index;
      splitsOnBullets = TOP_LEVEL_BULLET.test(line);
    }
  }
  close(lines.length - 1);
  return blocks;
}

/** Parses inbox text into its items, in file order. Exported for tests and for the count. */
export function parseInbox(content: string): InboxItem[] {
  return parseBlocks(content.split(/\r?\n/)).map(({ hash, line, text, reviewedAt }) => ({
    hash,
    line,
    text,
    reviewedAt,
  }));
}

/**
 * The inbox's text, or `""` when it does not exist yet. Every other failure
 * throws: a capture rewrites the whole file, so an inbox that could not be
 * read must not be taken for an empty one.
 */
async function readInbox(vault: string): Promise<string> {
  return (await readTextIfExists((await resolveVaultNote(vault, INBOX_PATH)).absolute)) ?? "";
}

async function loadInbox(vault: string): Promise<InboxFile> {
  const content = await readInbox(vault);
  const lines = content.split(/\r?\n/);
  return { lines, eol: content.includes("\r\n") ? "\r\n" : "\n", blocks: parseBlocks(lines) };
}

async function saveInbox(vault: string, file: InboxFile): Promise<void> {
  await writeFileAtomic(await inboxFile(vault), file.lines.join(file.eol));
}

async function inboxFile(vault: string): Promise<string> {
  return (await resolveVaultNote(vault, INBOX_PATH)).absolute;
}

/**
 * Runs one read-modify-write of the inbox under its write lock. The poll's
 * sweep, a `GET /api/inbox` sweep, Triage and an editor save all rewrite the
 * whole file, and without the lock the last to write dropped the others.
 */
async function withInboxLock<T>(vault: string, run: () => Promise<T>): Promise<T> {
  return withFileLock(await inboxFile(vault), run);
}

/** The line hint wins when it still holds the same text; otherwise the first item with that hash. */
function locate(blocks: Block[], ref: InboxRef): Block | undefined {
  return (
    blocks.find((block) => block.line === ref.line && block.hash === ref.hash) ??
    blocks.find((block) => block.hash === ref.hash)
  );
}

/**
 * Takes a block's lines out, and one of the blank lines that separated it, so
 * draining an inbox does not leave it a column of empty lines.
 */
function removeBlock(lines: string[], block: Block): void {
  lines.splice(block.start, block.end - block.start + 1);
  const before = lines[block.start - 1];
  const after = lines[block.start];
  // At the top of the file there is no line before, and a leading blank line
  // is as much a gap as a doubled one.
  if ((before === undefined || !before.trim()) && after !== undefined && !after.trim() && lines.length > 1) {
    lines.splice(block.start, 1);
  }
}

function localStamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(
    now.getHours(),
  )}:${pad(now.getMinutes())}`;
}

/** A local `YYYY-MM-DDTHH:mm` stamp read back as a local time, as it was written. */
function parseStamp(stamp: string): Date {
  const [date = "", time = ""] = stamp.split("T");
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return new Date(year, month - 1, day, hours, minutes);
}

/**
 * The text a filed item becomes as a task: its lines joined by one space, with
 * quote markers, bullets and any checkbox stripped, since the task line brings
 * its own.
 */
export function taskTextOf(text: string): string {
  return text
    .replace(REVIEWED, "")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX>]\]\s+)?/, "")
        .trim(),
    )
    .filter(Boolean)
    .join(" ");
}

async function isFile(vault: string, relative: string): Promise<boolean> {
  return resolveVaultNote(vault, relative)
    .then((resolved) => stat(resolved.absolute))
    .then((info) => info.isFile())
    .catch(() => false);
}

/**
 * Resolves a destination to the vault path it writes, refusing anything that
 * would create a file or a Realm as a side effect: Triage files into what
 * exists, and a typo must not conjure a folder.
 */
async function destinationPath(vault: string, destination: InboxDestination): Promise<string> {
  if (destination.kind === "realm-tasks") {
    const realm = assertPlainName(destination.realm, "Realm");
    if (!(await isFile(vault, `${realm}/.realm.md`))) throw new Error(`No Realm named ${realm}`);
    return `${realm}/Tasks.md`;
  }
  if (destination.kind === "project") {
    const realm = assertPlainName(destination.realm, "Realm");
    const project = assertPlainName(destination.project, "project");
    const index = `${realm}/Projects/${project}/index.md`;
    if (!(await isFile(vault, index))) throw new Error(`No project named ${project} in ${realm}`);
    return index;
  }
  // The guard refuses anything outside the vault, in a dot-folder, or not a
  // note. A Realm's `.realm.md` passes the guard but is configuration, and
  // the inbox cannot be filed into itself.
  const resolved = await resolveVaultNote(vault, destination.path).catch(() => undefined);
  if (!resolved || resolved.relative === INBOX_PATH || resolved.relative.endsWith(".realm.md")) {
    throw new Error("Choose a note to file into");
  }
  if (!(await isFile(vault, resolved.relative))) throw new Error(`No note at ${resolved.relative}`);
  return resolved.relative;
}

/** Every item in the inbox, oldest first, after expiring reviewed items past their 24 hours. */
export async function listInbox(ctx: InboxContext, now = new Date()): Promise<InboxItem[]> {
  await sweepReviewed(ctx, now);
  return parseInbox(await readInbox(ctx.vault));
}

/**
 * How many untriaged captures sit in `Core/Inbox.md` — the explorer's badge.
 * Reviewed items are excluded: Keep is a decision, so a kept item is no longer
 * work waiting to be done.
 */
export async function countInboxItems(vault: string): Promise<number> {
  const content = await readInbox(vault);
  return parseInbox(content).filter((item) => item.reviewedAt === undefined).length;
}

/**
 * Moves reviewed items older than 24 hours to the trash and out of the inbox.
 * This rewrites a user-authored file unattended, which ADR-0031 accepts: the
 * user chose the policy by pressing Keep, and the trash holds the item for the
 * retention period. Returns how many items it expired.
 */
export async function sweepReviewed(ctx: InboxContext, now = new Date()): Promise<number> {
  return withInboxLock(ctx.vault, async () => {
    const file = await loadInbox(ctx.vault);
    const expired = file.blocks.filter(
      (block) =>
        block.reviewedAt !== undefined &&
        now.getTime() - parseStamp(block.reviewedAt).getTime() >= EXPIRY_MS,
    );
    if (expired.length === 0) return 0;
    // Trash first, so an item is never out of the inbox without being in the trash.
    for (const block of expired) {
      await trashText(ctx, INBOX_PATH, file.lines.slice(block.start, block.end + 1).join("\n"), "inbox-block", now);
    }
    for (const block of [...expired].reverse()) removeBlock(file.lines, block);
    await saveInbox(ctx.vault, file);
    return expired.length;
  });
}

/**
 * Files an item into exactly one destination, then removes it from the inbox.
 *
 * The destination is written first. If that write fails the inbox is never
 * touched, so it stays byte-identical; a line lost between the two files is
 * the one outcome that must not happen.
 */
export async function fileInboxItem(
  ctx: InboxContext,
  ref: InboxRef,
  destination: InboxDestination,
): Promise<InboxResult> {
  // The destination is resolved before any lock is taken, so both files can
  // be locked together; it only reads.
  const target = await destinationPath(ctx.vault, destination);
  const filePath = (await resolveVaultNote(ctx.vault, target)).absolute;
  return withFileLocks([await inboxFile(ctx.vault), filePath], async () => {
    const before = await loadInbox(ctx.vault);
    const block = locate(before.blocks, ref);
    if (!block) return CHANGED;

    if (destination.kind === "note") {
      const existing = await readFile(filePath, "utf8");
      const separator = existing.length === 0 ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
      await writeFileAtomic(filePath, `${existing}${separator}${block.text}\n`);
    } else {
      const text = taskTextOf(block.text);
      if (!text) throw new Error("That item has no text to file as a task");
      const isTaken = (id: string) => queryTasksByBlockId(ctx.database, id).length > 0;
      await createTask(ctx.vault, target, text, {
        isTaken,
        ...(destination.kind === "project" ? { heading: "Tasks" } : {}),
      });
    }

    // Re-read rather than reuse `before`: Obsidian may have added a capture
    // while the destination was being written, and rewriting the stale copy
    // would drop it.
    const after = await loadInbox(ctx.vault);
    const current = locate(after.blocks, { line: block.line, hash: block.hash });
    if (current) {
      removeBlock(after.lines, current);
      await saveInbox(ctx.vault, after);
    }
    return { ok: true, written: [target, INBOX_PATH] };
  });
}

/**
 * Keep: the item stays, marked `%%reviewed:YYYY-MM-DDTHH:mm%%` in local time on
 * its last line, and leaves the inbox for the trash 24 hours later. Keeping an
 * already-kept item restarts its clock.
 */
export async function keepInboxItem(
  ctx: InboxContext,
  ref: InboxRef,
  now = new Date(),
): Promise<InboxResult> {
  return withInboxLock(ctx.vault, async () => {
    const file = await loadInbox(ctx.vault);
    const block = locate(file.blocks, ref);
    if (!block) return CHANGED;
    for (let index = block.start; index <= block.end; index += 1) {
      file.lines[index] = (file.lines[index] ?? "").replace(REVIEWED, "");
    }
    file.lines[block.end] = `${file.lines[block.end] ?? ""} %%reviewed:${localStamp(now)}%%`;
    await saveInbox(ctx.vault, file);
    return { ok: true, written: [INBOX_PATH] };
  });
}

/** Drop: the item goes to the trash now, then out of the inbox. */
export async function dropInboxItem(
  ctx: InboxContext,
  ref: InboxRef,
  now = new Date(),
): Promise<InboxResult> {
  return withInboxLock(ctx.vault, async () => {
    const file = await loadInbox(ctx.vault);
    const block = locate(file.blocks, ref);
    if (!block) return CHANGED;
    await trashText(ctx, INBOX_PATH, file.lines.slice(block.start, block.end + 1).join("\n"), "inbox-block", now);
    removeBlock(file.lines, block);
    await saveInbox(ctx.vault, file);
    return { ok: true, written: [INBOX_PATH] };
  });
}

const MAX_CAPTURE_TEXT = 20_000;
const MAX_CAPTURE_LABEL = 500;

/** A web address worth saving: http or https only, so a `javascript:` link never lands in a note. */
function webUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 4_000) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function boundedString(value: unknown, limit: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : undefined;
}

/**
 * Narrows an untrusted `capture.add` payload to a `Capture`, or throws an
 * Error naming what is wrong. A page can influence every field (its title,
 * its link text), so each is bounded and each address must be http(s).
 */
export function parseCapture(value: unknown): Capture {
  if (typeof value !== "object" || value === null) throw new Error("A capture must be an object");
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  const pageTitle = boundedString(record.pageTitle, MAX_CAPTURE_LABEL);
  const pageUrl = webUrl(record.pageUrl);
  const base = { ...(pageTitle ? { pageTitle } : {}), ...(pageUrl ? { pageUrl } : {}) };
  if (kind === "text") {
    const text = boundedString(record.text, MAX_CAPTURE_TEXT);
    if (!text) throw new Error('A text capture needs "text"');
    return { kind, text, ...base };
  }
  if (kind === "link" || kind === "image") {
    const url = webUrl(record.url);
    if (!url) throw new Error(`A ${kind} capture needs an http(s) "url"`);
    const label = boundedString(record.label, MAX_CAPTURE_LABEL);
    return { kind, url, ...(label ? { label } : {}), ...base };
  }
  throw new Error('A capture "kind" must be text, link or image');
}

/** Keeps a title or link text on one line and from closing its own brackets. */
function inlineText(value: string): string {
  return value.replace(/\s+/g, " ").replace(/([[\]\\])/g, "\\$1").trim();
}

/** A destination that survives being written inside `(...)`. */
function linkTarget(url: string): string {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/**
 * The Markdown a capture becomes: one block with no blank line inside it, so
 * the inbox reads it as exactly one item (see `parseBlocks`). It starts with
 * prose, a quote or a link and never a bullet, which would split it, and its
 * last line says where it came from.
 */
export function formatCapture(capture: Capture): string {
  const source = capture.pageUrl
    ? `From [${inlineText(capture.pageTitle || capture.pageUrl)}](${linkTarget(capture.pageUrl)})`
    : capture.pageTitle
      ? `From ${inlineText(capture.pageTitle)}`
      : undefined;
  let body: string;
  if (capture.kind === "text") {
    // A blank line inside a selection would split it into several items.
    const lines = (capture.text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    body = lines.map((line) => `> ${line}`).join("\n");
  } else {
    const url = linkTarget(capture.url ?? "");
    const label = capture.label ? inlineText(capture.label) : "";
    body = capture.kind === "image" ? `![${label}](${url})` : `[${label || url}](${url})`;
  }
  // Inside a quote the source line is quoted too; otherwise Markdown would
  // read it as a lazy continuation of the quote anyway.
  const sourceLine = source === undefined ? "" : `\n${capture.kind === "text" ? "> " : ""}${source}`;
  return `${body}${sourceLine}`;
}

/**
 * Appends one capture to `Core/Inbox.md`, as a new block after a blank line.
 * It is the one write path for new inbox entries and takes the same lock as
 * every rewrite of the file. The seeded inbox or a missing one is handled, and
 * the file's line endings are kept.
 */
export async function appendCapture(vault: string, capture: Capture): Promise<{ written: string[] }> {
  const entry = formatCapture(capture);
  await withInboxLock(vault, async () => {
    const content = await readInbox(vault);
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    const separator = content.length === 0 ? "" : content.endsWith("\n") ? eol : `${eol}${eol}`;
    await writeFileAtomic(await inboxFile(vault), `${content}${separator}${entry.replace(/\n/g, eol)}${eol}`);
  });
  return { written: [INBOX_PATH] };
}

/** Narrows an untrusted request body to a destination, or undefined. */
export function parseDestination(value: unknown): InboxDestination | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "realm-tasks" && typeof record.realm === "string") {
    return { kind: "realm-tasks", realm: record.realm };
  }
  if (
    record.kind === "project" &&
    typeof record.realm === "string" &&
    typeof record.project === "string"
  ) {
    return { kind: "project", realm: record.realm, project: record.project };
  }
  if (record.kind === "note" && typeof record.path === "string") {
    return { kind: "note", path: record.path };
  }
  return undefined;
}

/** Narrows an untrusted request body to an item reference, or undefined. */
export function parseRef(value: unknown): InboxRef | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.hash !== "string" || !record.hash) return undefined;
  const line = typeof record.line === "number" && Number.isInteger(record.line) ? record.line : 0;
  return { line, hash: record.hash };
}
