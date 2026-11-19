import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Hash, Tag, Plus, X } from "lucide-react";

/**
 * A note's frontmatter, shown as properties rather than as a `---` block in the
 * text. Ported from the AI Studio prototype's property panel (ADR-0027), which
 * is the part of its notes widget worth having: the raw block is machine
 * configuration, and reading it as prose is what made it render as a heading.
 *
 * This is a read of frontmatter, not a second way to write it. The block is
 * still editable in the note, but only by navigating into the collapsed range
 * with the keyboard — there is nothing to click, because the decoration hides
 * it. Making this strip focus the editor inside the block is the obvious next
 * step and is not done.
 */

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

/** An id is 36 characters of no interest; it is shown, but last and quietly. */
const DIM = new Set(["created"]); // id is now skipped entirely

interface PropertiesProps {
  content: string;
  view: "preview" | "raw";
  onTagsChange?: (tags: string[]) => void;
}

/** A single tag pill - editable in raw mode, read-only in preview */
function TagPill({ 
  tag, 
  view, 
  onRemove, 
  onEdit 
}: { 
  tag: string; 
  view: "preview" | "raw"; 
  onRemove: () => void;
  onEdit?: (tag: string) => void;
}) {
  if (view === "raw" && onEdit) {
    const [isEditing, setIsEditing] = useState(false);
    const [editValue, setEditValue] = useState(tag);

    const handleBlur = () => {
      if (isEditing) {
        onEdit(editValue.trim());
        setIsEditing(false);
      }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        handleBlur();
      } else if (e.key === "Escape") {
        setEditValue(tag);
        setIsEditing(false);
      }
    };

    if (isEditing) {
      return (
        <input
          type="text"
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          autoFocus
          className="px-2 py-0.5 text-[11px] font-mono bg-[var(--bg)] border border-[var(--accent)] rounded focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
        />
      );
    }

    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono bg-[var(--surface-2)] border border-[var(--line)] rounded">
        <span onClick={() => setIsEditing(true)} className="cursor-pointer">{tag}</span>
        <button
          type="button"
          onClick={onRemove}
          className="p-0.5 text-[var(--text-dim)] hover:text-red-500"
          aria-label={`Remove tag ${tag}`}
        >
          <X className="w-3 h-3" />
        </button>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono bg-[var(--surface-2)] border border-[var(--line)] rounded">
      <Tag className="w-3 h-3 text-[var(--accent)]" />
      <span>{tag}</span>
    </span>
  );
}

export function Properties({ content, view, onTagsChange }: PropertiesProps) {
  const [open, setOpen] = useState(false);
  const parsed = useMemo(() => parseProperties(content), [content]);
  const { other, created, tags } = parsed;

  if (other.length === 0 && tags.length === 0 && !created) return null;

  const handleTagRemove = (tag: string) => {
    const newTags = tags.filter(t => t !== tag);
    onTagsChange?.(newTags);
  };

  const handleAddTag = () => {
    const newTags = [...tags, "new-tag"];
    onTagsChange?.(newTags);
  };

  return (
    <div className="mb-2 rounded-lg border border-[var(--line)] bg-[var(--surface-2)]">
      <button
        onClick={() => setOpen((value) => !value)}
        type="button"
        aria-expanded={open}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-[var(--text-dim)] hover:text-[var(--text)] cursor-pointer"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        <Hash className="w-3 h-3" />
        <span className="font-mono">
          {open
            ? `${other.length + tags.length} ${other.length + tags.length === 1 ? "property" : "properties"}`
            : other.length > 0
              ? other.map((p) => p.key).join(" · ")
              : tags.length > 0
                ? tags.map(t => `#${t}`).join(" ")
                : "No properties"}
        </span>
      </button>

      {open && (
        <dl className="px-2.5 pb-2 flex flex-col gap-1">
          {other.map((property) => (
            <div key={property.key} className="flex items-baseline gap-2 text-[11px]">
              <dt className="font-mono shrink-0 w-28 truncate text-[var(--text-dim)]">
                {property.key}
              </dt>
              <dd className="m-0 font-mono truncate text-[var(--text)]">
                {property.value || "—"}
              </dd>
            </div>
          ))}

          {tags.length > 0 && (
            <div className="flex items-baseline gap-2 text-[11px]">
              <dt className="font-mono shrink-0 w-28 truncate text-[var(--text-dim)]">
                tags
              </dt>
              <dd className="m-0 flex flex-wrap gap-1">
                {tags.map((tag) => (
                  <TagPill
                    key={tag}
                    tag={tag}
                    view={view}
                    onRemove={() => handleTagRemove(tag)}
                    {...(view === "raw" ? {
                      onEdit: (newVal: string) => {
                        const newTags = tags.map(t => t === tag ? newVal : t);
                        onTagsChange?.(newTags);
                      }
                    } : {})}
                  />
                ))}
                {view === "raw" && (
                  <button
                    type="button"
                    onClick={handleAddTag}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono text-[var(--accent)] hover:bg-[var(--surface-2)] rounded cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add tag</span>
                  </button>
                )}
              </dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}
