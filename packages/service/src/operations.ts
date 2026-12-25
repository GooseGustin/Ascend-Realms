import type { Database } from "bun:sqlite";
import type {
  Capture,
  Environment,
  GitStatus,
  Note,
  Project,
  Realm,
  ServiceState,
  ServiceStatus,
  Task,
} from "@ascend/shared";
import {
  commitTask,
  createProject,
  createRealm,
  createTask,
  type CreateTaskOptions,
  noteVersion,
  readNote,
  readTextIfExists,
  removeTask,
  saveNote,
  StaleNoteError,
  writeFileAtomic,
} from "./vault.js";
import { readFile } from "node:fs/promises";
import { ASCEND_VERSION, validateView } from "@ascend/shared";
import { parseFrontmatter, readTags, replaceFrontmatterEntry, tagsKey } from "./frontmatter.js";
import { withFileLock } from "./write-lock.js";
import { resolveVaultNote } from "./vault-path.js";
import { completeTask, hasOpenChildren, planTask, repeatTask, type RepeatTarget } from "./tasks.js";
import {
  countIndexedNotes,
  queryNotes,
  queryProjects,
  queryRealms,
  queryTasks,
  queryTasksByBlockId,
  reindexNote,
  scanVault,
} from "./indexer.js";
import { validateWidgets } from "./widgets.js";
import { appendCapture, parseCapture } from "./inbox.js";

/**
 * The operations both transports share. HTTP routes in `api.ts` and socket
 * commands in `protocol.ts` call these and nothing else, so a mutation has one
 * implementation however it arrives (HANDOFF.md T9: one implementation, two
 * transports). Each one writes the vault, then reindexes what it wrote, then
 * reports the touched paths through `onChange` so the socket can push an event.
 */

/** What every operation needs: the vault, its index, and a change listener. */
export interface OperationContext {
  vault: string;
  database: Database;
  /** Called with the vault-relative paths a mutation wrote, after reindexing. */
  onChange?: ((paths: string[]) => void) | undefined;
}

/**
 * A failure the caller can act on, with a stable machine-readable `code` and
 * the HTTP status it maps to. The socket sends the code; HTTP sends both.
 */
export class OperationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "OperationError";
  }
}

/** A task addressed by its line, its `^block` id, or both. */
export interface TaskTarget {
  path: string;
  line?: number;
  blockId?: string;
}

function reportChange(context: OperationContext, paths: string[]): void {
  if (paths.length > 0) context.onChange?.(paths);
}

/**
 * Collapses a git status into the one word the status bar shows: `missing`
 * when git is not installed, `conflict`,
 * the dirty-file count, `clean`, or `unavailable` when the vault is no repo or
 * no status has been read yet. A halt and a merge or rebase in progress read as
 * `conflict` too: in each, auto-commit has stopped and the user has to act.
 */
export function describeGitState(status: GitStatus | undefined): string {
  if (!status) return "unavailable";
  // Distinct from `unavailable` (no repository): the app hides the indicator
  // for a machine without git rather than imply a problem.
  if (!status.available) return "missing";
  if (status.halted || status.operation || status.conflicted.length > 0) return "conflict";
  if (status.dirty > 0) return String(status.dirty);
  return status.repo ? "clean" : "unavailable";
}

/** Inputs for {@link serviceStatus} beyond the vault and the index. */
export interface StatusInputs {
  port: number;
  environment: Environment;
  startedAt: number;
  /**
   * The git layer's last status read. Passed in rather than read here because
   * reading it spawns git, and a status request must not wait on that.
   */
  git?: GitStatus | undefined;
}

/** The Service's health as `/api/status` and a socket snapshot report it. */
export function serviceStatus(context: OperationContext, inputs: StatusInputs): ServiceStatus {
  return {
    ok: true,
    port: inputs.port,
    vault: context.vault,
    environment: inputs.environment,
    uptimeSeconds: Math.max(0, Math.floor((Date.now() - inputs.startedAt) / 1000)),
    gitState: describeGitState(inputs.git),
    indexCount: countIndexedNotes(context.database),
    version: ASCEND_VERSION,
  };
}

/**
 * Everything a client needs to draw the workspace from nothing. Sent when a
 * reconnecting socket asks to replay events the Service no longer holds.
 * Notes carry no body here, as in search results; a client reads a note when
 * it opens it rather than receiving the whole vault on every reconnect.
 */
export function serviceState(context: OperationContext, inputs: StatusInputs): ServiceState {
  const realms = queryRealms(context.database);
  const tasks: Task[] = [];
  const projects: Project[] = [];
  for (const realm of realms) {
    tasks.push(...queryTasks(context.database, realm.path));
    projects.push(...queryProjects(context.database, realm.path));
  }
  return {
    vault: context.vault,
    realms,
    notes: queryNotes(context.database),
    tasks,
    projects,
    status: serviceStatus(context, inputs),
  };
}

/**
 * Appends one browser capture to `Core/Inbox.md` (issue #112), then indexes
 * the inbox. The payload is untrusted: it is narrowed by `parseCapture`, and a
 * bad one is refused as `invalid_payload`.
 */
export async function captureToInbox(
  context: OperationContext,
  payload: unknown,
): Promise<{ ok: true; written: string[] }> {
  let capture: Capture;
  try {
    capture = parseCapture(payload);
  } catch (error) {
    throw new OperationError("invalid_payload", error instanceof Error ? error.message : "Not a capture");
  }
  const { written } = await appendCapture(context.vault, capture);
  for (const path of written) await reindexNote(context.database, context.vault, path);
  reportChange(context, written);
  return { ok: true, written };
}

/**
 * Writes a note's full content, then indexes it. With a `baseVersion`, a
 * note that changed since the client read it is refused with a 409
 * `note_conflict` whose details carry the note as it is now (`current`, or
 * `null` when it was deleted), and the file is left alone.
 */
export async function saveNoteAndIndex(
  context: OperationContext,
  notePath: string,
  content: string,
  baseVersion?: string | undefined,
): Promise<Note> {
  if (typeof content !== "string") {
    throw new OperationError("invalid_payload", "A note's content must be a string");
  }
  if (baseVersion !== undefined && typeof baseVersion !== "string") {
    throw new OperationError("invalid_payload", "A note's base version must be a string");
  }
  let saved: Note;
  try {
    saved = await saveNote(context.vault, notePath, content, { baseVersion });
  } catch (error) {
    if (!(error instanceof StaleNoteError)) throw error;
    throw new OperationError(
      "note_conflict",
      error.current
        ? `${error.notePath} changed outside this editor since it was opened`
        : `${error.notePath} was deleted since it was opened`,
      409,
      { current: error.current ?? null },
    );
  }
  await reindexNote(context.database, context.vault, saved.path);
  reportChange(context, [saved.path]);
  return saved;
}

/**
 * Creates a note that does not exist yet, then indexes it. A taken path is
 * refused as 409 `note_exists`; the check and the write share one lock, so two
 * creates of one name cannot both pass the check and the second overwrite the
 * first. Folders on the way are created as needed.
 */
export async function createNoteAndIndex(
  context: OperationContext,
  notePath: string,
  content: string,
): Promise<Note> {
  const { absolute } = await resolveVaultNote(context.vault, notePath);
  const created = await withFileLock(absolute, async () =>
    (await Bun.file(absolute).exists()) ? undefined : saveNote(context.vault, notePath, content),
  );
  if (!created) throw new OperationError("note_exists", `A note already exists at ${notePath}`, 409);
  await reindexNote(context.database, context.vault, created.path);
  reportChange(context, [created.path]);
  return created;
}

/**
 * Sets a note's tags, rewriting only its `tags:` key through
 * `replaceFrontmatterEntry` so every other line of the file stays as it was.
 * The tags are written as a block list, the form Obsidian writes; an empty
 * list removes the key. A note without frontmatter gains a block, Daily
 * Notes included. Tags are taken without a leading `#`, and repeats and
 * empties are dropped, so the field can never hold one tag twice.
 *
 * With a `baseVersion`, a note that changed since the client read it is
 * refused with the same 409 `note_conflict` a save gets, and nothing is
 * written. Answers with the note as it now is.
 */
export async function setNoteTags(
  context: OperationContext,
  notePath: string,
  tags: unknown,
  baseVersion?: unknown,
): Promise<Note> {
  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string")) {
    throw new OperationError("invalid_payload", "Tags must be a list of strings");
  }
  if (baseVersion !== undefined && typeof baseVersion !== "string") {
    throw new OperationError("invalid_payload", "A note's base version must be a string");
  }
  // The same normalisation a tag read applies, so what is written is exactly
  // what the note reads back as.
  const wanted = readTags({ tags });

  const { absolute, relative } = await resolveVaultNote(context.vault, notePath);
  await withFileLock(absolute, async () => {
    const content = await readTextIfExists(absolute);
    if (content === undefined) {
      throw new OperationError("note_not_found", `${relative} does not exist`, 404);
    }
    if (baseVersion !== undefined && noteVersion(content) !== baseVersion) {
      throw new OperationError(
        "note_conflict",
        `${relative} changed outside this editor since it was opened`,
        409,
        { current: await readNote(context.vault, relative) },
      );
    }
    // A `Tags:` key is rewritten in its own case; writing `tags` beside it
    // would leave the note with two tag keys.
    const key = tagsKey(parseFrontmatter(content).frontmatter) ?? "tags";
    let next: string;
    try {
      next = replaceFrontmatterEntry(content, key, wanted.length > 0 ? wanted : undefined);
    } catch (error) {
      // Only a tag this frontmatter subset cannot carry throws: one holding
      // both quote kinds or a line break.
      throw new OperationError("invalid_tag", error instanceof Error ? error.message : "Invalid tag");
    }
    if (next !== content) await writeFileAtomic(absolute, next);
  });
  await reindexNote(context.database, context.vault, relative);
  reportChange(context, [relative]);
  return readNote(context.vault, relative);
}

/** What {@link createTaskInRealm} needs. */
export interface CreateTaskInput {
  /** The Realm the request came from; the default destination is its Tasks.md. */
  realm: string;
  text: string;
  path?: string;
  heading?: string;
}

/**
 * Appends a task to `<Realm>/Tasks.md` or `<Realm>/Projects/<Name>/index.md`.
 * Those are the only two places a new task may land, so anything else is
 * refused rather than written somewhere the pool will not look.
 */
export async function createTaskInRealm(
  context: OperationContext,
  input: CreateTaskInput,
): Promise<Task> {
  const destination = input.path ?? `${input.realm}/Tasks.md`;
  const destParts = destination.split("/");
  const destRealm = destParts[0] ?? "";
  // A destination in another Realm is fine (the Task Widget offers them), but
  // only if that Realm exists: a Realm is a folder holding `.realm.md`. The
  // old check asked whether the vault's own path contained the name, which
  // let a typo create a stray folder and refused nothing real.
  const realmConfig = await resolveVaultNote(context.vault, `${destRealm}/.realm.md`).catch(
    () => undefined,
  );
  if (destParts.length < 2 || !realmConfig || !(await Bun.file(realmConfig.absolute).exists())) {
    throw new OperationError("invalid_destination", "Invalid destination: must be within a Realm");
  }

  let heading = input.heading;
  if (destParts.length === 4 && destParts[1] === "Projects" && destParts[3] === "index.md") {
    heading = heading ?? "Tasks";
  } else if (destParts.length === 2 && destParts[1] === "Tasks.md") {
    heading = heading ?? "Tasks";
  } else {
    throw new OperationError(
      "invalid_destination",
      "Invalid destination: must be <Realm>/Tasks.md or <Realm>/Projects/<Name>/index.md",
    );
  }

  // A new ^id must not collide with any id already in the index.
  const isTaken = (id: string) => queryTasksByBlockId(context.database, id).length > 0;
  const options: CreateTaskOptions = { heading, isTaken };
  const task = await createTask(context.vault, destination, input.text, options);
  await reindexNote(context.database, context.vault, destination);
  reportChange(context, [destination]);
  return task;
}

/**
 * Ticks or unticks a task. Completion cascades through subtasks and reaches
 * both copies of a committed task, so it always goes through `completeTask`
 * rather than a line edit (HANDOFF.md §8, trap 7).
 */
export async function completeTaskAndIndex(
  context: OperationContext,
  target: TaskTarget & { done?: boolean },
): Promise<{ ok: boolean; written: string[]; changed: number }> {
  const result = await completeTask(context.database, context.vault, {
    path: target.path,
    done: target.done !== false,
    ...(target.blockId === undefined ? {} : { blockId: target.blockId }),
    ...(target.line === undefined ? {} : { line: target.line }),
  });
  for (const written of result.written) await reindexNote(context.database, context.vault, written);
  reportChange(context, result.written);
  return { ok: result.changed > 0, ...result };
}

/**
 * Moves a one-off Task to another Planned day by rewriting only its
 * `@YYYY-MM-DD` (calendar drag). A repeat, a Daily line or a bad date is
 * refused with `invalid_plan`; a note that changed since `baseVersion` is the
 * same 409 `note_conflict` a save gets.
 */
export async function planTaskAndIndex(
  context: OperationContext,
  target: TaskTarget & { date: string; baseVersion?: string | undefined },
): Promise<{ ok: boolean }> {
  let result: { written: boolean };
  try {
    result = await planTask(context.vault, target);
  } catch (error) {
    if (error instanceof StaleNoteError) throw new OperationError("note_conflict", error.message, 409);
    throw new OperationError("invalid_plan", error instanceof Error ? error.message : "Unable to plan that Task");
  }
  if (result.written) {
    await reindexNote(context.database, context.vault, target.path);
    reportChange(context, [target.path]);
  }
  return { ok: result.written };
}

/**
 * Sets, changes, stops or removes a Task's repeat (`task.repeat.set`) by
 * rewriting only that line's recurrence, `@date` and `@until` tokens. A bad
 * rule or date, or a Daily Note line, is refused with `invalid_repeat`; a
 * note that changed since `baseVersion` is the same 409 `note_conflict` a
 * save gets. `ok` is false when the line already said exactly this.
 */
export async function repeatTaskAndIndex(
  context: OperationContext,
  target: RepeatTarget,
): Promise<{ ok: boolean }> {
  let result: { written: boolean };
  try {
    result = await repeatTask(context.vault, target);
  } catch (error) {
    if (error instanceof StaleNoteError) throw new OperationError("note_conflict", error.message, 409);
    throw new OperationError("invalid_repeat", error instanceof Error ? error.message : "Unable to change that repeat");
  }
  if (result.written) {
    await reindexNote(context.database, context.vault, target.path);
    reportChange(context, [target.path]);
  }
  return { ok: result.written };
}

/** Deletes one task line from its note. */
export async function removeTaskAndIndex(
  context: OperationContext,
  target: TaskTarget,
): Promise<{ ok: boolean }> {
  const removed = await removeTask(context.vault, target);
  await reindexNote(context.database, context.vault, target.path);
  if (removed) reportChange(context, [target.path]);
  return { ok: removed };
}

/**
 * Commits a task to a day's Daily Note. A parent with unfinished children
 * cannot be committed: commit the leaves, or finish the parent
 * (IMPLEMENTATION.md §5).
 */
export async function commitTaskToDaily(
  context: OperationContext,
  target: TaskTarget & { date?: string },
): Promise<{ path: string }> {
  const sourceLines = (await readNote(context.vault, target.path)).content.split(/\r?\n/);
  const at =
    target.line !== undefined
      ? target.line - 1
      : sourceLines.findIndex(
          (line: string) => target.blockId !== undefined && line.includes(`^${target.blockId}`),
        );
  if (at >= 0 && hasOpenChildren(sourceLines, at)) {
    throw new OperationError(
      "open_subtasks",
      "That task has unfinished subtasks. Commit those, or finish them first.",
      409,
    );
  }
  const isTaken = (id: string) => queryTasksByBlockId(context.database, id).length > 0;
  const dailyPath = await commitTask(context.vault, target, target.date, { isTaken });
  // The source may have just been stamped with a block id, so both files
  // are reindexed, not only the Daily Note.
  await reindexNote(context.database, context.vault, target.path);
  await reindexNote(context.database, context.vault, dailyPath);
  reportChange(context, [target.path, dailyPath]);
  return { path: dailyPath };
}

/** Creates a Realm folder with its `.realm.md` and seed notes, then indexes it. */
export async function createRealmAndIndex(
  context: OperationContext,
  name: string,
  purpose: string,
): Promise<Realm> {
  const realm = await createRealm(context.vault, name, purpose);
  await scanVault(context.database, context.vault);
  reportChange(context, [realm.path]);
  return realm;
}

/**
 * Sets a Realm's theme: the `background` and `accent` of its `.realm.md`
 * `view:` block, and `typography` when given. Every other key in `view:`, and
 * every other line of the file, is left as it was. The file is read and
 * written under its lock, then reindexed so the Realm list carries the new
 * colours.
 */
export async function setRealmViewAndIndex(
  context: OperationContext,
  realm: unknown,
  view: unknown,
): Promise<Realm> {
  if (typeof realm !== "string" || realm.trim() === "") {
    throw new OperationError("invalid_payload", "A Realm name is required");
  }
  const input = (typeof view === "object" && view !== null ? view : {}) as Record<string, unknown>;
  const next = {
    background: input.background,
    accent: input.accent,
    ...(input.typography === undefined ? {} : { typography: input.typography }),
  };
  try {
    validateView(next as { background: string; accent: string; typography?: string });
  } catch (error) {
    throw new OperationError("invalid_view", error instanceof Error ? error.message : "Invalid theme");
  }

  const relative = `${realm}/.realm.md`;
  // The path guard refuses a Realm name that walks out of the vault or into
  // a hidden folder, before anything is read.
  const { absolute } = await resolveVaultNote(context.vault, relative).catch(() => {
    throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
  });
  await withFileLock(absolute, async () => {
    const content = await readFile(absolute, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
      }
      throw error;
    });
    const current = parseFrontmatter(content).frontmatter.view;
    const merged = {
      ...(typeof current === "object" && current !== null && !Array.isArray(current)
        ? (current as Record<string, unknown>)
        : {}),
      ...next,
    };
    await writeFileAtomic(absolute, replaceFrontmatterEntry(content, "view", merged));
  });
  await reindexNote(context.database, context.vault, relative);
  reportChange(context, [relative]);
  const updated = queryRealms(context.database).find((item) => item.path === realm);
  if (!updated) throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
  return updated;
}

/**
 * Writes a Realm's Layout: the `widgets:` list of its `.realm.md` (ADR-0035).
 * The list is checked first (known spans, keys unique within the Realm, each
 * `source` a note or folder inside the Realm), then only the `widgets:` key is
 * rewritten under the file's lock; every other key, comment, line ending and
 * the body stay byte-identical. The file is reindexed so the Realm list
 * carries the new Layout.
 */
export async function setRealmWidgetsAndIndex(
  context: OperationContext,
  realm: unknown,
  widgets: unknown,
): Promise<Realm> {
  if (typeof realm !== "string" || realm.trim() === "") {
    throw new OperationError("invalid_payload", "A Realm name is required");
  }
  const relative = `${realm}/.realm.md`;
  // The path guard refuses a Realm name that walks out of the vault or into
  // a hidden folder, before anything is read or validated against it.
  const resolved = await resolveVaultNote(context.vault, relative).catch(() => {
    throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
  });
  const folder = resolved.relative.split("/")[0] ?? realm;
  const next = await validateWidgets(context.vault, folder, widgets).catch((error: unknown) => {
    throw new OperationError("invalid_widgets", error instanceof Error ? error.message : "Invalid Layout");
  });

  await withFileLock(resolved.absolute, async () => {
    const content = await readFile(resolved.absolute, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
      }
      throw error;
    });
    await writeFileAtomic(resolved.absolute, replaceFrontmatterEntry(content, "widgets", next));
  });
  await reindexNote(context.database, context.vault, resolved.relative);
  reportChange(context, [resolved.relative]);
  const updated = queryRealms(context.database).find((item) => item.path === folder);
  if (!updated) throw new OperationError("unknown_realm", `No Realm called "${realm}"`, 404);
  return updated;
}

/** Creates `<Realm>/Projects/<name>/index.md`, then indexes it. */
export async function createProjectAndIndex(
  context: OperationContext,
  realm: string,
  name: string,
): Promise<Project> {
  const project = await createProject(context.vault, realm, name);
  await reindexNote(context.database, context.vault, project.index_path);
  reportChange(context, [project.index_path]);
  return project;
}

/** The last `lines` lines of the Service log, clamped to 1..500. */
export async function tailLogs(
  logger: { tail: (lineCount: number) => Promise<string> },
  lines: number | undefined,
): Promise<{ logs: string }> {
  const requested = lines === undefined || Number.isNaN(lines) ? 50 : lines;
  const count = Math.min(500, Math.max(1, requested));
  return { logs: await logger.tail(count) };
}
