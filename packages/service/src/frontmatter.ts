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
    return inner === "" ? [] : inner.split(",").map((item) => parseScalar(item));
  }

  const quoted = value.match(/^"(.*)"$|^'(.*)'$/);
  if (quoted) return quoted[1] ?? quoted[2] ?? "";

  // A trailing comment is only a comment when something separates it from the
  // value; `#project` is a tag, not the start of one.
  return value.replace(/\s+#.*$/, "").trim();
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

  if (first.text.startsWith("- ") || first.text === "-") {
    return parseSequence(lines, start, first.indent);
  }
  return parseMapping(lines, start, first.indent);
}

function parseSequence(lines: Line[], start: number, indent: number): [unknown[], number] {
  const items: unknown[] = [];
  let index = start;

  while (index < lines.length) {
    const line = lines[index];
    if (!line || line.indent !== indent || !(line.text === "-" || line.text.startsWith("- ")))
      break;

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
    if (!line || line.indent !== indent || line.text.startsWith("- ")) break;

    const keyed = splitKey(line.text);
    if (!keyed) break;
    index += 1;

    if (keyed.rest !== "") {
      map[keyed.key] = parseScalar(keyed.rest);
      continue;
    }

    const [value, next] = parseValue(lines, index, indent + 1);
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

/**
 * Replaces one top-level key's block in a note's frontmatter, leaving every
 * other line — other keys, comments, the body — exactly as it was. A key the
 * note does not have yet is added at the end of its frontmatter, and a note
 * without frontmatter gains some. Line endings come back as `\n`.
 */
export function replaceFrontmatterEntry(content: string, key: string, value: unknown): string {
  const normalised = content.replace(/\r\n?/g, "\n");
  const lines = normalised.split("\n");
  const block = renderFrontmatterEntry(key, value);
  const closing =
    lines[0]?.trim() === DELIMITER
      ? lines.findIndex((line, index) => index > 0 && line.trim() === DELIMITER)
      : -1;
  if (closing === -1) {
    const body = normalised.replace(/^\n+/, "");
    return [DELIMITER, ...block, DELIMITER, ""].join("\n") + (body ? `\n${body}` : "");
  }

  const isTopLevel = (line: string) => line.trim() !== "" && line === line.trimStart();
  const start = lines.findIndex(
    (line, index) =>
      index > 0 && index < closing && isTopLevel(line) && splitKey(line.trim())?.key === key,
  );
  if (start === -1) {
    return [...lines.slice(0, closing), ...block, ...lines.slice(closing)].join("\n");
  }
  let end = start + 1;
  while (end < closing && !isTopLevel(lines[end] ?? "")) end += 1;
  // Blank lines between this block and the next key stay where they were.
  while (end > start + 1 && (lines[end - 1] ?? "").trim() === "") end -= 1;
  return [...lines.slice(0, start), ...block, ...lines.slice(end)].join("\n");
}
