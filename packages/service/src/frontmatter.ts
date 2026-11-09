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
    const keyed = inline ? splitKey(inline) : undefined;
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

export function parseFrontmatter(content: string): ParsedNote {
  const normalised = content.replace(/\r\n?/g, "\n");
  const all = normalised.split("\n");
  if (all[0]?.trim() !== DELIMITER) return { frontmatter: {}, body: content };

  const closing = all.findIndex((line, index) => index > 0 && line.trim() === DELIMITER);
  if (closing === -1) return { frontmatter: {}, body: content };

  const lines: Line[] = all
    .slice(1, closing)
    .map((raw) => ({ indent: raw.length - raw.trimStart().length, text: raw.trim() }))
    .filter((line) => line.text !== "" && !line.text.startsWith("#"));

  const [frontmatter] = lines.length ? parseMapping(lines, 0, lines[0]?.indent ?? 0) : [{}];
  return { frontmatter, body: all.slice(closing + 1).join("\n") };
}
