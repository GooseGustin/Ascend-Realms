import { useEffect, useMemo, useRef, useState } from "react";

/**
 * A note's frontmatter, read as properties, and the tags field that edits its
 * `tags:` line.
 *
 * The frontmatter block never enters the editor. `splitNote` cuts it off the
 * front of the note and the Notes widget joins it back on every change, so
 * the editor holds only what the user wrote: select-all copies the note's
 * text and nothing else. The file on disk is unchanged, block and all, so the
 * vault still reads the same in Obsidian.
 */

/** A note cut into its frontmatter block and the text the editor shows. */
export interface SplitNote {
  /**
   * The block exactly as written: a BOM if there is one, both `---` lines,
   * and the blank lines after it. Empty when the note has no frontmatter.
   * `head + body` is always the note, byte for byte.
   */
  head: string;
  /** Everything after the block. */
  body: string;
  /** How many lines `head` takes, so editor line numbers map to file lines. */
  headLines: number;
}

/**
 * Cuts a note's frontmatter block off its front. A block counts only when
 * `---` is the first line, after an optional BOM, and a closing `---`
 * follows; this is the rule Obsidian applies. It is matched as written,
 * CRLF included, never assumed to start with `"---\n"` (HANDOFF §8, trap 15).
 */
export function splitNote(content: string): SplitNote {
  const block = content.match(/^﻿?---[^\S\r\n]*\r?\n(?:[\s\S]*?\r?\n)?---[^\S\r\n]*(?:\r?\n|$)(?:[^\S\r\n]*\r?\n)*/);
  const head = block?.[0] ?? "";
  return { head, body: content.slice(head.length), headLines: head.split("\n").length - 1 };
}

interface Property {
  key: string;
  value: string;
}

export interface ParsedProperties {
  /** Properties excluding id, created, and tags */
  other: Property[];
  /** The created timestamp if present */
  created?: string;
  /** Tags as an array */
  tags: string[];
}

/** Display-only: nested values are shown as written rather than re-parsed. */
function readFrontmatter(content: string): Property[] {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match?.[1]) return [];

  const properties: Property[] = [];
  let pending: Property | null = null;

  for (const raw of match[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;

    const indented =
      raw.startsWith(" ") || raw.startsWith("\t") || raw.trimStart().startsWith("- ");
    if (indented && pending) {
      pending.value = pending.value
        ? `${pending.value}, ${raw.trim().replace(/^-\s*/, "")}`
        : raw.trim();
      continue;
    }

    const pair = raw.match(/^([^:]+):\s*(.*)$/);
    if (!pair?.[1]) continue;
    pending = { key: pair[1].trim(), value: (pair[2] ?? "").trim().replace(/^["']|["']$/g, "") };
    properties.push(pending);
  }

  return properties;
}

export function parseProperties(content: string): ParsedProperties {
  const properties = readFrontmatter(content);
  const parsed: ParsedProperties = { other: [], tags: [] };

  for (const prop of properties) {
    const key = prop.key.toLowerCase();
    if (key === "id") {
      // Skip id entirely
      continue;
    }
    if (key === "created") {
      parsed.created = prop.value;
      continue;
    }
    if (key === "tags") {
      // Parse tags - could be comma-separated or array
      const tagValue = prop.value.trim();
      if (tagValue.startsWith("[") && tagValue.endsWith("]")) {
        // YAML array format
        try {
          const parsedArray = JSON.parse(tagValue.replace(/'/g, '"'));
          if (Array.isArray(parsedArray)) {
            parsed.tags = parsedArray.map((t: unknown) => String(t).trim()).filter(Boolean);
          }
        } catch {
          parsed.tags = tagValue.slice(1, -1).split(",").map(t => t.trim()).filter(Boolean);
        }
      } else {
        // Comma-separated
        parsed.tags = tagValue.split(",").map(t => t.trim()).filter(Boolean);
      }
      continue;
    }
    parsed.other.push(prop);
  }

  return parsed;
}

/**
 * Reads what the user typed into the tags field: tags separated by commas or
 * spaces, each with or without a leading `#`. Duplicates and empties are
 * dropped, and the order typed is kept.
 */
export function parseTagInput(input: string): string[] {
  const tags: string[] = [];
  for (const raw of input.split(/[,\s]+/)) {
    const tag = raw.replace(/^#+/, "").trim();
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/**
 * The note with its frontmatter `tags:` line set to `tags`, and every other
 * line of the note left exactly as it was.
 *
 * A note without frontmatter gains a block holding only the tags, so a tag
 * can be added to any note, a Daily Note included. Clearing the tags removes
 * the line, and removes the block too when the tags were all it held, so the
 * file is no different from one that never had a tag.
 */
export function withTags(content: string, tags: readonly string[]): string {
  const tagsLine = tags.length > 0 ? `tags: [${tags.map((tag) => `"${tag}"`).join(", ")}]` : null;
  const block = content.match(/^---\r?\n([\s\S]*?)\r?\n---[^\S\r\n]*(\r?\n|$)/);

  if (!block) {
    return tagsLine ? `---\n${tagsLine}\n---\n${content}` : content;
  }

  const newline = block[0].includes("\r\n") ? "\r\n" : "\n";
  const lines = (block[1] ?? "").split(/\r?\n/);
  const at = lines.findIndex((line) => /^tags\s*:/.test(line));
  if (at >= 0) {
    // A YAML list form (`tags:` then `  - a` lines) is replaced whole.
    let end = at + 1;
    while (end < lines.length && /^\s+-|^\s*-\s/.test(lines[end] ?? "")) end += 1;
    lines.splice(at, end - at, ...(tagsLine ? [tagsLine] : []));
  } else if (tagsLine) {
    lines.push(tagsLine);
  }

  const rest = content.slice(block[0].length);
  if (lines.every((line) => line.trim() === "")) return rest;
  return `---${newline}${lines.join(newline)}${newline}---${block[2] ? newline : ""}${rest}`;
}

/**
 * The tags field above the editor. It is a plain input rather than text in
 * the note, so select-all in the editor never picks the tags up, and it is
 * set a shade lighter than the note so it reads as a label, not as prose.
 *
 * The field edits a draft of its own and writes the note on Enter or when it
 * loses focus; Escape puts back what the note says. Writing on every key would
 * rewrite the frontmatter, and save the note, once per letter typed.
 */
export function TagsField({
  content,
  onChange,
}: {
  content: string;
  onChange: (content: string) => void;
}) {
  const tags = useMemo(() => parseProperties(content).tags, [content]);
  const shown = tags.map((tag) => `#${tag}`).join(" ");
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  // A blur that arrives while the field is being torn down, because another
  // note opened, must not write: `content` here is still the old note's, and
  // `onChange` now writes to the new one.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Follow the note while the field is not being typed in: another note
  // opening, or the frontmatter edited by hand in the editor.
  useEffect(() => {
    if (!editing) setDraft(shown);
  }, [shown, editing]);

  const commit = () => {
    if (!mounted.current) return;
    setEditing(false);
    const next = parseTagInput(draft);
    if (next.join("\n") === tags.join("\n")) {
      setDraft(shown);
      return;
    }
    onChange(withTags(content, next));
  };

  return (
    <input
      type="text"
      className="note-tags"
      aria-label="Tags"
      placeholder="Add tags…"
      spellCheck={false}
      value={draft}
      onFocus={() => setEditing(true)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setDraft(shown);
          setEditing(false);
          event.currentTarget.blur();
        }
      }}
    />
  );
}
