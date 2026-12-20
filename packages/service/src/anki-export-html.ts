/**
 * The Markdown of one Card field to the HTML Anki stores (#81).
 *
 * The reverse of `anki-html.ts`. A Card field is a single line of Markdown, so
 * this is an inline converter, not a Markdown parser: code spans, math,
 * embedded images, links, emphasis and `<br>`. Anything it does not know is
 * left as escaped text, never dropped, so an export cannot lose words.
 *
 * Tokens that must not be touched by later passes (code, math, images, links,
 * escapes) are lifted out into private-use placeholders, the rest is escaped
 * and given its emphasis, and the tokens are put back at the end.
 */

/** Maps an embed's target to the media file name Anki will look up, or `undefined` when it is not an image that was found. */
export type ExportMediaLinker = (reference: string) => string | undefined;

const OPEN = String.fromCharCode(0xe100);
const CLOSE = String.fromCharCode(0xe101);

const WIKI_EMBED = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const MD_EMBED = /!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]*)(?:\s+"[^"]*")?\s*\)/g;

/** The `<img>` targets a field names, so the exporter can read those files before converting. */
export function imageReferences(markdown: string): string[] {
  const found: string[] = [];
  for (const match of markdown.matchAll(WIKI_EMBED)) if (match[1]) found.push(match[1].trim());
  for (const match of markdown.matchAll(MD_EMBED)) if (match[2]) found.push(match[2].replace(/^<|>$/g, ""));
  return found;
}

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text: string): string => escapeHtml(text).replace(/"/g, "&quot;");

/**
 * One field of Markdown as Anki HTML.
 *
 * `$...$` becomes `\(...\)` and `$$...$$` `\[...\]`; `^blockid` and footnote
 * markers `[^cN]` are removed; a `\` before punctuation is the escape the
 * importer writes (`\::`), so it is dropped and the character kept. A cloze,
 * `{{c1::answer::hint}}`, is already Anki's own syntax and passes through.
 */
export function markdownToAnkiHtml(markdown: string, media: ExportMediaLinker): string {
  const tokens: string[] = [];
  const lift = (html: string): string => {
    tokens.push(html);
    return `${OPEN}${tokens.length - 1}${CLOSE}`;
  };
  let text = markdown.replace(new RegExp(`[${OPEN}${CLOSE}]`, "g"), "");

  // Code first, so nothing inside it is read as anything else.
  text = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_whole, _ticks: string, code: string) =>
    lift(`<code>${escapeHtml(code.trim())}</code>`),
  );
  // Display math before inline math. The inline rule is Pandoc's, so prices
  // such as "$5 and $6" stay text: no space inside the signs, no digit after the close.
  const math = (body: string, open: string, close: string): string => lift(`\\${open}${escapeHtml(body)}\\${close}`);
  text = text.replace(/\$\$([^$]+?)\$\$/g, (_whole, body: string) => math(body.trim(), "[", "]"));
  text = text.replace(/(?<![\\$])\$(?=\S)([^$\n]*?\S)\$(?![\d$])/g, (_whole, body: string) => math(body, "(", ")"));

  text = text.replace(WIKI_EMBED, (whole, target: string) => {
    const name = media(target.trim());
    return name ? lift(`<img src="${escapeAttribute(name)}">`) : lift(escapeHtml(whole));
  });
  text = text.replace(MD_EMBED, (whole, alt: string, target: string) => {
    const name = media(target.replace(/^<|>$/g, ""));
    return name ? lift(`<img src="${escapeAttribute(name)}">`) : lift(escapeHtml(alt || whole));
  });
  // Links to notes are Ascend's own; only a web link is worth keeping in Anki.
  text = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_whole, target: string, alias: string | undefined) =>
    lift(escapeHtml((alias ?? target).trim())),
  );
  text = text.replace(/\[([^\]]*)\]\(\s*(<[^>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\s*\)/g, (_whole, label: string, target: string) => {
    const href = target.replace(/^<|>$/g, "");
    if (!/^(?:https?:|mailto:)/i.test(href)) return label;
    return `${lift(`<a href="${escapeAttribute(href)}">`)}${label}${lift("</a>")}`;
  });
  text = text.replace(/\[\^[^\]\s]+\]/g, "");
  text = text.replace(/\s+\^[A-Za-z0-9]{6}(?=\s|$)/g, "");
  text = text.replace(/<br\s*\/?>/gi, () => lift("<br>"));
  text = text.replace(/\\([!-/:-@[-`{-~])/g, (_whole, character: string) => lift(escapeHtml(character)));

  text = escapeHtml(text);
  text = text
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<b>$1</b>")
    .replace(/(?<![A-Za-z0-9_])__(?=\S)([\s\S]*?\S)__(?![A-Za-z0-9_])/g, "<b>$1</b>")
    .replace(/\*(?=[^\s*])([^*]*?[^\s*])\*/g, "<i>$1</i>")
    .replace(/(?<![A-Za-z0-9_])_(?=[^\s_])([^_]*?[^\s_])_(?![A-Za-z0-9_])/g, "<i>$1</i>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<s>$1</s>");

  // A token may sit inside another one's text (a link label holding code), so
  // restoring repeats until none is left.
  const restore = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");
  for (let pass = 0; pass < 4 && text.includes(OPEN); pass += 1) {
    text = text.replace(restore, (_whole, index: string) => tokens[Number(index)] ?? "");
  }
  return text.trim();
}

/** The same field with its markup removed, the text Anki sorts and checksums by. */
export function stripAnkiHtml(html: string): string {
  return html
    .replace(/<img[^>]*>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .trim();
}
