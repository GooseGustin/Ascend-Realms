/**
 * Markdown to speech: what a note sounds like when read aloud (issue #111).
 *
 * The note is never rewritten. This turns its source into spoken sentences,
 * and keeps for every sentence the span of the source it came from, so the
 * editor can highlight the sentence being spoken. Syntax is never read out:
 * heading, list, quote and task markers, emphasis, highlights, footnote
 * markers, block ids and HTML tags are dropped; fenced code, math and bare
 * URLs are skipped; a link is spoken as its text only.
 *
 * It is a scanner rather than a Markdown parser, for the same reason the
 * highlight and footnote code is: the grammar knows none of the note's own
 * syntax (`==`, `[^1]`, `{{c1::…}}`, `^block`). It is pure, so it is tested
 * without a browser.
 */

/** One sentence to speak, and the source span it was read from. */
export interface SpeechSegment {
  /** What is said. */
  text: string;
  /** Source offset of the sentence's first spoken character. */
  from: number;
  /** Source offset just past its last spoken character. */
  to: number;
}

/** Which part of the source to read. Offsets are into the whole source. */
export interface SpeechRange {
  from?: number;
  to?: number;
}

/** A spoken character and the source offset it came from. */
interface Glyph {
  char: string;
  at: number;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const QUOTE = /^(?:\s*>)+\s?/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const BLOCK_ID = /\s\^[A-Za-z0-9-]+\s*$/;
const BARE_URL = /^(?:https?:\/\/|www\.)[^\s<>]+/i;
const LINK = /^\[([^\]]*)\]\(([^)]*)\)/;
const WIKILINK = /^\[\[([^\]]+)\]\]/;
const FOOTNOTE_MARKER = /^\[\^[^\]\s]+\]:?/;
const CLOZE = /^\{\{c\d+::([^}]*?)(?:::[^}]*)?\}\}/;
const HTML_TAG = /^<\/?[A-Za-z][^>]*>/;
const MATH = /^\$\$[^$]*\$\$|^\$[^$\s][^$]*\$/;

/** Leading and trailing punctuation a URL match should not swallow. */
function urlLength(match: string): number {
  return match.replace(/[.,;:!?)\]'"]+$/, "").length;
}

/** Appends the spoken characters of `line[start, end)`, which begins at source offset `base`. */
function scanInline(line: string, start: number, end: number, base: number, out: Glyph[]): void {
  let i = start;
  while (i < end) {
    const rest = line.slice(i, end);
    const ch = rest[0] as string;
    const at = base + i;

    if (ch === "\\" && rest.length > 1) {
      out.push({ char: rest[1] as string, at: at + 1 });
      i += 2;
      continue;
    }
    if (ch === "`") {
      const close = rest.indexOf("`", 1);
      if (close > 0) {
        // Inline code is spoken as its text, without the ticks.
        scanPlain(rest.slice(1, close), at + 1, out);
        i += close + 1;
        continue;
      }
    }
    if (ch === "!" && rest[1] === "[") {
      const image = LINK.exec(rest.slice(1));
      if (image) {
        i += 1 + image[0].length;
        continue;
      }
    }
    if (ch === "[") {
      const wiki = WIKILINK.exec(rest);
      if (wiki) {
        const inner = wiki[1] as string;
        const bar = inner.indexOf("|");
        const label = bar >= 0 ? inner.slice(bar + 1) : (inner.split("#")[0] as string);
        const offset = bar >= 0 ? 2 + bar + 1 : 2;
        scanPlain(label, at + offset, out);
        i += wiki[0].length;
        continue;
      }
      const note = FOOTNOTE_MARKER.exec(rest);
      if (note) {
        i += note[0].length;
        continue;
      }
      const link = LINK.exec(rest);
      if (link) {
        // The target is never spoken, only the words a reader would see.
        const text = link[1] as string;
        const bare = BARE_URL.exec(text);
        if (!bare) scanInline(line, i + 1, i + 1 + text.length, base, out);
        i += link[0].length;
        continue;
      }
    }
    if (ch === "{") {
      const cloze = CLOZE.exec(rest);
      if (cloze) {
        scanPlain(cloze[1] as string, at + rest.indexOf("::") + 2, out);
        i += cloze[0].length;
        continue;
      }
    }
    if (ch === "<") {
      const tag = HTML_TAG.exec(rest);
      if (tag) {
        i += tag[0].length;
        continue;
      }
    }
    if (ch === "$") {
      const math = MATH.exec(rest);
      if (math) {
        i += math[0].length;
        continue;
      }
    }
    if (ch === "h" || ch === "H" || ch === "w" || ch === "W") {
      const previous = i > 0 ? (line[i - 1] as string) : " ";
      const url = /[\s(]/.test(previous) ? BARE_URL.exec(rest) : null;
      if (url) {
        i += urlLength(url[0]);
        continue;
      }
    }
    if (rest.startsWith("==") || rest.startsWith("**") || rest.startsWith("__") || rest.startsWith("~~")) {
      i += 2;
      continue;
    }
    if (ch === "*") {
      i += 1;
      continue;
    }
    if (ch === "_") {
      // Only an emphasis underscore: `snake_case` keeps its own.
      const before = i > 0 ? (line[i - 1] as string) : " ";
      const after = rest[1] ?? " ";
      if (/\w/.test(before) && /\w/.test(after)) out.push({ char: ch, at });
      i += 1;
      continue;
    }
    if (ch === "|") {
      // A table cell boundary reads as a pause.
      out.push({ char: ",", at });
      i += 1;
      continue;
    }
    out.push({ char: ch, at });
    i += 1;
  }
}

/** Appends `text` as it is, with its offsets, passing it through the inline scan. */
function scanPlain(text: string, base: number, out: Glyph[]): void {
  scanInline(text, 0, text.length, base, out);
}

/** The spoken stream of the whole source, with `\n` where a sentence must end. */
function glyphsOf(source: string): Glyph[] {
  const out: Glyph[] = [];
  const lines = source.split("\n");
  let offset = 0;
  let fence: string | null = null;
  let inFrontmatter = false;
  let previousProse = false;

  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n] as string;
    const lineStart = offset;
    offset += raw.length + 1;
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

    const breakHere = () => {
      if (out.length > 0 && out[out.length - 1]?.char !== "\n") {
        out.push({ char: "\n", at: lineStart });
      }
    };

    // Front matter needs its closing rule; a lone `---` on the first line is just a rule.
    if (n === 0 && line.trim() === "---" && lines.slice(1).some((later) => later.trim() === "---")) {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === "---" || line.trim() === "...") inFrontmatter = false;
      continue;
    }
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      if (fenceMatch && (fenceMatch[1] as string)[0] === fence[0] && (fenceMatch[1] as string).length >= fence.length) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1] as string;
      breakHere();
      previousProse = false;
      continue;
    }
    if (line.trim() === "" || RULE.test(line) || TABLE_RULE.test(line)) {
      breakHere();
      previousProse = false;
      continue;
    }

    let body = line;
    let consumed = 0;
    let block = false;
    const quote = QUOTE.exec(body);
    if (quote) {
      consumed += quote[0].length;
      body = body.slice(quote[0].length);
    }
    const heading = HEADING.exec(body);
    const list = heading ? null : LIST_MARKER.exec(body);
    const prefix = heading ?? list;
    if (prefix) {
      consumed += prefix[0].length;
      body = body.slice(prefix[0].length);
      block = true;
    }
    if (body.trimStart().startsWith("|")) {
      // The outer pipes of a row are its edges, not pauses.
      const lead = body.length - body.trimStart().length + 1;
      consumed += lead;
      body = body.slice(lead).replace(/\|\s*$/, "");
      block = true;
    }
    if (/^\[\^[^\]\s]+\]:/.test(body)) block = true;
    const id = BLOCK_ID.exec(body);
    if (id) body = body.slice(0, id.index);

    if (block || !previousProse) breakHere();
    else if (out.length > 0 && out[out.length - 1]?.char !== "\n") out.push({ char: " ", at: lineStart });
    scanInline(body.replace(/\s+$/, ""), 0, body.replace(/\s+$/, "").length, lineStart + consumed, out);
    // A heading, list item or table row is a unit of its own; a paragraph
    // line joins the next, so a wrapped sentence is not read in two halves.
    previousProse = !block;
    if (block) breakHere();
  }
  return out;
}

const SENTENCE_END = /[.!?…]/;

/**
 * The sentences of `source` to read, in order. `range` limits them to the
 * characters inside it: a sentence the range starts or ends inside is cut at
 * the range's edge.
 */
export function toSpeechSegments(source: string, range: SpeechRange = {}): SpeechSegment[] {
  const lo = range.from ?? 0;
  const hi = range.to ?? source.length;
  const glyphs = glyphsOf(source).filter((glyph) => glyph.char === "\n" || (glyph.at >= lo && glyph.at < hi));
  const segments: SpeechSegment[] = [];
  let run: Glyph[] = [];

  const flush = () => {
    const first = run.findIndex((glyph) => /\S/.test(glyph.char));
    if (first >= 0) {
      let last = run.length - 1;
      while (last > first && /\s/.test((run[last] as Glyph).char)) last -= 1;
      const slice = run.slice(first, last + 1);
      const text = slice.map((glyph) => glyph.char).join("").replace(/\s+/g, " ").replace(/ ,/g, ",");
      // A run of punctuation alone is nothing to say.
      if (/[\p{L}\p{N}]/u.test(text)) {
        segments.push({
          text,
          from: (slice[0] as Glyph).at,
          to: (slice[slice.length - 1] as Glyph).at + 1,
        });
      }
    }
    run = [];
  };

  for (let i = 0; i < glyphs.length; i++) {
    const glyph = glyphs[i] as Glyph;
    if (glyph.char === "\n") {
      flush();
      continue;
    }
    run.push(glyph);
    if (SENTENCE_END.test(glyph.char)) {
      // A full stop ends a sentence only before a space: `3.14` and `e.g.x` stay whole.
      const next = glyphs[i + 1];
      if (!next || next.char === "\n" || /\s/.test(next.char)) flush();
    }
  }
  flush();
  return segments;
}
