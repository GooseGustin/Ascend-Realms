import { useEffect, useRef, useState } from "react";

/**
 * A note's frontmatter, shown as properties, and the tags field that edits its
 * `tags:` key.
 *
 * Nothing here parses frontmatter. The Service reads it with the parser the
 * index uses and sends it with the note (`Note.properties`, `Note.tags`), and
 * a tag edit is a Service mutation that rewrites the one key through
 * `frontmatter.ts`. An app-side writer once replaced a block list with a flow
 * list and left the old `  - a` lines under it, which Obsidian then could not
 * read.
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

/**
 * A draft moved onto a note the Service has just written: the frontmatter
 * block from `written`, the body from `draft`. A tag save rewrites only the
 * block, and the editor holds only the body, so this keeps every word typed
 * while the request was out instead of replacing it with the reply.
 */
export function rebaseDraft(draft: string, written: string): string {
  return splitNote(written).head + splitNote(draft).body;
}

/**
 * How one frontmatter value reads in the properties row. The value arrives
 * already parsed, in `Note.properties`; this only formats it.
 */
export function formatProperty(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map(formatProperty).join(", ");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, nested]) => `${key}: ${formatProperty(nested)}`)
      .join(", ");
  }
  return String(value);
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
 * The tags field above the editor. It is a plain input rather than text in
 * the note, so select-all in the editor never picks the tags up, and it is
 * set a shade lighter than the note so it reads as a label, not as prose.
 *
 * The field edits a draft of its own and commits on Enter or when it loses
 * focus; Escape puts back what the note says. Committing on every key would
 * rewrite the frontmatter once per letter typed. It works the same on a note
 * with no tags, or no frontmatter at all: the Service adds the block.
 */
export function TagsField({
  tags,
  onCommit,
}: {
  /** The note's tags as the Service read them, without `#`. */
  tags: readonly string[];
  /** Called with the new tags, deduplicated, only when they changed. */
  onCommit: (tags: string[]) => void;
}) {
  const shown = tags.map((tag) => `#${tag}`).join(" ");
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  // A blur that arrives while the field is being torn down, because another
  // note opened, must not write: `tags` here are still the old note's, and
  // `onCommit` now writes to the new one.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Follow the note while the field is not being typed in: another note
  // opening, or the frontmatter edited outside Ascend and read back.
  useEffect(() => {
    if (!editing) setDraft(shown);
  }, [shown, editing]);

  // Escape reverts by blurring the field, and the blur runs `commit` in the
  // same tick, while `draft` still holds what was typed: without this flag
  // Escape wrote the very edit it was meant to discard.
  const reverting = useRef(false);

  const commit = () => {
    if (!mounted.current) return;
    setEditing(false);
    if (reverting.current) {
      reverting.current = false;
      setDraft(shown);
      return;
    }
    const next = parseTagInput(draft);
    if (next.join("\n") === tags.join("\n")) {
      setDraft(shown);
      return;
    }
    onCommit(next);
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
          reverting.current = true;
          setDraft(shown);
          setEditing(false);
          event.currentTarget.blur();
          // Escape in a field that had already lost focus fires no blur; the
          // flag must not linger and swallow the next real commit.
          reverting.current = false;
        }
      }}
    />
  );
}
