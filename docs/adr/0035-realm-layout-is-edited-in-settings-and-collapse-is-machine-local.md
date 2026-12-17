# A Realm's layout is edited in Settings, and collapse state is machine-local

## Status

Accepted, 2026-12-17.

## Decision

**Layout stays in `.realm.md`, and Settings is its editor.** Settings → Realms lists every Realm as a
collapsible row. The collapsed row is today's row: swatch, name, note count, Rename and Delete (Core has
neither). Expanding it shows the Realm's **Layout**: its widgets in order, each with a drag handle, a span
(`full`, `half`, `third`), a default open state and a remove action, an options section for widgets that
take options, an **Add widget** catalogue grouped by tier, and a small preview of the six-column grid.

- One Realm is expanded at a time. Opening Settings expands the Realm in front.
- Every change saves at once through `PUT /api/realm/widgets`, which rewrites only the `widgets:` block of
  `.realm.md`, under its file lock, and reindexes — the same pattern as `PUT /api/realm/view` and
  `setRealmViewAndIndex`. Every other key, and the body, stay byte-identical.

**A widget entry can be an instance with options.** One widget type may appear more than once:

```yaml
widgets:
  - id: flashcards
    span: half
  - id: flashcards
    key: anatomy
    title: Anatomy
    span: half
    source: Studying/Anatomy/
```

- `key` names the instance and defaults to `id`; keys are unique within a Realm.
- `title` and `source` are options. `source` is a folder (trailing `/`, recursive) or a note path; absent
  means the whole Realm. Options a widget does not understand are ignored, as unknown ids already are.
- Renaming or moving a note or folder rewrites every `source:` that pointed at it, in the same all-or-nothing
  pass as ADR-0030's link rewriting.

**Collapse state is machine-local view state.** Collapsing or expanding a widget on the Realm page is saved
in the view state the Service already keeps in the SQLite `meta` table (`/api/view-state`), keyed by Realm
and widget `key`, and restored on reload. `open:` in `.realm.md` is only the starting state for a machine
with no saved state, and Settings is where it is set.

## Why

- `.realm.md` stays the source of truth, legible in Obsidian and in git, while the user never has to hand-edit
  YAML.
- The accordion keeps the Settings → Realms the user already knows; layout is one more thing a Realm row
  holds, beside Rename and Delete.
- Instances are what let a Realm show "all my cards" and "Anatomy" side by side, which the Flashcards widget
  needs (ADR-0034), without a new widget type per course.
- Writing collapse state to the vault would rewrite `.realm.md`, and create an auto-commit, on every click.
  Collapse is how the user is looking at the page right now, which is exactly what view state already holds.

## Considered Options

- **Edit `.realm.md` by hand only** — rejected: YAML by hand for a daily action.
- **A separate layout page with a Realm sidebar** — rejected by the user in favour of the existing list.
- **Collapse state in `.realm.md`** — rejected: git churn.
- **Collapse state in `localStorage`** — rejected: the Service cannot reach it and it does not follow the user
  to another browser (CLAUDE.md: no app state outside the vault and the cache).

## Consequences

- `frontmatter.ts` must round-trip block, compact and flow lists before this ships (#45).
- `widgetsFor` (app `layout.tsx`) gains `key` and passes options through; React keys and collapse keys use
  `key`, not `id`.
- `normaliseViewState` keeps a new `collapsed` field instead of dropping it.
- Single-instance widgets (Notes, Task Pool, Task Widget, Projects, Yesterday's Review, Backlinks) are offered
  once per Realm in the catalogue.
