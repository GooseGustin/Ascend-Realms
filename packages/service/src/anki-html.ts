/**
 * Anki field HTML to the one line of Markdown a Card line holds (#80).
 *
 * Anki fields are HTML; a Card is a single line of plain Markdown. So the
 * conversion keeps what Markdown can say (bold, italic, links, images, math,
 * a line break as `<br>`) and drops the rest, tags and styling alike, while
 * keeping the text inside them. It is a tokenizer, not an HTML parser: Anki
 * fields are fragments written by an editor, and a stray unclosed tag must
 * degrade to plain text rather than fail an import of thousands of notes.
 */

/** Maps an `<img src>` or `[sound:file]` name to the Markdown link target, or `undefined` when the file was not imported. */
export type MediaLinker = (name: string) => string | undefined;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  times: "×",
  deg: "°",
};

/** Decodes the entities Anki's editor writes: the common named ones and every numeric one. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1]?.toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

// Private-use characters stand in for what must survive tag stripping. The
// emphasis markers are paired up afterwards, so a stray one is dropped instead
// of leaving a lone `**` in the text; a hard break is a typed `<br>`, a soft
// one the edge of a block such as `</div>`.
const BOLD_OPEN = String.fromCharCode(0xe000);
const BOLD_CLOSE = String.fromCharCode(0xe001);
const ITALIC_OPEN = String.fromCharCode(0xe002);
const ITALIC_CLOSE = String.fromCharCode(0xe003);
const MATH_OPEN = String.fromCharCode(0xe004);
const MATH_CLOSE = String.fromCharCode(0xe005);
const SOFT = String.fromCharCode(0xe006);
const HARD = String.fromCharCode(0xe007);

const BLOCK_TAGS = new Set(["div", "p", "li", "ul", "ol", "tr", "table", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);
const DROPPED_CONTENT = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;

function attribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attributes);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? "") : undefined;
}

/** A link target worth keeping: web and mail links only, so a pasted `javascript:` link becomes plain text. */
function safeHref(value: string | undefined): string | undefined {
  const href = value?.trim();
  if (!href || !/^(?:https?:|mailto:)/i.test(href)) return undefined;
  return href.replace(/[\s()<>]/g, (character) => encodeURIComponent(character));
}

/** Moves whitespace out of a marker pair and drops a pair with nothing inside, as Markdown requires. */
function pairMarkers(text: string, open: string, close: string, marker: string): string {
  const pair = new RegExp(`${open}([^${open}${close}]*)${close}`, "g");
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(pair, (_whole, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed === "") return inner;
      const lead = /^\s*/.exec(inner)?.[0] ?? "";
      const tail = /\s*$/.exec(inner)?.[0] ?? "";
      return `${lead}${marker}${trimmed}${marker}${tail}`;
    });
  } while (current !== previous);
  return current.split(open).join("").split(close).join("");
}

/**
 * The text of one Anki field as Markdown on a single line.
 *
 * `\(...\)` and `\[...\]` math become `$...$` and `$$...$$`. `media` says
 * where an imported file lives; a name it does not know leaves no image or
 * link. `escape` marks text that will sit in a `front :: back` line, where a
 * spaced `::` or a leading `#` would be read as grammar instead of text.
 */
export function htmlToMarkdown(html: string, media: MediaLinker, escape = true): string {
  const maths: string[] = [];
  const lifted = html
    // Math is lifted out first: its source may hold `<`, `&` and `*` that the
    // passes below would otherwise rewrite.
    .replace(/\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g, (_whole, inline: string | undefined, display: string | undefined) => {
      const body = decodeEntities((inline ?? display ?? "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (body === "") return "";
      maths.push(inline !== undefined ? `$${body}$` : `$$${body}$$`);
      return `${MATH_OPEN}${maths.length - 1}${MATH_CLOSE}`;
    })
    .replace(/\[sound:([^\]]+)\]/g, (_whole, name: string) => {
      const shown = decodeEntities(name);
      const target = media(shown);
      return target ? `[${shown}](${target})` : "";
    });
  const source = lifted.replace(DROPPED_CONTENT, "").replace(/<!--[\s\S]*?-->/g, "");

  const hrefs: Array<string | undefined> = [];
  let out = "";
  let cursor = 0;
  for (const match of source.matchAll(TAG)) {
    out += source.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const closing = match[1] === "/";
    const name = (match[2] ?? "").toLowerCase();
    const attributes = match[3] ?? "";
    if (name === "br") out += HARD;
    else if (name === "b" || name === "strong") out += closing ? BOLD_CLOSE : BOLD_OPEN;
    else if (name === "i" || name === "em") out += closing ? ITALIC_CLOSE : ITALIC_OPEN;
    else if (name === "a") {
      if (!closing) {
        const href = safeHref(attribute(attributes, "href"));
        hrefs.push(href);
        if (href) out += "[";
      } else {
        const href = hrefs.pop();
        if (href) out += `](${href})`;
      }
    } else if (name === "img" && !closing) {
      const src = attribute(attributes, "src");
      const target = src === undefined ? undefined : media(src);
      if (target) out += `![](${target})`;
    } else if (BLOCK_TAGS.has(name)) out += SOFT;
  }
  out += source.slice(cursor);

  let text = decodeEntities(out);
  text = pairMarkers(text, BOLD_OPEN, BOLD_CLOSE, "**");
  text = pairMarkers(text, ITALIC_OPEN, ITALIC_CLOSE, "*");
  // Breaks: a run of whitespace and break markers becomes as many `<br>` as
  // the author typed, or one when only block edges (`</div>`) were there; at
  // either end of the field it is dropped.
  text = text
    .replace(/[\r\n\t  ]+/g, " ")
    .replace(new RegExp(`[ ${SOFT}${HARD}]+`, "g"), (run, offset: number, whole: string) => {
      const hard = [...run].filter((character) => character === HARD).length;
      const soft = run.includes(SOFT) ? 1 : 0;
      const count = Math.max(hard, soft);
      if (count === 0) return offset === 0 || offset + run.length === whole.length ? "" : " ";
      return offset === 0 || offset + run.length === whole.length ? "" : "<br>".repeat(count);
    })
    .trim();
  text = text.replace(new RegExp(`${MATH_OPEN}(\\d+)${MATH_CLOSE}`, "g"), (_whole, index: string) => maths[Number(index)] ?? "");
  if (!escape) return text;
  return text
    .replace(/(^|\s)(:{2,3})(?=\s|$)/g, "$1\\$2")
    .replace(/^(#{1,6}(?:\s|$)|`{3}|~{3}|-{3,}|={3,}|\*{3,}|[-+*]\s|\d+[.)]\s)/, "\\$1");
}
