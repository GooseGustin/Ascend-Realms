# The interface

**Date:** 3 October 2026
**Status:** adopted. Supersedes the previous Stage 1 UI design in this file.

The interface is the one running in
[`GooseGustin/Ascend-Realms`](https://github.com/GooseGustin/Ascend-Realms), as captured in the
screenshots of 3 October. **Those screenshots are authoritative.** Where this document and another
disagree, this one wins; where this document and the screenshots disagree, the screenshots win.

This reverses an earlier decision of mine. Porting the prototype's components, I kept their
structure and replaced their palette with our own tokens — so the app had the right bones and the
wrong face. That was wrong twice over. It was not what was asked for, and the prototype's theming
is a **better reading of `DESIGN.md` §3** than ours: §3 requires Realm views to "differ
*drastically*; if it looks the same, the context switch doesn't happen", and the prototype floods
the whole page with the Realm's own dark hue where ours tinted a pill on a white page.

**What does not change is everything behind the glass.**
[ADR-0027](adr/0027-the-ai-studio-prototype-is-copied-from-not-built-on.md) still holds: the
prototype keeps its vault in `localStorage` and has no Service, no index and no git. We take its
interface and keep our architecture. The product is still local-first Markdown on disk, still
note-based, still a GTD loop of capture → triage → commit → review, and still built to make deep
work feel like a place you enter.

---

## 1. The visual system

**A Realm owns two colours.** An `accent` for anything active, and a **dark hue** — a desaturated,
darkened relative of the accent — that washes the entire working canvas. Core is brown, Studying
green, Philosophy indigo. You know which Realm you are standing in before reading a word, which is
the whole of §3.

The prototype derives the dark hue from the accent at roughly 24% lightness and 55–70% saturation,
so it is always unmistakably coloured and never black (`deriveDarkHue` in its `vaultStore.ts`). We
take that function and its twelve-palette list, so a new Realm gets a distinct identity without the
user having to choose one.

**The chrome is near-black and the reading surface is light.** Top bar and explorer at
`#121318`/`#16171d`; the canvas between widgets in the Realm's dark hue; the note itself a pale
page. Prose gets the contrast, the furniture recedes, and the Realm colour frames both.

| Token | Role |
|---|---|
| `--realm-accent` | The Realm's accent. Active tabs, counts, focus rings, checkbox fills. |
| `--realm-wash` | The Realm's dark hue. The scrolling canvas behind the widgets. |
| `--chrome` / `--chrome-raised` | `#121318` top bar, `#16171d` explorer and panels. |
| `--chrome-line` | Borders between chrome surfaces. |
| `--paper` / `--ink` | The note's reading surface and its text. |
| `--text` / `--text-dim` | Primary and muted text on chrome. |

Type is the system UI stack ChatGPT's web interface uses (`ui-sans-serif, -apple-system,
system-ui, "Segoe UI", …`, so Segoe UI on Windows) for the interface and note prose, and
Consolas-led mono for code, paths, block IDs, counts and anything the machine wrote (#53).

---

## 2. Layout

```
+-------------------+--------------------------------------+---------------+
| A Ascend | *Core 01  *Coding 02  *Studying 03  + | git ok  settings       |
+-------------------+--------------------------------------+---------------+
| * Core Workspace  |<                                     |               |
| Global scope: ... |   +------------------------------+   |  right panel  |
|                   |   | 2026-09-22 pin | Welcome x |+ |   |  (docked,     |
| Inbox.md      (3) |   +------------------------------+   |   from rail)  |
| v Daily/          |   | Core/Welcome.md   19 lines   |   |               |
|     2026-09-22    |   |  151 words  Saved  Preview   |   |               |
| > Sessions/       |   +------------------------------+   |               |
|                   |   |                              |   |               |
| STANDING CONTEXT  |   |   the note, on pale paper    |   |           (o)  |
| Presets.md        |   +------------------------------+   |           (o)  |
| Profile.md        |   +------------------------------+   |           (o)  |
| Schedule.md       |   | Task Pool - Core    4 open ^ |   |               |
| Goals.md          |   +------------------------------+   |               |
| [+ New Note]      |     <- canvas washed in Realm hue    |               |
+-------------------+--------------------------------------+---------------+
```

- **Top bar**, 48px, pinned, `#121318` with a blur. Brand, Realm tabs, git state, settings.
- **File explorer**, 240px, collapsible to zero with `Ctrl+B`. A half-height tab on its outer edge pulls it back.
- **Canvas**, washed in the Realm hue, scrolling independently of both sides, widgets in a centred `max-w-5xl` column with generous space between them.
- **Right panel**, docked, opened from the floating rail at the lower right.

---

## 3. Components

Each names the prototype file it comes from and what has to change for our Service.

### Top bar — `TopBar.tsx`

Brand mark, then one tab per Realm: a dot in the Realm's accent, the name, and a **two-digit
number** (`01`, `02`) in a mono badge. The active tab takes a border and a 13%-alpha fill of its
own accent. Then `+`. On the right a **git indicator** — `Synced git` with a dot when clean, the
uncommitted count when not, clicking to sync — and the settings gear.

*For us:* `number` is a new key in `.realm.md`, assigned at creation in creation order. The git
indicator is fed by Phase 2.5's local git, never faked.

### File explorer — `FileExplorer.tsx`

A **workspace header** carrying the Realm's name and, beneath it, its `purpose` in two muted lines.
Then `Inbox.md` with a **count badge** of untriaged items. Then `Daily/` and `Sessions/` as
collapsible dated groups, newest first. Then a **STANDING CONTEXT** section — `Presets.md`,
`Profile.md`, `Schedule.md`, `Goals.md`, `Welcome.md`, each with its own icon — which is the
Steward's knowledge base made visible. Then the Realm's own folder tree — nesting to arbitrary depth,
`Projects/local-first-architecture/folder-1/folder-1-1/index` — and `+ New Note` pinned at the
bottom. Folders reveal file-plus, folder-plus and overflow buttons on hover.

*For us:* the tree is already ported. Add the workspace header, the standing-context section, the
Inbox count and the hover actions. The overflow menu was dropped in P3 — with Move absent its only
entries would have been New note and New folder, already the two buttons beside it — and **came
back** once the Service grew `/api/move` and `/api/copy`. It carries **Move to…** and **Copy to…**,
which share one destination picker, since the only difference between them is the verb and whether
the original stays.

Neither rewrites links in other notes. A relative link that breaks is visible and fixable; a silent
rewrite of twenty notes is neither, and belongs to its own decision with its own undo story. A copy
does get a fresh frontmatter `id`, because two notes answering to one id is the ambiguity the id
exists to prevent.

Folder-plus creates the folder by creating its `index.md`, because a Markdown vault has no empty
folders — the same shape ADR-0021 gives a project.

The Inbox badge counts bullet lines in `Core/Inbox.md`: one capture is one bullet, and draining it
into a Realm removes the line. The badge is absent at zero rather than showing a 0.

### Notes widget — `NotesWidget.tsx`

Tabs with per-type icons, a pin, `+` for a new tab, and a collapse chevron. Under them a **status
row**: the note's path on the left; on the right `19 lines`, `151 words`, `Saved`, and the
**Preview / Raw** toggle, remembered per note. Below that, the note on pale paper.

The status row shows the note's **full vault path**, not its filename —
`Writing/Projects/local-first-architecture/file-1.md` — which is what makes a note called `index`
or `file-1` legible at a glance.

*For us:* the Preview/Raw toggle was adopted for a while and then removed (#53): the user preferred
the editor to the rendered read, so "one editing surface, no modes" holds again. Every note, Daily
included, opens in the CodeMirror editor, whose live-preview decorations keep checkboxes clickable.

### Task Pool — `TaskPoolWidget.tsx`

A header with an icon, `Task Pool — {Realm} Workspace`, an **`N open` badge**, a quick-capture
input with `+ Add`, and a collapse chevron. Tasks are grouped under mono headings with counts —
`REALM MASTER TASKS (2)`, `DISTRIBUTED-SYSTEMS (2)` — and each task is a **card**: a circle
checkbox, the text, a `→ Commit` button and a delete icon, with Commit flashing confirmation for a
second and a half.

*For us:* grouping and counts come from the index. This is also where `DESIGN.md` §5's "the pool
shows top-level lines by default" finally gets honoured — the index stores `level`, so default to
`level 0` with a toggle for the flat view.

### Yesterday's Review — `ReviewWidget.tsx`

Core only, above the notes widget, gone entirely when nothing is pending. Per item: complete,
carry, defer, drop — plus a **carry-all**.

### Right panel and rail — `RightPanel.tsx` and its six panels

Triage, Outline and backlinks, Search, New Project, Dungeon, Steward. The rail collapses to a tab on the edge and
expands on hover; the Triage button carries a count badge. **Steward** shows an *Assembled Prompt
Context* expander above the conversation, naming the files it read.

The **Dungeon panel** is specified further than §6 implies, and is worth recording now so Stage 2
builds the right thing. It carries: a **SELECT FOCUS PRESET** row of named durations — `Deep (50m)`,
`Mild (25m)`, `Hardcore (90m)`; a large mono countdown with a minutes field and `+5m` / `-5m`
steppers; **Start Session** and **Done**; a red **Hard Blocked Sites** list; an **Soft Blocked
Sites** list of removable chips with an add field, labelled *friction challenge*; and a **Penalty
Phrase Deterrent**. That is `CONTEXT.md`'s Preset — allowlist, blocklist, hard and soft, and the
phrase required to leave early — given a surface, and it matches ADR-0018's user-level Presets.

*For us:* the panels are ported and need re-dressing in dark chrome. Steward is Stage 6 and Dungeon
Stage 2, so those two keep their stage-gated placeholders.

### New Realm — `NewRealmModal.tsx`

A dark modal: **Realm Name**; **Purpose & Intent (Read by Steward AI)** as a textarea; a **random
Realm colour** showing its name, accent and dark hue with a **Shuffle** button; and a note
explaining that a directory with `Tasks.md` and `Projects/` will be created. `Cancel` /
`Initialize Realm`.

*For us:* this replaces the overlay we built. The purpose already persists to `.realm.md`.

---

## 4. What this reverses

| Reversed | Now |
|---|---|
| "One editing surface, no modes" | **Preview / Raw**, remembered per note. The screenshots are authoritative and the toggle is in them. Live preview stays the Raw view's behaviour, so the argument that mattered — a checkbox clickable while editing — survives. |
| Light chrome, dark cards | Dark chrome, Realm-hue canvas, pale reading surface. |
| Realm identity as an accent tint | Realm identity as a full background wash. Closer to §3. |
| Placeholder glyphs in the rail | Lucide icons throughout. |
| `Core/Inbox.md` plain in the tree | With an untriaged **count badge**. |
| The Triage widget being "held" | The prototype has it built; it arrives with the inbox count. ADR-0025's single Core inbox is unchanged — this is the surface that drains it. |

`.realm.md` gains `number`. The rest of its schema stands.

---

## 5. What stays ours

The prototype is a face, not a product. These hold, and no screenshot overrides them:

- **Local-first.** Markdown on disk is the only source of truth. `localStorage` holds nothing; SQLite is a rebuildable cache.
- **Note-based.** A task is a checklist line, a project is a folder with an `index.md`, a Realm is a folder with a `.realm.md`. No tables.
- **GTD, with the AI as a partner rather than an oracle.** Capture costs nothing and lands in one inbox; triage is a ritual with a surface; commitment is deliberate and writes to the Daily Note; review is the morning's first act. The Steward assembles context in the app, reads the vault, and proposes diffs the user accepts (ADR-0015, ADR-0026).
- **Immersion.** The Realm wash, the Dungeon, the blocking limb and the quiet chrome all exist to make one area of work feel like a room you are standing in.

---

## 6. Port order

Each phase ships and is verified in a browser before the next begins.

**P1 — The visual system.** Tokens, fonts, the Realm wash, the chrome surfaces, `deriveDarkHue` and
the twelve palettes. Nothing moves; everything already built changes colour. *Done when* all three
Realms look like the screenshots at rest.

**P2 — Top bar.** Dots, numbers, accent-filled active tab, git indicator, settings. *Done when*
switching Realm repaints the whole window.

**P3 — File explorer.** Workspace header with purpose, Inbox count, standing-context section, hover
actions. *Done when* Core matches its screenshot row for row.

**P4 — Notes widget.** Tab bar with icons and pin, status row with lines/words/saved, Preview/Raw
with per-note memory, pale reading surface. *Done when* a note opens on paper with correct counts
and the toggle remembers.

**P5 — Task Pool and Review.** Count badges, grouped headings with counts, card rows with Commit
and delete, `level 0` default, carry-all. *Done when* committing from a card writes to the Daily
Note and the badge decrements.

**P6 — Panels re-dressed, Triage built.** The six panels in dark chrome; Triage draining
`Core/Inbox.md` into Realms, with the explorer's count wired to it.

**P7 — New Realm modal.** Purpose, colour, Shuffle, `Initialize Realm`.

Stage-gated and outside this plan: the Dungeon timer (Stage 2, with the extension) and the Steward's
conversation (Stage 6). Their chrome is built in P6; their behaviour waits for their stage.

---

## 7. Open

- Whether `Sessions/` shows when empty or hides, as it does now.
- Whether the sidebar's collapsed state persists across restarts, and where — `meta`, like pins.
- What the git indicator shows before Phase 2.5 exists.
- Whether `number` renumbers when a Realm is deleted, or is a permanent identity.
