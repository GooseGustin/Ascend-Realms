import { WIDGET_SPANS, type WidgetSpan } from "@ascend/shared";
import { locateFrontmatter, renderFrontmatterEntry, renderScalarString } from "./frontmatter.js";

/**
 * A Realm's Layout: the `widgets:` list in its `.realm.md` (ADR-0035).
 *
 * Two jobs live here, both pure: checking a list the app wants to write, and
 * following a renamed note or folder into every widget `source:` that named
 * it. The file I/O, the lock and the reindex belong to the callers.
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
 * Checks a `widgets:` list sent by the app and returns it as it will be
 * written: each entry's known options first, in a fixed order, then any
 * option this Service does not know, kept as given so a newer widget's
 * settings are not lost by an older editor.
 *
 * `realm` is the Realm's folder. `sourceExists` says whether a `source` names
 * a note or a folder holding notes; it is the same test `GET /api/cards`
 * applies, so a Layout can never save a source the widget would then refuse.
 *
 * Throws an `Error` whose message is the reason, meant for the user.
 */
export function validateWidgets(
  realm: string,
  widgets: unknown,
  sourceExists: (source: string) => boolean,
): Array<Record<string, unknown>> {
  if (!Array.isArray(widgets)) throw new Error("widgets must be a list");
  const keys = new Set<string>();
  const checked = widgets.map((entry, index) => {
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
    if (source !== undefined) checkSource(realm, source, named, sourceExists);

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
    for (const [option] of unknown) {
      if (!OPTION_NAME.test(option)) throw new Error(`${named}: "${option}" cannot be an option name`);
    }
    const known = KNOWN_OPTIONS.flatMap((option) =>
      options[option] === undefined ? [] : [[option, options[option]] as const],
    );
    return Object.fromEntries([...known, ...unknown]);
  });

  // An unknown option may hold a value the subset cannot write, such as text
  // spanning lines. Rendering here turns that into a reason, before the file
  // lock is even taken.
  try {
    renderFrontmatterEntry("widgets", checked);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "That Layout cannot be written");
  }
  return checked;
}

/**
 * A `source` must be a vault-relative path under the Realm's own folder,
 * spelled plainly: no `.` or `..` segment, no hidden segment, no backslash.
 * A folder may carry its trailing `/` or not.
 */
function checkSource(
  realm: string,
  source: unknown,
  named: string,
  sourceExists: (source: string) => boolean,
): void {
  if (typeof source !== "string") throw new Error(`${named}: source must be a path`);
  const segments = source.replace(/\/$/, "").split("/");
  const plain = segments.every(
    (segment) => segment !== "" && segment === segment.trim() && !segment.startsWith(".") && !segment.includes("\\"),
  );
  if (!plain || segments.length < 2 || segments[0] !== realm) {
    throw new Error(`${named}: source "${source}" must lie inside ${realm}/`);
  }
  if (!sourceExists(source)) {
    throw new Error(`${named}: source "${source}" names no note or folder in ${realm}`);
  }
}

/** `value` with `from` replaced by `to` when it is `from` or lies beneath it. */
function remapPath(value: string, from: string, to: string): string {
  return value === from || value.startsWith(`${from}/`) ? `${to}${value.slice(from.length)}` : value;
}

/**
 * One `source:` line of a widget entry: the prefix up to the value, the value
 * (single-quoted, double-quoted or plain) and an optional trailing comment.
 */
const SOURCE_LINE = /^(\s*(?:-\s+)?source:[ \t]+)('(?:[^']|'')*'|"[^"\\]*"|.*?)((?:[ \t]+#.*)?[ \t]*)$/;

/** The text a scalar written in one of {@link SOURCE_LINE}'s forms stands for. */
function unquote(raw: string): string {
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  if (raw.startsWith('"')) return raw.slice(1, -1);
  return raw;
}

/**
 * Follows a rename or move of `from` to `to` (vault-relative, no trailing
 * slash) into a `.realm.md`'s widget `source:` options. A source naming the
 * note, the folder (with or without its `/`) or anything beneath it is
 * rewritten; nothing else in the file changes, comments and line endings
 * included. This edits the lines in place rather than re-rendering the
 * `widgets:` block, so a hand-formatted Layout keeps its formatting.
 */
export function remapWidgetSources(
  content: string,
  from: string,
  to: string,
): { content: string; count: number } {
  const bounds = locateFrontmatter(content);
  if (!bounds) return { content, count: 0 };
  const { bom, lines, closing } = bounds;
  let inWidgets = false;
  let count = 0;
  const next = lines.map((line, index) => {
    if (index === 0 || index >= closing) return line;
    const ending = line.match(/\r?\n$/)?.[0] ?? "";
    const text = line.slice(0, line.length - ending.length);
    // A non-blank line at column zero that is not a compact list item starts
    // the next top-level key, which is where `widgets:` ends.
    if (text.trim() !== "" && !/^\s/.test(text) && !text.startsWith("-")) {
      inWidgets = /^widgets\s*:/.test(text);
      return line;
    }
    if (!inWidgets) return line;
    const match = SOURCE_LINE.exec(text);
    if (!match) return line;
    const [, prefix = "", raw = "", rest = ""] = match;
    const value = unquote(raw);
    const moved = remapPath(value, from, to);
    if (moved === value) return line;
    const rendered = renderScalarString(moved);
    if (rendered === undefined) return line;
    count += 1;
    return `${prefix}${rendered}${rest}${ending}`;
  });
  return count === 0 ? { content, count } : { content: bom + next.join(""), count };
}
