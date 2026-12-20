# Cards live inline in notes, and reviews are logged in the vault

## Status

Accepted, 2026-12-17. Pulls Flashcards forward from Stage 5 (DESIGN.md §15): the Studying Realm is now the
user's main daily surface, and spaced retrieval is what it exists for.

## Decision

A **Card** is a line in an ordinary Note, written in a syntax Anki already uses, and nothing else. There is
no card table in the vault, no deck file format and no card database that outlives the notes.

| Syntax | Cards it makes |
|---|---|
| `front :: back` | one, front to back |
| `front ::: back` | two, front to back and back to front |
| `text with {{c1::answer}} and {{c2::answer::hint}}` | one per distinct `cN` on the line |

- `::` and `:::` separate only with whitespace on both sides, so `std::vector` and URLs containing `::`
  are never Cards. `front::back` without spaces is not a Card.
- A checklist line can be a Card too: `- [ ] term :: definition` is both a Task and a Card.
- A widget `source` outside the Realm is refused with a 400; the Layout editor offers only in-Realm sources.
- `==text==` stays a highlight. It is **not** a cloze, though Obsidian's Spaced Repetition plugin treats it
  as one, because Ascend's highlight button and Highlights panel already own it.
- `{{cN::…}}` is Anki's own cloze grammar, so `.apkg` and CSV import and export need no translation.
- Cards are **Realm-scoped**. Every ordinary Note in the Realm is searched, minus dotfile notes and notes
  with `cards: false` in their frontmatter, mirroring `tasks: false`. Code fences and inline code are never
  cards.
- A card's identity is `(note, ^blockid, side)`, where side is `fwd`, `rev` or `cN`. The six-character
  `^blockid` is the same grammar Tasks use (`vault.ts` `blockIdPattern`).
- **The indexer never writes.** A hand-typed card has no block id until it is first reviewed; the Service
  then appends `^blockid` to that line, under the note's file lock and version check, before it logs the
  review. Until then the card is new, and is identified in the index by note path plus line text.

Every review is appended to a **Review Log**, `Core/Reviews/YYYY-MM-DD.md`, one line per review:

```markdown
- 14:32 good c1 [[Studying/Anatomy/Upper limb#^a1b2c3]]
```

Local time, grade (`again`, `hard`, `good` or `easy`), side, and a path-qualified wiki link to the card's
line. Scheduling state (FSRS stability, difficulty, due date) lives in SQLite and is **rebuilt by replaying
the Review Log** through FSRS with default parameters and a desired retention of 0.9. No scheduling state is
machine-only: every table the cards feature adds is rebuildable.

## Why

- **The note is truth, the index makes it queryable** — the same pattern as Tasks. A card typed in Obsidian,
  or by Claude Code, is a card the next time the vault is indexed.
- **Cards inside lecture notes keep their context.** A failed card links straight back to the heading it
  came from, which no Anki deck can do.
- **The Review Log is the only durable state, and it is legible.** It is a dated note beside Sessions, it
  survives a cache wipe or a new machine through git, and because each entry is a wiki link, ADR-0030's
  rename rewriting keeps a card's history attached when its note moves.
- **FSRS** predicts recall better than SM-2 and is what Anki uses since 23.10, so imported histories keep
  their meaning.

## Considered Options

- **Separate deck notes only** — rejected: loses the lecture context; imported Anki decks still become deck
  notes, but they are ordinary notes like any other.
- **`==cloze==`** — rejected: collides with highlights.
- **Scheduling state in SQLite only** — rejected: a cache rebuild or a second machine would lose every
  interval, and SQLite is a cache (CLAUDE.md).
- **Scheduling state in frontmatter or on the card line** (`<!--SR:…-->`, as the Obsidian plugin does) —
  rejected: every review would rewrite the note the user is studying from, churning git and racing the
  editor.
- **Assign block ids at index time** — rejected: the indexer would write to notes on every scan, and an
  unattended write to a note being edited is the class of bug HANDOFF.md §8 records.

## Consequences

- One write into a user-authored note per new card, on its first review: the `^blockid`. Accepted, because
  Tasks already do the same on commit.
- Review Log notes are excluded from the Task Pool, cards, Backlinks and the Notes widget's recents, like
  Sessions.
- Editing a card's text keeps its history, since identity is the block id. Deleting the line orphans its
  log entries; they stay in the log and are ignored on replay.
- Replay cost grows with history. It runs on rebuild, not on every scan; reviews made since are applied
  incrementally.
- A review in a Dungeon is recorded in its Session as cards reviewed and the share passed.

## Amendment: Q/A Cards live in the footnotes area

Accepted, 2026-12-19. Supersedes only where the editor's Card button writes a Q/A Card; the Decision above
and every other Card form stand.

**What changes.** The Card button used to write a sibling line, `question :: answer`, under the source
line. That put a question beside the passage it came from, in the reading flow, and broke a list or a
quote it was inserted into. A Q/A Card is now a **footnote definition** at the bottom of the note:

```markdown
France's capital is Paris[^c1], on the Seine.

---

[^1]: an ordinary footnote
[^c1]: What is the capital of France? :: Paris ^k3x9ab
```

- A marker `[^cN]` goes right after the selection, or at the end of the line's text (before any `^blockid`)
  when the selection reaches it. `N` is one past the highest `[^cN]` already in the note, so ids never clash
  with numeric footnotes (`[^1]`) and the Footnote button never takes a `c` id.
- The Card is the definition `[^cN]: question :: answer`, or `:::` for both directions. If the note ends in
  a footnotes area (a definition, with any lines indented under it) the new definition is appended after the
  last one. If not, a `---` rule is added first, with a blank line each side, and the definition follows.
- The marker is refused inside code, math, a link, a table, a heading, a cloze or another footnote marker,
  and in a footnote definition.
- The marker and the definition are one editor transaction: one undo step, the note's line endings, byte
  order mark and final-newline state untouched, since text is inserted only at the marker and after the last
  non-blank line.
- Q/A is the popover's default whenever it is offered. Cloze stays, for a selection within one line, and
  stays in place: a cloze is the text itself.

**Grammar and index.** A footnote definition whose body is `question :: answer` (or `:::`) is a Card. The
body is parsed with the same separator rule as any line, so the label never leaks into the front. Its identity
is the `^blockid` ending the definition line, written by the first review exactly as for a sibling line, so a
footnote renumber (`[^c1]` to `[^c3]`) keeps its history. A footnote definition with no spaced `::` is an
ordinary footnote. The sibling `question :: answer` line, `:::` and clozes are read unchanged: existing notes
keep working and nothing is migrated.

For a definition Card the index also records `refLine`, the first line holding its `[^id]` marker outside code,
and its heading trail is the one above that marker, not the end of the note. `GET /api/cards` returns
`refLine`; the Flashcards "from: note › heading" line opens the note there, falling back to the definition
line when the marker is gone.

**Rendering.** `[^cN]` renders like any footnote marker, with the question and answer on hover. The definition
is dimmed like every footnote definition, and the `---` before it is drawn as a rule off the cursor.

**Rejected.** Keeping the sibling line as an option beside the footnote form: a second code path for the
same button, with the same Card behind both. Footnote definitions are plain Markdown that Obsidian renders
as footnotes, so the vault stays legible outside Ascend.

**Costs.** A Card's source passage and its text are now apart; the marker is the link. Deleting the marker
leaves a Card that still reviews but opens at its definition. The rebuildable `cards` table gains `ref_line`,
so the schema version moves to 011.

**Math and chemistry.** A Card's front and back draw `$…$` and `$$…$$` with KaTeX (`throwOnError: false`).
The prose around the math is escaped as text; only KaTeX's output is inserted as HTML. KaTeX's mhchem
extension is loaded once, so `$\ce{2H2 + O2 -> 2H2O}$` renders in the editor, tables and the widget.

## Amendment: Anki import identity

Accepted, 2026-12-20 (#80). Import adds no state outside the vault and the cache.

- **A re-import finds its own lines by block id.** Each Anki note's `^blockid` is derived from its `guid`:
  six base-62 characters of SHA-256 over the Realm, the guid and an attempt number, the attempt stepping past a
  collision deterministically (notes are claimed in Anki note-id order, so a re-import steps the same way). A
  block id already present anywhere in the target Realm is "already imported": the line is left untouched, which
  also keeps a deck note the user moved or edited. A CSV row has no guid, so its identity is a hash of its deck
  and text.
- **Review entries are identical by time, grade, side and block id**, compared with multiplicity against the
  day's log, never by note path, so a moved deck note is not imported again as a second history.
- **Rejected: a mapping table in the cache.** It would be lost on a schema bump or a new machine, and the
  derivation recomputes the same answer without it. **Rejected: a guid comment on each line**, which would be an
  app-only convention in the user's note.
- **Costs.** Only the legacy collection (`collection.anki21`/`anki2`) is read; the zstd `anki21b` is refused.
  A line deleted from the Realm comes back on the next import of the same file; edits made in Anki after the
  first import are not merged into lines that already exist.

## Amendment: Anki export identity

Accepted, 2026-12-20 (#81). Export is read-only: it writes nothing into the vault and keeps no state.

- **An exported note's `guid` is `asc-<blockid>`**, the Card line's own block id. The importer reads a guid of
  that form back as the block id (it cannot invert the hash it uses for Anki's own guids), so an export imported
  into a fresh vault gives the same lines with the same `^blockid`, and into its own Realm finds those lines
  already there. A line with no block id gets a stand-in derived from its path and text; importing it back
  writes it as a new line, since it had no identity to find.
- **One deck per note, `Realm::Folder::Note`**; Basic, `Basic (and reversed card)` and Cloze note types with
  fixed ids; media named by content hash. A CSV carries `#notetype:` (or a `#notetype column`) so Anki, and the
  importer, pick the type. Review history is not exported.
- **Costs.** Inline code comes back from Anki as plain text (the importer drops `<code>`), and a CSV holds no
  images, only their hash names.
