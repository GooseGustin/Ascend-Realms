import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Hash } from "lucide-react";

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

/** An id is 36 characters of no interest; it is shown, but last and quietly. */
const DIM = new Set(["id", "created"]);

export function Properties({ content }: { content: string }) {
  const properties = useMemo(() => readFrontmatter(content), [content]);
  const [open, setOpen] = useState(false);

  if (properties.length === 0) return null;

  const shown = [...properties].sort((a, b) => Number(DIM.has(a.key)) - Number(DIM.has(b.key)));
  const headline = shown.filter((property) => !DIM.has(property.key));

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
            ? `${properties.length} ${properties.length === 1 ? "property" : "properties"}`
            : headline.length > 0
              ? headline.map((property) => property.key).join(" · ")
              : shown.map((property) => property.key).join(" · ")}
        </span>
      </button>

      {open && (
        <dl className="px-2.5 pb-2 flex flex-col gap-1">
          {shown.map((property) => (
            <div key={property.key} className="flex items-baseline gap-2 text-[11px]">
              <dt
                className={`font-mono shrink-0 w-28 truncate ${DIM.has(property.key) ? "text-[var(--text-dim)] opacity-60" : "text-[var(--text-dim)]"}`}
              >
                {property.key}
              </dt>
              <dd
                className={`m-0 font-mono truncate ${DIM.has(property.key) ? "text-[var(--text-dim)] opacity-60" : "text-[var(--text)]"}`}
              >
                {property.value || "—"}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
