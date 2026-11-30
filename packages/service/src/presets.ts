import { readFile } from "node:fs/promises";
import type { Preset } from "@ascend/shared";
import { normaliseHost, PRESETS_PATH, presetBlocks } from "@ascend/shared";
import { parseFrontmatter, renderScalarString, replaceFrontmatterEntry } from "./frontmatter.js";
import { type OperationContext, OperationError, saveNoteAndIndex } from "./operations.js";
import { reindexNote } from "./indexer.js";
import { listRealms, writeFileAtomic } from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";
import { withFileLock, withFileLocks } from "./write-lock.js";

/**
 * Presets: the user-level focus rules in `Core/Presets.md` (ADR-0013,
 * ADR-0018), which the Focus settings page lists and edits and the Dungeon
 * launcher reads.
 *
 * The file is the truth. Reads come from the index's copy of its frontmatter,
 * so a hand edit in Obsidian shows up after the next rescan like any other
 * note. Writes read the file itself, change one entry, and save it through
 * the same atomic path as every note, rewriting only the `presets:` block: the
 * note's id, any other keys and its body stay exactly as they were, and an
 * entry's keys this module does not know about are kept.
 */

/** The longest suggested duration a Preset may carry, in minutes; the Dungeon's own limit. */
export const PRESET_MAX_MINUTES = 8 * 60;

/** The longest Preset name, so a chip in the launcher stays a chip. */
export const PRESET_NAME_MAX = 40;

/** The socket commands this module answers. */
export const PRESET_COMMANDS = ["preset.list", "preset.create", "preset.update", "preset.delete"] as const;

/** What every Preset command answers with: the whole list, as the index now holds it. */
export interface PresetList {
  presets: Preset[];
}

type Entry = Record<string, unknown>;

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * A host list as the file holds it, read through `normaliseHost`, the one
 * normaliser (issue #49): a hand-edited `YouTube.com/` or `www.reddit.com` is
 * shown in the form a Dungeon enforces. An entry that is no hostname is
 * dropped, as the rule compiler would drop it.
 */
function hostList(value: unknown): string[] {
  const hosts: string[] = [];
  for (const item of stringList(value)) {
    const host = normaliseHost(item);
    if (host !== undefined && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

function entryName(entry: unknown): string {
  if (typeof entry !== "object" || entry === null) return "";
  const name = (entry as Entry).name;
  return typeof name === "string" ? name.trim() : "";
}

/** One frontmatter entry as a Preset, or `undefined` when it has no name. */
function toPreset(entry: unknown): Preset | undefined {
  const name = entryName(entry);
  if (!name) return undefined;
  const record = entry as Entry;
  const phrase = typeof record.phrase === "string" && record.phrase.trim() ? record.phrase : undefined;
  const minutes = record["suggested-duration-minutes"];
  return {
    name,
    allowlist: hostList(record.allowlist),
    blocklist: hostList(record.blocklist),
    hard: hostList(record.hard),
    soft: hostList(record.soft),
    phrase,
    suggestedMinutes:
      typeof minutes === "number" && Number.isInteger(minutes) && minutes > 0 ? minutes : undefined,
  };
}

/** The Presets in a frontmatter value. Entries without a name are skipped; the first of two names wins. */
function presetsFrom(entries: unknown): Preset[] {
  if (!Array.isArray(entries)) return [];
  const presets: Preset[] = [];
  for (const entry of entries) {
    const preset = toPreset(entry);
    if (preset && !presets.some((item) => item.name === preset.name)) presets.push(preset);
  }
  return presets;
}

/**
 * The Presets in `Core/Presets.md`, read from the index's copy of its
 * frontmatter rather than the file — the note is truth, the index makes it
 * queryable, and nothing parses Markdown on render.
 */
export function loadPresets(context: Pick<OperationContext, "database">): Preset[] {
  const row = context.database
    .query("SELECT frontmatter_json FROM notes WHERE path = ?")
    .get(PRESETS_PATH) as { frontmatter_json?: string | null } | null;
  if (!row?.frontmatter_json) return [];
  try {
    return presetsFrom((JSON.parse(row.frontmatter_json) as { presets?: unknown } | null)?.presets);
  } catch {
    return [];
  }
}

// --------------------------------------------------------------- validation

function invalid(message: string, field: string): OperationError {
  return new OperationError("invalid_preset", message, 400, { field });
}

function hostsOf(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid(`"${field}" must be a list of sites`, field);
  const hosts: string[] = [];
  for (const item of value) {
    const host = typeof item === "string" ? normaliseHost(item) : undefined;
    if (!host) throw invalid(`"${String(item)}" is not a site`, field);
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

/**
 * A Preset as the client sent it, checked and put in the form the file keeps:
 * hostnames normalised, every blocked site listed once under `blocklist` and
 * classified under exactly one of `hard` or `soft`, and only text the
 * frontmatter subset can write back and read the same.
 */
export function normalisePreset(input: unknown): Preset {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new OperationError("invalid_payload", '"preset" must be an object');
  }
  const record = input as Entry;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!name) throw invalid("A Preset needs a name", "name");
  if (name.length > PRESET_NAME_MAX) {
    throw invalid(`A Preset name is at most ${PRESET_NAME_MAX} characters`, "name");
  }
  if (renderScalarString(name) === undefined) {
    throw invalid("A Preset name cannot hold both ' and \" or a line break", "name");
  }

  let phrase: string | undefined;
  if (record.phrase !== undefined && record.phrase !== null) {
    if (typeof record.phrase !== "string") throw invalid('"phrase" must be text', "phrase");
    phrase = record.phrase.trim().replace(/\s+/g, " ") || undefined;
    if (phrase !== undefined && renderScalarString(phrase) === undefined) {
      throw invalid("A phrase cannot hold both ' and \", or ' and a backslash", "phrase");
    }
  }

  let suggestedMinutes: number | undefined;
  const minutes = record.suggestedMinutes;
  if (minutes !== undefined && minutes !== null) {
    if (
      typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > PRESET_MAX_MINUTES
    ) {
      throw invalid(`A suggested duration is 1 to ${PRESET_MAX_MINUTES} whole minutes`, "suggestedMinutes");
    }
    suggestedMinutes = minutes;
  }

  const blocks = presetBlocks({
    blocklist: hostsOf(record.blocklist, "blocklist"),
    hard: hostsOf(record.hard, "hard"),
    soft: hostsOf(record.soft, "soft"),
  });
  return {
    name,
    allowlist: hostsOf(record.allowlist, "allowlist"),
    blocklist: blocks.map((block) => block.host),
    hard: blocks.filter((block) => block.kind === "hard").map((block) => block.host),
    soft: blocks.filter((block) => block.kind === "soft").map((block) => block.host),
    phrase,
    suggestedMinutes,
  };
}

// ------------------------------------------------------------------ writing

async function readPresetsFile(vault: string): Promise<string> {
  return readFile((await resolveVaultNote(vault, PRESETS_PATH)).absolute, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
}

/**
 * A Preset as a frontmatter entry, over whatever the file held for it before
 * so that keys this module does not know survive the edit. Known keys come
 * first, in the order the seed file uses.
 */
function toEntry(preset: Preset, previous: Entry | undefined): Entry {
  const known = ["name", "allowlist", "blocklist", "hard", "soft", "phrase", "suggested-duration-minutes"];
  const kept = Object.fromEntries(Object.entries(previous ?? {}).filter(([key]) => !known.includes(key)));
  return {
    name: preset.name,
    allowlist: preset.allowlist,
    blocklist: preset.blocklist,
    hard: preset.hard,
    soft: preset.soft,
    ...(preset.phrase !== undefined ? { phrase: preset.phrase } : {}),
    ...(preset.suggestedMinutes !== undefined
      ? { "suggested-duration-minutes": preset.suggestedMinutes }
      : {}),
    ...kept,
  };
}

/**
 * Reads the file, lets `change` rework its raw entries, and saves the result.
 * It reads the file rather than the index so that a hand edit not yet picked
 * up by a rescan is built on, not overwritten.
 */
async function rewrite(
  context: OperationContext,
  change: (entries: unknown[]) => unknown[],
): Promise<PresetList> {
  const file = (await resolveVaultNote(context.vault, PRESETS_PATH)).absolute;
  await withFileLock(file, async () => {
    const content = await readPresetsFile(context.vault);
    const current = parseFrontmatter(content).frontmatter.presets;
    const entries = change(Array.isArray(current) ? current : []);
    await saveNoteAndIndex(context, PRESETS_PATH, replaceFrontmatterEntry(content, "presets", entries));
  });
  return { presets: loadPresets(context) };
}

function indexOfName(entries: unknown[], name: string): number {
  return entries.findIndex((entry) => entryName(entry) === name);
}

function assertNameFree(entries: unknown[], name: string, except?: number): void {
  const taken = entries.findIndex(
    (entry, index) => index !== except && entryName(entry).toLowerCase() === name.toLowerCase(),
  );
  if (taken !== -1) throw new OperationError("preset_exists", `A Preset called "${name}" already exists`, 409);
}

/** Adds a Preset at the end of the file. */
export async function createPreset(context: OperationContext, input: unknown): Promise<PresetList> {
  const preset = normalisePreset(input);
  return rewrite(context, (entries) => {
    assertNameFree(entries, preset.name);
    return [...entries, toEntry(preset, undefined)];
  });
}

/** One `.realm.md` a rename rewrites: what it held, and what it will hold. */
interface RealmEdit {
  path: string;
  before: string;
  after: string;
}

/**
 * The `.realm.md` files that name the Preset `from`, in `presets:` or
 * `default-preset:`, each with only those keys rewritten to `to`. Read from
 * disk, not the index, for the same reason Presets.md is. A Realm that does
 * not name the Preset is not in the list and is never written.
 */
async function realmRenames(vault: string, from: string, to: string): Promise<RealmEdit[]> {
  const edits: RealmEdit[] = [];
  for (const realm of await listRealms(vault)) {
    const relative = `${realm.path}/.realm.md`;
    const before = await readFile((await resolveVaultNote(vault, relative)).absolute, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (before === undefined) continue;
    const frontmatter = parseFrontmatter(before).frontmatter;
    let after = before;
    const surfaced = frontmatter.presets;
    if (Array.isArray(surfaced) && surfaced.includes(from)) {
      after = replaceFrontmatterEntry(after, "presets", surfaced.map((item) => (item === from ? to : item)));
    }
    if (frontmatter["default-preset"] === from) {
      after = replaceFrontmatterEntry(after, "default-preset", to);
    }
    if (after === before) continue;
    // replaceFrontmatterEntry keeps the file's own line endings, so a Realm
    // file written with `\r\n` changes only in the renamed keys.
    edits.push({ path: relative, before, after });
  }
  return edits;
}

/** What a Preset edit needs; `write` is a seam so a test can make a Realm write fail. */
export interface PresetContext extends OperationContext {
  /** Writes one `.realm.md`; defaults to the atomic write every vault file uses. */
  write?: ((filePath: string, contents: string) => Promise<void>) | undefined;
}

/**
 * Replaces the Preset called `name` in place, keeping its position in the
 * file. Renaming is allowed, into any name no other Preset holds, and carries
 * every Realm that names the Preset with it: its `presets:` list and its
 * `default-preset:`, so a Realm's launcher does not quietly lose its default.
 *
 * A rename is one operation across several files. Presets.md is written
 * first, then each Realm; if any Realm write fails, every file already
 * written is put back as it was, as `tasks.ts` does for two-file write-back,
 * so the vault never holds a Preset under one name and a Realm pointing at
 * the other.
 */
export async function updatePreset(
  context: PresetContext,
  name: string,
  input: unknown,
): Promise<PresetList> {
  // A rename may reach any Realm's config, so every one is locked with
  // Presets.md before anything is read.
  const files = await Promise.all(
    [PRESETS_PATH, ...(await listRealms(context.vault)).map((realm) => `${realm.path}/.realm.md`)].map(
      async (relative) => (await resolveVaultNote(context.vault, relative)).absolute,
    ),
  );
  return withFileLocks(files, () => updateLocked(context, name, input));
}

async function updateLocked(
  context: PresetContext,
  name: string,
  input: unknown,
): Promise<PresetList> {
  const preset = normalisePreset(input);
  const content = await readPresetsFile(context.vault);
  const current = parseFrontmatter(content).frontmatter.presets;
  const entries = Array.isArray(current) ? [...current] : [];
  const index = indexOfName(entries, name);
  if (index === -1) throw new OperationError("unknown_preset", `No Preset called "${name}"`, 404);
  assertNameFree(entries, preset.name, index);
  const previous = entries[index];
  entries[index] = toEntry(preset, typeof previous === "object" && previous !== null ? (previous as Entry) : undefined);
  const next = replaceFrontmatterEntry(content, "presets", entries);
  const realmEdits = preset.name === name ? [] : await realmRenames(context.vault, name, preset.name);

  await saveNoteAndIndex(context, PRESETS_PATH, next);
  const write = context.write ?? writeFileAtomic;
  const written: RealmEdit[] = [];
  try {
    for (const edit of realmEdits) {
      await write((await resolveVaultNote(context.vault, edit.path)).absolute, edit.after);
      written.push(edit);
    }
  } catch (error) {
    for (const edit of written.reverse()) {
      await writeFileAtomic((await resolveVaultNote(context.vault, edit.path)).absolute, edit.before);
    }
    await writeFileAtomic((await resolveVaultNote(context.vault, PRESETS_PATH)).absolute, content);
    await reindexNote(context.database, context.vault, PRESETS_PATH);
    if (written[0]) await reindexNote(context.database, context.vault, written[0].path);
    context.onChange?.([PRESETS_PATH, ...written.map((edit) => edit.path)]);
    throw error;
  }
  if (written[0]) {
    // Reindexing one `.realm.md` reindexes every Realm's config.
    await reindexNote(context.database, context.vault, written[0].path);
    context.onChange?.(written.map((edit) => edit.path));
  }
  return { presets: loadPresets(context) };
}

/** Removes the Preset called `name`. */
export async function deletePreset(context: OperationContext, name: string): Promise<PresetList> {
  return rewrite(context, (entries) => {
    const index = indexOfName(entries, name);
    if (index === -1) throw new OperationError("unknown_preset", `No Preset called "${name}"`, 404);
    return entries.filter((_, position) => position !== index);
  });
}

// --------------------------------------------------------------- commands

function requireName(payload: Record<string, unknown>): string {
  const name = payload.name;
  if (typeof name !== "string" || !name.trim()) {
    throw new OperationError("invalid_payload", '"name" must be a non-empty string');
  }
  return name.trim();
}

/**
 * Runs one `preset.*` command, for either transport: the socket dispatches
 * here, and the HTTP routes parse their body into the same payload.
 */
export async function runPresetCommand(
  context: PresetContext,
  type: string,
  payload: Record<string, unknown>,
): Promise<PresetList> {
  switch (type) {
    case "preset.list":
      return { presets: loadPresets(context) };
    case "preset.create":
      return createPreset(context, payload.preset);
    case "preset.update":
      return updatePreset(context, requireName(payload), payload.preset);
    case "preset.delete":
      return deletePreset(context, requireName(payload));
    default:
      throw new OperationError("unknown_command", `Unknown command "${type}"`);
  }
}

/** Whether a command type belongs to this module. */
export function isPresetCommand(type: string): boolean {
  return (PRESET_COMMANDS as readonly string[]).includes(type);
}
