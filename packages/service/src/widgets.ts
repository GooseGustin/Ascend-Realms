import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { WIDGET_SPANS, type WidgetEntry, type WidgetSpan } from "@ascend/shared";
import {
  frontmatterBlockEnd,
  locateFrontmatter,
  renderFrontmatterEntry,
  renderScalarString,
} from "./frontmatter.js";
import { remapPath, resolveVaultEntry } from "./vault-path.js";

/**
 * A Realm's Layout: the `widgets:` list in its `.realm.md` (ADR-0035).
 *
 * Three jobs live here: checking a list the app wants to write, resolving a
 * widget `source` against the vault, and following a renamed note or folder
 * into every widget `source:` that named it. The file lock, the write and the
 * reindex belong to the callers.
 */

/** The options this module checks, written first and in this order, so a Layout diffs the same way every time. */
const KNOWN_OPTIONS = ["id", "key", "title", "open", "span", "source"] as const;

/**
 * An option name the frontmatter subset can write as a key and read back as
 * the same key. Anything else (a colon, a space, a leading `-` or `#`) would
 * be written as YAML that means something else.
 */
const OPTION_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * A request this module refuses, with a reason meant for the user. Routes
 * send its message as a 400; any other error is the filesystem failing, whose
 * message can hold absolute paths, so it is logged and never sent.
 */
export class LayoutRefusal extends Error {
  override name = "LayoutRefusal";
}

/**
 * What a failed read or write of a vault file says to the user: the
 * vault-relative path and the cause in words, never the absolute path or the
 * raw `EPERM: …` text that Node puts in the message.
 */
export function fileFailureMessage(error: unknown, relative: string): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const cause =
    code === "EPERM" || code === "EACCES" ? "permission denied"
    : code === "EBUSY" ? "the file is in use by another program"
    : code === "ENOSPC" ? "the disk is full"
    : code === "EROFS" ? "the drive is read-only"
    : "the file could not be written";
  return `Could not write ${relative}: ${cause}`;
}

/** One written entry: the checked options, then the unknown ones as given. */
export type CheckedWidget = WidgetEntry & Record<string, unknown>;

function isScalar(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

/**
 * Checks a `widgets:` list sent by the app and returns it as it will be
 * written: each entry's known options first, in a fixed order, then any
 * option this Service does not know, kept as given so a newer widget's
 * settings are not lost by an older editor.
 *
 * `realm` is the Realm's folder. Each `source` goes through
 * {@link resolveRealmSource}, the same test `GET /api/cards` applies, so a
 * Layout can never save a source the widget would then refuse.
 *
 * Rejects with an `Error` whose message is the reason, meant for the user.
 */
export async function validateWidgets(
  vault: string,
  realm: string,
  widgets: unknown,
): Promise<CheckedWidget[]> {
  if (!Array.isArray(widgets)) throw new Error("widgets must be a list");
  const keys = new Set<string>();
  const checked: CheckedWidget[] = [];
  for (const [index, entry] of widgets.entries()) {
    const where = `Widget ${index + 1}`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`${where} must be a map of options`);
    }
    const options = entry as Record<string, unknown>;
    const { id, key, title, open, span, source } = options;
    if (typeof id !== "string" || id.trim() === "") throw new Error(`${where} needs an id`);
    const named = `${where} (${id})`;

    for (const [option, value] of [["id", id], ["key", key], ["title", title]] as const) {
      if (value === undefined) continue;
      if (typeof value !== "string" || value.trim() === "" || renderScalarString(value) === undefined) {
        throw new Error(`${named}: ${option} must be text on one line`);
      }
    }
    if (open !== undefined && typeof open !== "boolean") {
      throw new Error(`${named}: open must be true or false`);
    }
    if (span !== undefined && !WIDGET_SPANS.includes(span as WidgetSpan)) {
      throw new Error(`${named}: "${String(span)}" is not a span; use ${WIDGET_SPANS.join(", ")}`);
    }
    if (source !== undefined) {
      if (typeof source !== "string") throw new Error(`${named}: source must be a path`);
      await resolveRealmSource(vault, realm, source).catch((error: unknown) => {
        throw new Error(`${named}: ${error instanceof Error ? error.message : "invalid source"}`);
      });
    }

    // Two instances under one key would share their collapse state and
    // their React identity, so the second one is refused, not renamed.
    const instance = typeof key === "string" ? key : id;
    if (keys.has(instance)) {
      throw new Error(`Two widgets share the key "${instance}"; give one of them its own key`);
    }
    keys.add(instance);

    const unknown = Object.entries(options).filter(
      ([option]) => !(KNOWN_OPTIONS as readonly string[]).includes(option),
    );
    for (const [option, value] of unknown) {
      if (!OPTION_NAME.test(option)) throw new Error(`${named}: "${option}" cannot be an option name`);
      // Only what the frontmatter subset reads back as written: a nested map
      // or list, or an empty map, would come back as something else.
      if (!isScalar(value) && !(Array.isArray(value) && value.every(isScalar))) {
        throw new Error(`${named}: ${option} must be a single value or a flat list of values`);
      }
    }
    const known = KNOWN_OPTIONS.flatMap((option) =>
      options[option] === undefined ? [] : [[option, options[option]] as const],
    );
    checked.push(Object.fromEntries([...known, ...unknown]) as CheckedWidget);
  }

  // An unknown option may hold text the subset cannot write, such as text
  // spanning lines. Rendering here turns that into a reason, before the file
  // lock is even taken.
  try {
    renderFrontmatterEntry("widgets", checked);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "That Layout cannot be written");
  }
  return checked;
}

/** Whether a vault-relative path lies under the Realm folder `realm`. */
function insideRealm(value: string, realm: string): boolean {
  return value.startsWith(`${realm}/`) && value.length > realm.length + 1;
}

/**
 * What a widget `source` names, as the index spells paths: a note path, or a
 * folder with its trailing `/`. A source written without its `/` that names
 * a folder is that folder, because `Studying/Biology` plainly means it.
 *
 * The source must be spelled plainly inside `realm` (no `.`, `..` or hidden
 * segment) and name a note or a folder that exists on disk. A folder with no
 * notes in it yet counts: a Layout may point at a course folder before its
 * first lecture. Rejects with the reason, meant for the user.
 */
export async function resolveRealmSource(vault: string, realm: string, source: string): Promise<string> {
  const outside = new Error(`source "${source}" must lie inside ${realm}/`);
  const segments = source.replace(/\/$/, "").split("/");
  const plain = segments.every(
    (segment) => segment !== "" && segment === segment.trim() && !segment.startsWith(".") && !segment.includes("\\"),
  );
  if (!plain || !insideRealm(source, realm)) throw outside;

  const missing = new Error(`source "${source}" names no note or folder in ${realm}`);
  const resolved = await resolveVaultEntry(vault, segments.join("/"), "entry").catch(() => {
    throw outside;
  });
  // The guard reports the filesystem's own spelling, after links; a link
  // inside the Realm that leads elsewhere is still outside it.
  if (!insideRealm(resolved.relative, realm)) throw outside;
  const entry = await stat(resolved.absolute).catch(() => undefined);
  if (entry?.isDirectory()) return `${resolved.relative}/`;
  if (entry?.isFile() && !source.endsWith("/") && resolved.relative.endsWith(".md")) return resolved.relative;
  throw missing;
}

/**
 * Every folder inside the Realm folder `realm`, as a widget `source` spells
 * one (vault-relative, trailing `/`), sorted. Empty folders count: a Layout
 * may point at a course folder before its first note, and the app's file
 * list cannot show such a folder because it lists only notes. Hidden folders
 * and links are left out, as {@link resolveRealmSource} would refuse them or
 * follow them out of the Realm.
 *
 * `realm` must be one plain folder name that exists in the vault; anything
 * else rejects with the reason, meant for the user.
 */
export async function listRealmFolders(vault: string, realm: string): Promise<string[]> {
  const refused = new LayoutRefusal(`No Realm called "${realm}"`);
  if (realm === "" || realm !== realm.trim() || realm.startsWith(".") || /[\\/]/.test(realm)) throw refused;
  const resolved = await resolveVaultEntry(vault, realm, "entry").catch(() => {
    throw refused;
  });
  // The guard reports the filesystem's own spelling, after links: a Realm
  // folder that is a link to somewhere else is not listed.
  if (resolved.relative !== realm) throw refused;
  const folder = await stat(resolved.absolute).catch(() => undefined);
  if (!folder?.isDirectory()) throw refused;

  // A Dirent for a link is not a directory, and Bun reports a Windows
  // junction as a link, so links are skipped by `isDirectory()` alone. That
  // is a runtime detail, so each folder is also resolved: one whose real
  // path leaves the Realm, or that was already walked (a loop), is skipped.
  const root = await realpath(resolved.absolute);
  const visited = new Set<string>([root]);
  const folders: string[] = [];
  const walk = async (absolute: string, relative: string): Promise<void> => {
    const entries = await readdir(absolute, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const real = await realpath(path.join(absolute, entry.name)).catch(() => undefined);
      if (real === undefined || visited.has(real) || !real.startsWith(`${root}${path.sep}`)) continue;
      visited.add(real);
      const child = `${relative}/${entry.name}`;
      folders.push(`${child}/`);
      await walk(real, child);
    }
  };
  await walk(root, realm);
  return folders.sort();
}

/**
 * One `source:` key: the prefix up to the value, the value (single-quoted,
 * double-quoted or plain) and an optional trailing comment.
 */
const SOURCE_KEY = /^(source:[ \t]+)('(?:[^']|'')*'|"[^"\\]*"|.*?)((?:[ \t]+#.*)?[ \t]*)$/;

/** The text a scalar written in one of {@link SOURCE_KEY}'s forms stands for. */
function unquote(raw: string): string {
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  if (raw.startsWith('"')) return raw.slice(1, -1);
  return raw;
}

/**
 * Follows a rename or move of `from` to `to` (vault-relative, no trailing
 * slash) into the widget `source:` options of the `.realm.md` of `realm`. A
 * source naming the note, the folder (with or without its `/`) or anything
 * beneath it is rewritten; nothing else in the file changes, comments and
 * line endings included. The lines are edited in place rather than the
 * `widgets:` block re-rendered, so a hand-formatted Layout keeps its form.
 *
 * Only an entry's own `source:` moves, never one nested in another option.
 * A source whose target left the Realm is left as it was: it now names
 * nothing, so the widget reports it, rather than naming a path in another
 * Realm that every later Layout save would refuse.
 */
export function remapWidgetSources(
  content: string,
  realm: string,
  from: string,
  to: string,
): { content: string; count: number } {
  const bounds = locateFrontmatter(content);
  if (!bounds) return { content, count: 0 };
  const { bom, lines, closing } = bounds;
  const start = lines.findIndex((line, index) => index > 0 && index < closing && /^widgets\s*:/.test(line));
  if (start === -1) return { content, count: 0 };
  const end = frontmatterBlockEnd(lines, start, closing);

  // The list's own items are the `- ` lines at the first item's indent, and
  // an entry's own keys sit two columns in from its dash, or on the dash line.
  let itemIndent: number | undefined;
  let count = 0;
  const next = [...lines];
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index] ?? "";
    const ending = line.match(/\r?\n$/)?.[0] ?? "";
    const text = line.slice(0, line.length - ending.length);
    const indent = text.length - text.trimStart().length;
    const item = /^(\s*)(-\s+)/.exec(text);
    if (item && (itemIndent === undefined || indent === itemIndent)) itemIndent = indent;
    if (itemIndent === undefined) continue;
    const keyAt =
      item && indent === itemIndent ? (item[1] ?? "").length + (item[2] ?? "").length : itemIndent + 2;
    if (!item || indent !== itemIndent) {
      if (indent !== keyAt) continue;
    }
    const match = SOURCE_KEY.exec(text.slice(keyAt));
    if (!match) continue;
    const [, prefix = "", raw = "", rest = ""] = match;
    const value = unquote(raw);
    const moved = remapPath(value, from, to);
    if (moved === value || !insideRealm(moved, realm)) continue;
    const rendered = renderScalarString(moved);
    if (rendered === undefined) continue;
    count += 1;
    next[index] = `${text.slice(0, keyAt)}${prefix}${rendered}${rest}${ending}`;
  }
  return count === 0 ? { content, count } : { content: bom + next.join(""), count };
}
