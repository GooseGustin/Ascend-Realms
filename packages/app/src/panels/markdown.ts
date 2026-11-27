import katex from "katex";
import { parseReminderTime } from "@ascend/shared";

/**
 * A small Markdown renderer for the Notes widget's Preview view — read-only, so it needs to
 * cover what notes actually contain rather than the whole spec: headings,
 * lists, task lines, code, quotes, tables, links and maths.
 *
 * Adapted from the AI Studio prototype's renderer (ADR-0027), minus its
 * dependence on an in-memory file list for link resolution.
 *
 * Everything is escaped before any markup is added. The vault is the user's own
 * text, but it also holds captured web content, and a preview that executes it
 * would be a hole straight through the app's own origin.
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function renderMath(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex.trim(), { displayMode, throwOnError: false, output: "html" });
  } catch {
    return `<code>${escapeHtml(latex)}</code>`;
  }
}

/** Inline formatting, applied to text that is already escaped. */
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function inline(text: string): string {
  return text
    .replace(/\$([^$\n]+)\$/g, (_, math: string) => renderMath(math, false))
    .replace(/`([^`]+)`/g, '<code class="asc-code">$1</code>')
    .replace(/\*\*([^\*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*])\*/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(
      /\[\[([^\]]+)(?:\|([^\]]+))?\]\]/g,
      (_, target: string, label?: string) => `<span class="asc-wikilink">${label ?? target}</span>`,
    )
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      (_, text: string, href: string) => {
        try {
          const url = new URL(href, "http://dummy");
          if (!SAFE_PROTOCOLS.has(url.protocol)) return text;
        } catch {
          return text;
        }
        return `<a href="${href}" target="_blank" rel="noreferrer noopener">${text}</a>`;
      },
    )
    .replace(/(^|\s)(#[A-Za-z][\w/-]*)/g, '$1<span class="asc-tag">$2</span>');
}

/**
 * The leading Reminder time of an open task's text, wrapped in a highlight;
 * the rest goes through `inline` as any other text does. The time is matched
 * on the raw text with the shared grammar — the one the Service schedules by —
 * and is only digits, a colon or an `@`, so it needs no escaping of its own.
 */
function reminderBody(text: string): string {
  const reminder = parseReminderTime(text);
  if (!reminder) return inline(escapeHtml(text));
  const token = text.slice(0, reminder.length);
  return `<span class="asc-reminder" title="Reminder at ${reminder.time}">${token}</span>${inline(
    escapeHtml(text.slice(reminder.length)),
  )}`;
}

function taskLine(raw: string, reminders: boolean): string | null {
  const match = raw.match(/^(\s*)[-*+]\s+\[([ xX>])\]\s+(.*)$/);
  if (!match) return null;
  const indent = Math.min(Math.floor((match[1] ?? "").length / 2), 3);
  const state = (match[2] ?? " ").toLowerCase();
  const text = match[3] ?? "";
  const body = (reminders && state === " " ? reminderBody(text) : inline(escapeHtml(text)))
    .replace(/\s*\^[A-Za-z0-9]{6}(?=\s|$)/, "")
    .replace(/\s*%%carried:(\d+)%%/, ' <span class="asc-carried">×$1</span>');
  const mark = state === "x" ? "✓" : state === ">" ? "›" : "";
  return `<div class="asc-task asc-task-${state === "x" ? "done" : state === ">" ? "deferred" : "open"}" style="margin-left:${indent * 18}px"><span class="asc-box">${mark}</span><span>${body}</span></div>`;
}

/** How a note is rendered, beyond its text. */
export interface RenderOptions {
  /**
   * True for today's Daily Note, where a leading `14:30` or `@1430` on an open
   * task is a Reminder and is highlighted as one.
   */
  reminders?: boolean;
}

/** Renders a note's Markdown to escaped HTML for the reading view and the Preview panel. */
export function renderMarkdown(source: string, options: RenderOptions = {}): string {
  const reminders = options.reminders ?? false;
  // Frontmatter is configuration, not content; the preview is of the note.
  const body = source.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;
  let inCode = false;
  let codeLines: string[] = [];

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    if (line.trimStart().startsWith("```")) {
      if (inCode) {
        out.push(`<pre class="asc-pre"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        closeList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (line.trim() === "$$") {
      const closing = lines.indexOf("$$", index + 1);
      if (closing > index) {
        closeList();
        out.push(
          `<div class="asc-math">${renderMath(lines.slice(index + 1, closing).join("\n"), true)}</div>`,
        );
        index = closing;
        continue;
      }
    }

    const task = taskLine(line, reminders);
    if (task) {
      closeList();
      out.push(task);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = (heading[1] ?? "#").length;
      out.push(
        `<h${level} class="asc-h${level}">${inline(escapeHtml(heading[2] ?? ""))}</h${level}>`,
      );
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      closeList();
      out.push(
        `<blockquote class="asc-quote">${inline(escapeHtml(line.replace(/^\s*>\s?/, "")))}</blockquote>`,
      );
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeList();
      out.push('<hr class="asc-hr" />');
      continue;
    }

    const item = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (item) {
      if (!inList) {
        out.push('<ul class="asc-ul">');
        inList = true;
      }
      out.push(`<li>${inline(escapeHtml(item[2] ?? ""))}</li>`);
      continue;
    }

    closeList();
    if (line.trim()) out.push(`<p>${inline(escapeHtml(line))}</p>`);
  }

  if (inCode)
    out.push(`<pre class="asc-pre"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  closeList();
  return out.join("");
}
