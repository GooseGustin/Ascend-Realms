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
