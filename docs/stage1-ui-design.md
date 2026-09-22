# Stage 1 UI design

**Date:** 22 September 2026
**Status:** target to build toward, not a specification

This records the shape of the Stage 1 interface: what is on screen, what switches, and what is
deliberately absent. It defers to [`DESIGN.md`](../DESIGN.md) on scope and to
[`CONTEXT.md`](../CONTEXT.md) on vocabulary; where it changes either, §8 says so explicitly.

It is a target, not a contract. The pixel-level work happens in the design tool; this fixes the
frame so that work has something to sit in.

---

## 1. The frame

```
┌───────────────────────────────────────────────────────────────────────┐
│  A   Core   Coding   Studying   Writing   +                    ⚙ ●    │  Realm tab bar
├────────────┬──────────────────────────────────────────┬───────────────┤
│  Inbox     │ ┌──────────────────────────────────────┐ │               │
│  Daily     │ │ NOTES    2026-09-22 │ Goals │ Welcome│ │               │
│   2026-… ▪ │ │ Projects / repo-refactor / index     │ │  right panel  │
│  Sessions  │ │ the note                             │ │  (docked,     │
│  Presets   │ └──────────────────────────────────────┘ │   opened from │
│  Profile   │ ┌────────────┐┌────────────┐┌──────────┐ │   the rail)   │
│  Schedule  │ │ REPO    ⌄  ││ BUILD   ⌄  ││ DEV   ⌄  │ │               │
│  Goals     │ └────────────┘└────────────┘└──────────┘ │               │
│            │ ┌──────────────────────────────────────┐ │           ◍   │
│  + Note    │ │ TASK POOL                         ⌄  │ │           ◍   │
│            │ └──────────────────────────────────────┘ │           ◍   │
└────────────┴──────────────────────────────────────────┴───────────────┘
        ▲                       ▲                     ▲            ▲
  file explorer         widget page, spans     docked, scrolls  floating
                                                independently     icons
```

**The Realm tab bar owns the top edge**, above everything, because switching Realm changes
everything below it. Core is first and always present. Settings and the Service status indicator
sit at the far right.

**The left column is the file explorer** — the current Realm's files and folders, and `+ Note`.
In Core, `Core/Inbox.md` is fixed as the first item in the tree.

**The centre is the widget page.** It scrolls as a single page. Notes is not a separate region
with widgets beside it — Notes *is* a widget, the major one, and the others sit above or below it
in the order `.realm.md` declares. Every widget collapses, Notes included.

**Widgets have a span**, so they sit side by side where it suits them: full width, a half, or a
third. Repo Status, Build and Dev Environment read naturally as three narrow cards on one row;
the Task Pool and Open PRs want the full width. Span is part of a widget's entry in `.realm.md`,
alongside its order and open state, and a row fills left to right until it runs out of width.

**Note tabs live inside the Notes widget**, not above the page. The widget is the surface that
holds notes, so its tabs belong to it; a strip above the page would imply the whole page changes
when a tab does, which is not what happens.

**The right panel is docked, not overlaid.** When open it takes its own column and the page
reflows beside it; the two scroll independently, so the user can read a note while using the
panel. When closed it takes no space.

**The rail is a small cluster of floating icons** at the lower right, not a full-height strip:
these are five affordances, not a navigation column, and a strip would reserve a column's width
to show five things. Each opens the Right Panel to one of them.

---

## 2. The right panel

One docked surface, reused by everything in the rail. It is **not an overlay**: covering the note
would defeat the point, which is to work with the note and the panel at once.

**It is not the Side Panel.** `CONTEXT.md` reserves **Side Panel** for the browser extension's
panel, which is a different surface in a different process. This one is the **Right Panel**, and
the two names must not be traded.

What the rail holds at Stage 1 and beyond:

| Icon | Opens | Stage |
|---|---|---|
| Preview | The current note rendered, with its backlinks | 1 |
| Search | Fuzzy find, until the command palette replaces it | 1 |
| Project | The new-project form | 1 |
| Chat | The Steward, scoped to the current Realm | 6 |
| Dungeon | The Realm's Presets and its timer | 2 |

**Chat is scoped to the Realm, and its context is that Realm's notes.** It is docked, so a
conversation and the note it is about are on screen together. This supersedes part of ADR-0009,
which scoped a chat to the single note it was opened in — see §8.

**The Dungeon panel is where the Realm's Presets and timer are configured**, counting down or
counting up. The extension's Side Panel still carries the countdown *outside* the app tab, which
is what ADR-0005 wanted it for.

**The extension's Side Panel does not follow the user into Ascend.** If the Dungeon panel is open
over another site and the user switches to the Ascend tab, it closes there: the feature is already
present in the Right Panel, and showing both wastes the space twice.

---

## 3. Realm switching

Realms are a **tab bar**, as `DESIGN.md` §3 specifies, not a list in the sidebar. A tab bar reads
as changing rooms; a sidebar row reads as picking a filter, and the difference is the whole
context-priming thesis. It also keeps the left column doing one job instead of two at two
different scales.

Selecting a Realm repaints the workspace from that Realm's `view:` block — background, accent,
typography — and swaps the file explorer, the widget page and the open note tabs. Pins survive
the switch.

Core has a tab, first in the bar. It is not a Realm and its tab is marked differently.

---

## 4. The widget page

**There is no top-level navigation row.** `notes / tasks / daily / projects / search / settings`
is retired. It was scaffolding, and it contradicted `DESIGN.md` §5 — "Notes is the landing route.
There is no Home page" — by making Notes one destination among six.

**There is no widget column either.** Widgets are not a sidebar of small panels next to the work;
they are the page, and the note is the largest thing on it. `.realm.md`'s `widgets:` list already
describes exactly that, with `- id: notes` as one entry among the others.

What the retired row pointed at becomes:

| Was a tab | Becomes |
|---|---|
| Notes | The Notes widget — the major one, and where the user is |
| Tasks | The Task Pool widget, plus the Task Widget for capture |
| Daily | The Daily Note, opened as a note, pinned by default in Core |
| Projects | The Projects widget |
| Search | A rail icon, then the command palette (§7) |
| Settings | A control at the right of the tab bar |

Stage 1 ships the universal widgets `DESIGN.md` §15 names: **Notes, Task Widget, Task Pool,
Projects, Yesterday's Review**. Order and open state come from `.realm.md`, so rearranging the
workspace means editing a file the user owns, and an unknown widget ID is ignored rather than an
error.

**Every widget collapses, Notes included**, from a chevron at its top right. Collapsed state is
the `open` flag `.realm.md` already carries, so a collapsed widget stays collapsed across restarts
and is legible in the file.

**A widget declares a span**, and the page flows them into rows. The values are full, half and
third; anything that does not fit starts a new row. This is one more key on the widget's entry in
`.realm.md`, and like an unknown widget ID an unknown span is ignored rather than an error.

**The Task Pool groups by source and runs in columns.** In a Realm it groups by project; in Core
it groups by Realm, which is what makes Core's pool a view of everything at once. Group headings
carry the accent of whatever they name.

**The Notes widget shows a breadcrumb** under its tabs when the note is inside a project —
`Projects / repo-refactor / index` — because a bare filename called `index` is meaningless.

**Notes is as tall as its note, up to a limit.** A fixed-height editor inside a scrolling page
gives two nested scrollbars and the wrong one always has focus, so the widget grows with the
content — but only to a maximum, after which it scrolls internally. Without the cap, a long note
buries every widget beneath it and they stop existing in practice. The cap reintroduces an inner
scrollbar for long notes, which is the lesser of the two problems.

**Yesterday's Review sits above Notes, in Core only, and only when it has something to say.** It
is the one widget with a claim to the top of the page, because it is the first thing to deal with
in a morning; it disappears entirely once nothing is pending, rather than sitting there empty.
Everywhere else, widgets follow Notes.

---

## 5. Creating things

**New Realm is a full-screen overlay**, asking for a name and a purpose. A Realm is a rare,
consequential decision — it creates a folder, an identity and a context the user will live in —
and an inline field in a tab bar makes it feel like adding a row to a list. The overlay is the
one place in Stage 1 that interrupts, and it earns it. It seeds `.realm.md`, `Tasks.md` and
`Projects/`, picks a palette from the name so the new Realm looks unlike its neighbours, and
switches to it. No template picker and no theme picker at Stage 1.

*The purpose is stored in `.realm.md` as a `purpose:` key. It is not decoration: it is the first
thing the Steward should read about a Realm.*

**New Project is a rail icon** opening the Right Panel with a name field. It creates the project
in the **current Realm** — there is no Realm picker, because the user is standing in the Realm
they mean — then creates the folder and its `index.md` from a template and opens the index.

**New Note stays in the file explorer**, named inline, created in the current Realm. It is a file
operation on the tree in front of the user, unlike a project, which is a structure.

---

## 6. Capture and the Inbox

**One inbox, `Core/Inbox.md`, above the Realms.** Realms no longer have an `Inbox.md`. It is
fixed as the first item in Core's file tree, so it is never buried and never in doubt.

An inbox exists so that capture costs nothing, and the moment of capture — mid-browse,
mid-thought — is exactly when a user is least willing to decide where something belongs. Making
them choose a Realm first asks the question the inbox was invented to postpone. One bucket also
means one triage ritual rather than one per Realm, which is the argument `DESIGN.md` §5 already
made once about quick-add.

The cost is real and worth naming: a user who *does* know where something goes can no longer
pre-file it, so triage has to be fast — one keystroke per item to assign a Realm. Reaching the
inbox from inside another Realm also means going to Core first, which is a deliberate trip rather
than an accident.

Stage 3 Capture therefore becomes a single action rather than a "Save to" submenu of Realms.

**The Triage widget is held.** `Core/Inbox.md` is a destination in Stage 1 and a file the user can
open and edit; the widget that drains it is not scheduled. When it arrives it should probably be a
second section inside Yesterday's Review rather than a widget beside it — both are "clear the
decks before you start" surfaces, and two of them compete for the same morning attention.

**The Welcome tab is a note.** `Core/Welcome.md`, seeded at bootstrap and open on first run,
giving a short introduction. It is not a special surface, it can be closed, edited or deleted like
any other note, and there is nothing to build for it beyond its text.

---

## 7. The note, and how far decorations go

**One editing surface, no modes.** CodeMirror with live-preview decorations over standard
Markdown: the file on disk is the truth, so syntax is hidden while the cursor is elsewhere and
revealed the moment it lands on the line. There is no Edit/Display toggle to be in the wrong one
of, and the rendered read is a rail icon away.

**Decorations go this far and no further.** Clickable checkboxes, rendered tags, inline task
affordances and hoverable block IDs are permitted, because each decorates syntax already in the
file. Anything needing syntax only Ascend understands is not, because the vault has to stay
legible in Obsidian.

- **Checkboxes** render three states — open, done with the line struck through, deferred as a distinct glyph. Clicking toggles done and not-done; deferred is carry-over's decision, never a click's. A click saves immediately: it is a discrete act, not typing.
- **Block IDs** are hidden by default, revealed on hovering the line, with click-to-copy. The only reason to see `^t7f3a2` is to paste `[[note#^t7f3a2]]` somewhere else.
- **Carry counts** render as a small badge rather than `%%carried:3%%`.
- **Tags** render as pills and are clickable to filter.

**Note tabs are per Realm; pins are global and capped at three.** An unpinned tab belongs to the
Realm it was opened in and does not follow the user out of it.

**Anything that writes a second file belongs in a widget, not in the note.** Ticking a box edits
the file being edited; propagating a completion to the other copy of a committed task is the
Service's job, which knows both copies from their shared block ID.

**The command palette is not Stage 1**, and it takes `Ctrl/Cmd+K`. `DESIGN.md` §5 currently gives
the Task Widget "a Ctrl/Cmd+K-style overlay"; both cannot have it. The palette wins, because it is
the near-universal binding for exactly this and because "add a task" can be one of the commands it
offers — the reverse containment does not work. Until it exists, Search is a rail icon.

**Keyboard navigation beyond that is held.** Moving between Realms, tabs and the explorer by key
is wanted, but nothing about it is decided, and guessing now would spend bindings twice.

---

## 8. What this changes elsewhere

Each needs a corresponding edit. The first two need ADRs, because they supersede decisions that
were taken deliberately and would otherwise be re-litigated.

| Change | Touches |
|---|---|
| **Chat is scoped to a Realm and docked** — [ADR-0026](adr/0026-chat-is-scoped-to-a-realm-and-docked-beside-the-page.md) | Recorded. Still to do: `DESIGN.md` §8, `CONTEXT.md`'s **Chat** entry, and the `chats` table's key |
| **One inbox, in Core** — [ADR-0025](adr/0025-one-inbox-in-core-not-one-per-realm.md) | Recorded. Still to do: `DESIGN.md` §3 and §9, `CONTEXT.md`'s **Inbox** entry, `IMPLEMENTATION.md` §5, and `bootstrapVault`/`createRealm`, which seed a per-Realm inbox today |
| Widgets declare a **span** and flow into rows | `.realm.md`'s widget schema in `DESIGN.md` §3 and `IMPLEMENTATION.md` §5 |
| A Dungeon may count **up** as well as down | `CONTEXT.md` defines a Dungeon as "a focus run of a chosen duration"; a count-up run has no chosen duration |
| `.realm.md` gains `purpose:` | `DESIGN.md` §3's schema, `IMPLEMENTATION.md` §5, the Realm-creation overlay |
| `Core/Welcome.md` is seeded at bootstrap | `DESIGN.md` §15's "standalone Welcome tab", `IMPLEMENTATION.md` §5 bootstrap |
| The extension's Side Panel closes on the Ascend tab | Stage 2 extension behaviour; worth stating before the panel is built |
| Stage 3 Capture is one action, not a Realm submenu | `DESIGN.md` §9 |
| Realms render as a tab bar | The app's current sidebar list |
| The view-tab row is retired; widgets are the page | The app's current navigation row and layout |
| **Right Panel** is a named surface, distinct from **Side Panel** | `CONTEXT.md` needs the entry before the two get confused |
| `Ctrl/Cmd+K` belongs to the command palette | `DESIGN.md` §5's Task Widget paragraph |

---

## 9. Still open

- The maximum height of the Notes widget, in lines or viewport fraction.
- Whether the Dungeon is a rail panel, a widget on the page, or both — the mocks show a Deep Work widget with a Preset and a timer, while §2 has it as a rail icon.
- How per-Realm identity reads against a light page: the mocks distinguish Realms by accent alone, where `DESIGN.md` §3 asks for views that differ drastically.
- Whether the Right Panel's width is fixed, remembered, or draggable.
- Whether a Realm's `purpose:` is shown anywhere in Stage 1, or only stored for the Steward.
- Whether widgets other than Yesterday's Review can be placed above Notes, and whether that is a per-Realm choice or a global order.
- What happens to an open Right Panel when the user switches Realm: close, or follow with the new Realm's content.
