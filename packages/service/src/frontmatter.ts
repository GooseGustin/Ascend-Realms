/**
 * A small YAML subset, enough for the frontmatter the design actually uses:
 * `.realm.md`'s nested `view:` map and `widgets:` list of maps, `Core/Presets.md`'s
 * list of Presets, and the scalars every Note carries.
 *
 * It is deliberately not a YAML implementation. Anchors, multi-line scalars,
 * flow maps and tags are not supported and are read as plain strings. If the
 * vault ever needs those, that is the moment to take a real parser as a
 * dependency rather than to grow this one.
 */

export interface ParsedNote {
  frontmatter: Record<string, unknown>;
  body: string;
}

interface Line {
  indent: number;
  text: string;
}

const DELIMITER = "---";

function parseScalar(raw: string): unknown {
  const value = raw.trim();
  if (value === "") return null;
  if (value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^-?\d*\.\d+$/.test(value)) return Number.parseFloat(value);

  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    return inner === "" ? [] : splitFlowItems(inner).map((item) => parseScalar(item));
  }

  const quoted = value.match(/^"(.*)"$|^'(.*)'$/);
  if (quoted) return quoted[1] ?? quoted[2] ?? "";

  // A trailing comment is only a comment when something separates it from the
  // value; `#project` is a tag, not the start of one.
  return value.replace(/\s+#.*$/, "").trim();
}

/**
 * Splits the inside of a flow list at its commas, except commas inside a
 * quoted item: `["a, b", c]` is two items, and a plain split made it three.
 *
 * A quote opens a quoted item only as the item's first character, as in
 * YAML. An apostrophe inside a plain item (`[don't, todo]`) is just a letter;
 * taking it for an opening quote swallowed every comma after it.
 */
function splitFlowItems(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (const char of inner) {
    if (quote) {
      if (char === quote) quote = undefined;
    } else if ((char === '"' || char === "'") && current.trim() === "") {
      quote = char;
    } else if (char === ",") {
      items.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  items.push(current);
  return items;
}

function isSequenceItem(text: string): boolean {
  return text === "-" || text.startsWith("- ");
}

function splitKey(text: string): { key: string; rest: string } | undefined {
  const match = text.match(/^([^:\s][^:]*):(?:\s+(.*))?$/);
  if (!match || match[1] === undefined) return undefined;
  return { key: match[1].trim(), rest: (match[2] ?? "").trim() };
}

function parseValue(lines: Line[], start: number, indent: number): [unknown, number] {
  if (start >= lines.length) return [null, start];
  const first = lines[start];
  if (!first || first.indent < indent) return [null, start];

  if (isSequenceItem(first.text)) {
    return parseSequence(lines, start, first.indent);
  }
  return parseMapping(lines, start, first.indent);
}

function parseSequence(lines: Line[], start: number, indent: number): [unknown[], number] {
  const items: unknown[] = [];
  let index = start;

  while (index < lines.length) {
    const line = lines[index];
    if (!line || line.indent !== indent || !isSequenceItem(line.text)) break;

    const inline = line.text === "-" ? "" : line.text.slice(2).trim();
    index += 1;

    // `- key: value` opens a map whose remaining keys are indented further, and
    // which by YAML convention sits two columns in from the dash.
    // A quoted item is a string even when it holds a colon: `- "a: b"` is not
    // a map, and the writer below quotes exactly those strings.
    const keyed = inline && !/^["']/.test(inline) ? splitKey(inline) : undefined;
    if (keyed) {
      const entry: Record<string, unknown> = {};
      if (keyed.rest === "") {
        const [nested, next] = parseValue(lines, index, indent + 1);
        entry[keyed.key] = nested;
        index = next;
      } else {
        entry[keyed.key] = parseScalar(keyed.rest);
      }
      const [rest, next] = parseMapping(lines, index, indent + 2);
      index = next;
      items.push({ ...entry, ...rest });
      continue;
    }

    if (inline === "") {
      const [nested, next] = parseValue(lines, index, indent + 1);
      items.push(nested);
      index = next;
      continue;
    }

    items.push(parseScalar(inline));
  }

  return [items, index];
}

function parseMapping(
  lines: Line[],
  start: number,
  indent: number,
): [Record<string, unknown>, number] {
  const map: Record<string, unknown> = {};
  let index = start;

  while (index < lines.length) {
    const line = lines[index];
    if (!line || line.indent !== indent || isSequenceItem(line.text)) break;

    const keyed = splitKey(line.text);
    if (!keyed) break;
    index += 1;

    if (keyed.rest !== "") {
      map[keyed.key] = parseScalar(keyed.rest);
      continue;
    }

    // A compact list sits at its key's own indent (`tags:` then `- a`), which
    // is how Obsidian and most YAML emitters write one. Read as a nested value
    // it found nothing deeper, ended the map, and every key after it was lost.
    const following = lines[index];
    const [value, next] =
      following && following.indent === indent && isSequenceItem(following.text)
        ? parseSequence(lines, index, indent)
        : parseValue(lines, index, indent + 1);
    map[keyed.key] = value;
    index = next;
  }

  return [map, index];
}

/** Where a note's frontmatter block sits, as `locateFrontmatter` finds it. */
export interface FrontmatterBounds {
  /** `"﻿"` when the file opens with a byte-order mark, else `""`. */
  bom: string;
  /**
   * The text after the mark, split into lines that keep their own
   * terminators, so joining them gives it back byte for byte, CRLF and all.
   */
  lines: string[];
  /** Index in `lines` of the closing `---`; the opening one is always line 0. */
  closing: number;
}

/**
 * Finds the frontmatter block the one way every reader and writer must agree
 * on. A block opens on the first line and closes at the next line that is
 * `---`, whatever the line ending, and a leading byte-order mark is not part
 * of the first line. Notes saved by Windows editors carry both; a writer that
 * missed them once took a real block for body text and prepended a second
 * one. Returns `undefined` when the note has no complete block.
 */
export function locateFrontmatter(content: string): FrontmatterBounds | undefined {
  const bom = content.startsWith("﻿") ? "﻿" : "";
  const lines = content.slice(bom.length).split(/(?<=\n)/);
  if (lines[0]?.trim() !== DELIMITER) return undefined;
  const closing = lines.findIndex((line, index) => index > 0 && line.trim() === DELIMITER);
  return closing === -1 ? undefined : { bom, lines, closing };
}

export function parseFrontmatter(content: string): ParsedNote {
  const bounds = locateFrontmatter(content.replace(/\r\n?/g, "\n"));
  if (!bounds) return { frontmatter: {}, body: content };
  const { lines: all, closing } = bounds;

  const lines: Line[] = all
    .slice(1, closing)
    .map((raw) => raw.replace(/\n$/, ""))
    .map((raw) => ({ indent: raw.length - raw.trimStart().length, text: raw.trim() }))
    .filter((line) => line.text !== "" && !line.text.startsWith("#"));

  const [frontmatter] = lines.length ? parseMapping(lines, 0, lines[0]?.indent ?? 0) : [{}];
  return { frontmatter, body: all.slice(closing + 1).join("") };
}

/**
 * A note's tags as its frontmatter gives them, in the shapes Obsidian accepts:
 * a list, or one string separated by commas or spaces. A leading `#` is
 * dropped, as are empties and repeats, so the list is safe to key a view by.
 * The key is found whatever its case, as Obsidian finds it (`Tags:`).
 */
export function readTags(frontmatter: Record<string, unknown>): string[] {
  const key = tagsKey(frontmatter);
  const raw = key === undefined ? undefined : frontmatter[key];
  const items: unknown[] = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,\s]+/) : [];
  const tags: string[] = [];
  for (const item of items) {
    if (item === null || item === undefined || typeof item === "object") continue;
    const tag = String(item).trim().replace(/^#+/, "");
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/**
 * The frontmatter's own spelling of its tags key, whatever its case, or
 * `undefined` when it has none. A rewrite must reuse it: writing `tags`
 * beside an existing `Tags` gave the note two tag keys.
 */
export function tagsKey(frontmatter: Record<string, unknown>): string | undefined {
  return Object.keys(frontmatter).find((key) => key.toLowerCase() === "tags");
}

// ------------------------------------------------------------------ writing

/**
 * Whether a string survives a round trip through this subset unquoted: it
 * must not read back as a number, a boolean, null or a list, must not open
 * with a character YAML reserves, and must carry no colon or hash a reader
 * could take for a key or a comment.
 */
function isPlain(value: string): boolean {
  if (value === "" || value !== value.trim()) return false;
  if (parseScalar(value) !== value) return false;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return false;
  return !/[:#]/.test(value);
}

/**
 * How a string is written: plain when it can be, otherwise single-quoted —
 * YAML's literal form, with no backslash escapes for Obsidian to read
 * differently — or double-quoted when it holds an apostrophe. Returns
 * `undefined` for a string this subset cannot carry: one spanning lines, or
 * one needing both quote kinds, which only an escape could express and this
 * parser does not unescape.
 */
export function renderScalarString(value: string): string | undefined {
  if (/[\r\n]/.test(value)) return undefined;
  if (isPlain(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"') && !value.includes("\\")) return `"${value}"`;
  return undefined;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderScalar(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const text = String(value);
  const rendered = renderScalarString(text);
  if (rendered === undefined) throw new Error(`Cannot write ${JSON.stringify(text)} as frontmatter`);
  return rendered;
}

function renderItems(items: unknown[], indent: number): string[] {
  const pad = " ".repeat(indent);
  const lines: string[] = [];
  for (const item of items) {
    if (isMap(item) && Object.keys(item).length > 0) {
      // `- key: value`, the remaining keys two columns in from the dash, which
      // is where parseSequence looks for them.
      const body = Object.entries(item).flatMap(([key, value]) => renderEntry(key, value, indent + 2));
      const [first = "", ...rest] = body;
      lines.push(`${pad}- ${first.slice(indent + 2)}`, ...rest);
    } else if (Array.isArray(item) && item.length > 0) {
      lines.push(`${pad}-`, ...renderItems(item, indent + 2));
    } else if (Array.isArray(item)) {
      lines.push(`${pad}- []`);
    } else {
      lines.push(`${pad}- ${renderScalar(item)}`);
    }
  }
  return lines;
}

function renderEntry(key: string, value: unknown, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (value === undefined) return [];
  if (Array.isArray(value)) {
    return value.length === 0 ? [`${pad}${key}: []`] : [`${pad}${key}:`, ...renderItems(value, indent + 2)];
  }
  if (isMap(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return [`${pad}${key}:`];
    return [`${pad}${key}:`, ...entries.flatMap(([child, nested]) => renderEntry(child, nested, indent + 2))];
  }
  return [`${pad}${key}: ${renderScalar(value)}`];
}

/**
 * Writes one top-level frontmatter key in the shape {@link parseFrontmatter}
 * reads back: block lists, maps nested two columns at a time, lists of maps
 * as `- key: value`, and scalars quoted only when they must be. The output is
 * ordinary YAML, so Obsidian reads the same values. An `undefined` value
 * writes nothing; a string the subset cannot carry throws.
 */
export function renderFrontmatterEntry(key: string, value: unknown): string[] {
  return renderEntry(key, value, 0);
}

/** A line's text without its terminator. */
function stripEol(line: string): string {
  return line.replace(/\r?\n$/, "");
}

/**
 * Whether a frontmatter line starts a top-level entry: written at column
 * zero, and neither blank nor a list item. A compact list's `- item` lines
 * sit at column zero too, but they belong to the key above them; taking them
 * for entries left the old items behind after a rewrite, duplicated.
 */
function startsTopLevel(line: string): boolean {
  const text = stripEol(line);
  return text.trim() !== "" && text === text.trimStart() && !isSequenceItem(text.trimEnd());
}

/**
 * Replaces one top-level key's block in a note's frontmatter, and touches
 * nothing else: every other key, comment, blank line and the body come back
 * byte for byte, BOM and line endings included, so a config rewritten by the
 * Service diffs as the one key that changed. The key's own lines take the
 * block's line ending.
 *
 * A key the note does not have yet is added at the end of its frontmatter,
 * and a note without frontmatter gains a block. An `undefined` value removes
 * the key, and a block left with nothing in it goes too, so a note that lost
 * its only key reads as one that never had it.
 */
export function replaceFrontmatterEntry(content: string, key: string, value: unknown): string {
  const block = renderFrontmatterEntry(key, value);
  const bounds = locateFrontmatter(content);
  if (!bounds) {
    if (block.length === 0) return content;
    const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
    const rest = content.slice(bom.length);
    const eol = rest.includes("\r\n") ? "\r\n" : "\n";
    const body = rest.replace(/^(?:\r?\n)+/, "");
    return bom + [DELIMITER, ...block, DELIMITER, ""].join(eol) + (body ? eol + body : "");
  }

  const { bom, lines, closing } = bounds;
  const eol = lines[0]?.endsWith("\r\n") ? "\r\n" : "\n";
  const rendered = block.map((line) => line + eol);
  const start = lines.findIndex(
    (line, index) =>
      index > 0 &&
      index < closing &&
      startsTopLevel(line) &&
      splitKey(stripEol(line).trim())?.key === key,
  );

  let next: string[];
  let closingAt: number;
  if (start === -1) {
    if (rendered.length === 0) return content;
    next = [...lines.slice(0, closing), ...rendered, ...lines.slice(closing)];
    closingAt = closing + rendered.length;
  } else {
    const end = frontmatterBlockEnd(lines, start, closing);
    // Blank lines between this block and the next key stay where they were.
    let keep = end;
    while (keep > start + 1 && stripEol(lines[keep - 1] ?? "").trim() === "") keep -= 1;
    next = [...lines.slice(0, start), ...rendered, ...lines.slice(keep)];
    closingAt = closing - (keep - start) + rendered.length;
  }

  if (next.slice(1, closingAt).every((line) => line.trim() === "")) {
    return bom + next.slice(closingAt + 1).join("");
  }
  return bom + next.join("");
}

/**
 * Whether a line is a comment written at column zero. The parser skips
 * comments wherever they sit, so one at column zero may still lie inside a
 * block; {@link frontmatterBlockEnd} decides which.
 */
function isTopLevelComment(line: string): boolean {
  return stripEol(line).startsWith("#");
}

/**
 * Where the top-level entry starting at `start` ends: the index of the first
 * line after it, at most `closing`. A column-zero comment belongs to the
 * entry when more of the entry (an indented line or a list item) follows it;
 * otherwise it, and any comments after it, belong to the next key. Taking
 * every such comment for the next key once cut a `widgets:` list short, so a
 * rewrite left the items below the comment behind.
 */
export function frontmatterBlockEnd(lines: readonly string[], start: number, closing: number): number {
  let end = start + 1;
  while (end < closing) {
    const line = lines[end] ?? "";
    if (!startsTopLevel(line)) {
      end += 1;
      continue;
    }
    if (!isTopLevelComment(line)) break;
    let ahead = end + 1;
    while (ahead < closing) {
      const text = stripEol(lines[ahead] ?? "");
      if (text.trim() !== "" && !isTopLevelComment(text)) break;
      ahead += 1;
    }
    if (ahead >= closing || startsTopLevel(lines[ahead] ?? "")) break;
    end = ahead;
  }
  return end;
}
