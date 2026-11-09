# Renaming or moving a note rewrites inbound wiki links

When a note or folder is renamed or moved, all inbound `[[wiki links]]` that resolved to the moved note are rewritten to point to the new location. This applies to rename, move, and folder moves (every note beneath). Only `[[wiki links]]` are rewritten; Markdown links `[text](path.md)` are a recorded limitation. Links inside code fences and inline code are untouched. Line endings are preserved.

## Why

A vault with broken links is a vault the user stops trusting. Obsidian users expect `[[links]]` to survive renames. The backlink index already resolves links; the rewriter uses the SAME resolution function so behaviour is identical. Doing it all-or-nothing (compute in memory, apply, revert on failure) prevents partial corruption.

## Considered Options

**No rewrite** — rejected: broken links accumulate, user loses trust, Obsidian shows missing files.

**Rewrite only basename links** — rejected: ambiguous basenames would mis-resolve; path-qualified links would still break.

**Rewrite at read time (virtual)** — rejected: the index would show wrong targets; search would not find moved notes; other tools (Obsidian, grep) would see broken links.

**Rewrite at write time (all-or-nothing)** — chosen: computes rewrites in memory using the shared resolution function, moves the entry, writes rewrites; if any write fails, restores originals and moves the entry back.

## Consequences

**Scope**: applies to rename and move, and to folders (every note beneath).

**Resolution**: uses the SAME `resolveWikiTarget(raw, notePaths)` the indexer uses. Preserves `#heading`, `#^block` and `|alias` suffixes. A basename link stays a basename link while still unambiguous; otherwise becomes path-qualified.

**Code fences and inline code**: untouched.

**Line endings**: preserved.

**All-or-nothing**: compute rewrites in memory, move the entry, write the rewrites; if any write fails, revert the writes and move the entry back.

**Editor flush**: the app flushes dirty drafts BEFORE the rename and reloads rewritten notes after, so an autosave cannot overwrite a rewrite.

**Not covered (recorded limitation)**: Markdown links `[text](path.md)`. The backlink index only understands wiki links today.

**Structural files are not renameable**: Realm folders, Core, Core/Daily, Core/Sessions, Projects folders, Tasks.md, Inbox.md, .realm.md, Presets/Profile/Schedule/Goals. A Project folder under `<Realm>/Projects/` IS renameable.