# Ascend — Stage 1 Review & Recommendations

**Purpose.** A third-pass review of `DESIGN.md`, `CONTEXT.md`, `IMPLEMENTATION.md`, `PORTING.md`, and both session
briefs, aimed at closing holes in Stage 1 before it's built. Organised around four questions: what's still
undecided that *should* be decided now, what format each file should take, whether the widget system is right-sized,
and what the data contracts and DB structures should concretely look like.

Recommendations are numbered `R-n` to avoid colliding with your existing `D-n` / `S2-n` IDs. None of them reverse a
firm decision — they either close a stated-open item or surface a gap nobody flagged yet.

***

## 1. Holes in Stage 1

### 1.1 The one that's already blocking you: S2-6 (Task Widget dual-write)

> **Historical status: resolved.** This section preserves the original recommendation. The later Stage 1 review and ADR-0022 settle S2-6 as Reading B: the Task Widget writes to exactly one destination—current Realm `Tasks.md`, another Realm's `Tasks.md`, or a project index—and never writes a mirror.

Worth resolving before anything else, because it blocks ADR-0022.

**Reading A** (mirror into `Tasks.md` always) exists to make `Tasks.md` "a skim of everything added recently." But
look at what the Task Pool already does: it indexes *every unchecked line in every Realm note excluding Daily Notes
and Sessions*. A task written straight into `Coding/Projects/Launch/index.md` is **already visible in the pool**
without a mirror line — the pool doesn't need `Tasks.md` to see it. So Reading A's actual justification isn't pool
visibility; it's a *chronological capture log*, a different feature wearing the same clothes.

**R-1 — Take Reading B for Stage 1.** Destination is either `Tasks.md` or a project index, never both. It's
mechanically simpler, avoids a new dedup rule in the pool query, and doesn't need a `.realm.md` toggle. If you later
want "everything I captured this week regardless of where it landed," that's a query over `created`/mtime across the
whole Realm — a Generic widget (Query List, sorted by recency) — not a second physical write. Cheaper to build and
it doesn't leave orphaned mirror lines behind when a project is later deleted.

> **Status: resolved — superseded by ADR-0022 and the current implementation reference.** R-1 is now the accepted Reading B contract; the historical recommendation above is retained for provenance.

### 1.2 Note identity has no answer, and everything downstream assumes one

D-19 (chat rekeying) says "where a stable reference exists (block IDs, **or a note UUID in frontmatter if we add
one**)" — conditional, never resolved. But by Session 2, at least three mechanisms want stable note identity:

* Chat history rekeying on rename/move (D-19).

* Project folder `index.md` — if a project folder is renamed, does anything track "same project, new name"? Right
  now nothing does; path is authoritative (S2-1), which is fine for *finding* a project but not for *history*.

* Any future feature that wants "notes I've touched" analytics independent of path churn.

**R-2 — Add a** **`id:`** **(UUID v4) frontmatter key, written once at note creation, never rewritten.** This is exactly the
kind of thing your own design philosophy already flags as "cheap to design for now, expensive to retrofit" (§16).
Path stays authoritative for *display and organisation* (projects, Realm membership); `id` is only a fallback key
for cross-cutting features that need to survive a rename. Costs one field in the indexer and one column in SQLite.
Skipping it now means a migration that touches every note later.

> **Status: resolved — superseded by the settled Stage 1 migration contract.** Existing notes receive one git-visible UUID v4 migration; `id:` is written once and never rewritten, while path remains authoritative.

### 1.3 `Core/Presets.md` has a decision but no schema

D-6 says Presets are user-level and live in `Core/Presets.md`; S2-17 says the seed is "a single `Deep` Preset." But
unlike `.realm.md` (which got a full frontmatter schema in brief 2 §4.1), Presets never got one. This is a frozen
contract per D-24 — it can't be improvised at implementation time.

**R-3 — Proposed schema**, consistent with your array-of-objects pattern already used for `widgets:` in `.realm.md`:

```yaml
---
presets:
  - name: Deep
    allowlist: []            # realm allowlists merge in at resolution time (D-6)
    blocklist:
      - facebook.com
      - instagram.com
      - pinterest.com
      - x.com
      - reddit.com
      - youtube.com           # unless overridden per-Preset
    hard: [facebook.com, instagram.com, pinterest.com]
    soft: [reddit.com, x.com]
    phrase: "I am choosing distraction over my goal"
    suggested-duration-minutes: 50
  - name: Research
    allowlist: []
    blocklist: []             # inherits global default blocklist only
    hard: []
    soft: []
    phrase: "I am choosing distraction over my goal"
    suggested-duration-minutes: 25
---
```

Note this is inert at Stage 1 (Focus is Stage 2) but the parser should accept it now, same reasoning as `.realm.md`'s
`presets:`/`allowlist:` keys already being inert-but-parsed.

### 1.4 Sessions vs. D-18's authorship rule — a real tension, not just an omission

D-18 says machine-generated data goes to JSON/YAML in a `data/` subfolder; user-authored stays Markdown. But
ADR-0013 already committed Sessions to being plain vault Markdown notes specifically *for git-diff legibility and
Obsidian readability* — and Sessions are entirely machine-written. Taken literally, D-18 would move
`Core/Sessions/*.md` into `data/sessions.json`, which contradicts ADR-0013's whole point.

**R-4 — Carve an explicit exception into D-18/ADR-0011's amendment:** vault-canonical records that the design has
independently decided must stay human-legible (Sessions, Presets) are exempt from the authorship rule, even though
they're machine-written. The rule is really about *widget plumbing* (plugin → generic widget), not about every
machine-written file in the vault. Say so explicitly so a future implementer doesn't "fix" Sessions into JSON.

While here — Sessions never got a concrete line format either. Recommend the same delimited-section convention
you already use for Steward summaries (D-20), for consistency and because it's the most git-diff-friendly option
(new session = new appended block, no full-file rewrite):

```markdown
## Session — 14:32–15:22 (Coding · Deep)

- Focus minutes: 46
- Interruptions: 2
- Overrides: 0
```

### 1.5 Realm creation flow is referenced but never designed

The Welcome tab (S2-18) has a "Create a Realm" button. The `+` in the Realm tab bar (§3, §6) does the same thing.
But Q14 in brief 1 explicitly defers this ("part of UI research"), and brief 2 doesn't revisit it. This isn't a
polish item — it's a button that exists in the Stage-1 UI frame with no defined behaviour behind it.

**R-5 — Minimal Stage-1 flow, deliberately boring:** name → creates `<Name>/`, seeds `.realm.md` (default view
tokens, the six universal widgets), `Tasks.md`, `Inbox.md`, `Projects/` — i.e., exactly the S2-17 seed pattern,
parameterised by name instead of hardcoded to Coding/Studying/Writing. No template picker, no theme picker, at
Stage 1. Theme/typography selection is a config-file edit (or a Settings-panel field that writes the same
frontmatter) that can come later without changing the creation flow itself. This keeps the button functional on day
one without inventing a second onboarding surface next to the Welcome tab's honest "not a pool of invented work"
stance.

### 1.6 Repeating tasks and Yesterday's Review overlap, unaddressed

D-14/D-15 and the Repeating Task glossary entry don't intersect anywhere. A `#daily` task sits in the pool
permanently and can be committed repeatedly — it never needs *carrying*, because it isn't "left behind," it's
supposed to reappear. If Yesterday's Review surfaces it as an unchecked line needing carry/defer/complete, the user
gets a confusing prompt for a task that was never abandoned.

**R-6 — Yesterday's Review excludes lines tagged** **`#daily`/`#weekly`** **from its listing entirely.** They stay purely a
pool phenomenon. Cheap rule, and it removes a UX confusion nobody would catch until a real user hit it in week one.

### 1.7 No note-naming / collision policy

Nowhere is it decided what happens when a Project name collides with an existing folder (S2-1 says "offer to open
it instead" — good, that's decided), but general note creation (new note in a Realm, daily note edge cases like
double-open at midnight boundary) has no stated collision or illegal-character policy. Minor but a genuine Stage-1
implementation blocker — someone will hit `Note/Note.md` vs `Note.md` path ambiguity or a colon in a Windows
filename in the first week of dogfooding.

**R-7** — adopt the boring cross-platform-safe rule: strip `< > : " / \ | ? *` and control characters from
user-entered titles when deriving a filename; on collision, suffix ` 2`, ` 3`, etc. (Obsidian's own convention) —
free consistency with the tool you've already promised the vault stays legible to.

### 1.8 Daily note template is undefined

Every other seeded artefact (`.realm.md`, `Tasks.md`, `Inbox.md`, project `index.md`) has a template. The daily
note — the single most-opened file in the app — doesn't.

**R-8 — Proposed minimal template**, no frontmatter (the date is already the filename, and an empty frontmatter
block on the most-created file in the vault is needless churn):

```markdown
# 2026-09-19

## Plan

## Notes
```

`## Plan` is where committed tasks land (via block-ID copy, per D-13); `## Notes` is free scratch space. Nothing
parses these headers — same "convention, not parsed" stance as the Project template's `## Tasks`.

### 1.9 Confirm, don't just carry forward, the four still-open items

Items 1–4 in brief 1 §12 and the four in brief 2 §5 overlap almost entirely and should be merged into one list so
they don't drift into two different "open items" ledgers across two documents. Recommend brief 2's list supersedes
brief 1's on the next edit, since it's a superset.

***

## 2. File formats — what should be Markdown, YAML, or JSON

Your instinct to question this is right — you've actually already got a working rule from D-18 (authorship
determines format), it's just been applied inconsistently. Here's every file type in the design, with a
recommendation and a one-line reason.

| File                                                                           | Format                                    | Reasoning                                                                                                                                                                                      |
| ------------------------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.realm.md`                                                                    | Markdown + YAML frontmatter               | Already decided, correct — user-authored, hand-editable, Obsidian-legible.                                                                                                                     |
| `Core/Presets.md`                                                              | Markdown + YAML frontmatter               | Same class as `.realm.md`: structured but user-tunable. See R-3.                                                                                                                               |
| `Tasks.md`, `Inbox.md`                                                         | Plain Markdown                            | No structure beyond checklist/blockquote grammar — YAML would be actively worse to hand-edit.                                                                                                  |
| Project `index.md`                                                             | Markdown + YAML frontmatter               | Structured fields (`status`, `deadline`) alongside free prose — exactly frontmatter's job.                                                                                                     |
| Daily notes                                                                    | Plain Markdown, **no frontmatter**        | Date lives in the filename; adding frontmatter to the highest-churn file type buys nothing at Stage 1. (R-8)                                                                                   |
| `Core/Sessions/*.md`                                                           | Markdown, delimited sections              | Machine-written but a *vault-canonical record* — exempted from the JSON/YAML default per R-4.                                                                                                  |
| `data/video-spot.md` and future plugin outputs                                 | Markdown + YAML frontmatter               | Already how you've spec'd it (S2-9) — this is the right model for *every* future plugin output, not just this one. Keep `data/` as the universal "machine wrote this, don't hand-edit" signal. |
| `plugins.json`                                                                 | JSON                                      | Not vault content in the Obsidian sense — it's a manifest the Service parses on watch, closer to `package.json` than to a note. No prose ever belongs here.                                    |
| Data Contract *definitions* (the schema each generic widget validates against) | JSON Schema, shipped in `packages/shared` | These are code, not vault content — a plugin author needs machine-checkable validation (H-9's "contract validation before any widget reads it" rail), not a Markdown description. See §4.1.    |
| OS-level config (vault path, dev/prod flag, port prefs — S2-14)                | JSON                                      | Outside the vault entirely, never opened in Obsidian, purely programmatic. TOML would also work; JSON needs zero new dependency.                                                               |
| `.ascend/` SQLite                                                              | SQLite (obviously)                        | —                                                                                                                                                                                              |
| `logs/service.log`                                                             | Plain text                                | Standard rotation, nothing to gain from structure here.                                                                                                                                        |
| `CLAUDE.md`, ADRs, `DESIGN.md`, `IMPLEMENTATION.md`, `CONTEXT.md`              | Markdown                                  | Prose docs, no change needed.                                                                                                                                                                  |

**The rule to write down explicitly** (this is what's actually been missing — not the individual choices, which
are mostly right, but the *stated principle* that would let a future contributor decide a new file's format without
asking): *if a human is expected to open and hand-edit it, or Obsidian needs to render it, it's Markdown, frontmatter
optional. If it's Service-internal plumbing never meant for a human's eyes, it's JSON. The one deliberate exception
is machine output the design wants humans to casually audit — plugin data and Session records — which stays
Markdown precisely so a suspicious user can* *`cat`* *it.* Worth adding this paragraph verbatim near D-18 in
`IMPLEMENTATION.md` §5.

### 2.1 Note-centricity — what should be UI-only vs. note-editable

You asked specifically about this, and it maps cleanly onto the format table above:

* **Note-editable today, and should stay that way:** task grammar (checkboxes, reminders, tags, block IDs,
  subtasks), `.realm.md` widget order/visibility, Presets, project metadata, Video Spot config. All of these are
  frontmatter or checklist syntax a technical user can hand-edit in Obsidian with zero app running — this is the
  design's actual differentiator and D-17's decoration-only rule is what protects it. Don't erode it.

* **UI-required, correctly:** Dungeon start/stop (it's a runtime action, not data), block-ID generation (must be
  collision-checked against the index, not something a human should hand-type), git conflict resolution, the
  Task Widget's destination picker (R-1 makes this simpler, not richer).

* **The gap:** nothing currently guarantees that a Settings-panel edit to `.realm.md` (e.g., dragging a widget to
  reorder it) writes back through the *same* atomic-write path a hand-edit would trigger a re-index on. If the UI
  ever gets its own in-memory representation of `.realm.md` that only flushes on "Save," you'll get the exact
  split-brain bug PORTING.md already warns about (`HomeMiddle.tsx`'s hardcoded `0`). **R-9 — any Settings-UI control
  that touches a note-backed config file should write the file immediately (debounced), never hold local-only
  state.** This is really just D-17's corollary applied to config instead of task actions, but it's worth stating
  as its own rule since it's the one place a UI team might reach for React state as the source of truth out of
  habit.

***

## 3. Widget system — sensible, or missing something?

### 3.1 The taxonomy itself (S2-11) is the right shape

Universal/Specialised/Generic, with the explicit "one signature widget per Realm, not a pile of panels" principle,
is a good defence against the thing that kills tools like this — every Realm slowly accreting the same six widgets
until nothing feels distinct. Keep resisting requests to add Specialised widgets; push them to Generic
configuration first and only promote if a Generic widget genuinely can't express the need (Flashcards earned
Specialised status because spaced-repetition state isn't expressible as "read this file," not because flashcards
are popular).

### 3.2 Persona coverage

| Persona                          | Fit today                                                                                                                                                                                                                      | Gap, if any                                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Developers**                   | Strong — Repo Status, GitHub plugin, Projects-as-folders sits naturally next to a codebase.                                                                                                                                    | None structural.                                                                                                                                           |
| **Students**                     | Strong — Flashcards, Sources (`#source`), Reading queue candidate.                                                                                                                                                             | Citation manager is a named *candidate* plugin, correctly deferred — fine.                                                                                 |
| **Researchers**                  | Partial, and the design says so itself ("Zettelkasten — partial... daily-note gravity pulls against it," S2-10). Backlinks widget + FTS (stage 6) cover retrieval; nothing covers *discovery* (seeing unexpected connections). | See R-10.                                                                                                                                                  |
| **Writers**                      | Strong — Drafts, Word Count, the note-centric editor is the whole point for this persona.                                                                                                                                      | None.                                                                                                                                                      |
| **Clergy / devotional use**      | Named explicitly (Prayer Realm, Ascension Presents) and works via Video Spot.                                                                                                                                                  | See R-11 — the "spot" pattern is more valuable generalised.                                                                                                |
| **Business / ops**               | Decent — Schedule strip, Calendar plugin, Goals.md, Week-at-a-glance.                                                                                                                                                          | Nothing purpose-built for OKR-style numeric tracking, but Chart widget over a frontmatter series already covers this generically — correctly left generic. |
| **Hobbyists / gamers / general** | Workable via Generic widgets only (Gallery for a crafts/photography Realm, Chart for a backlog-completion Realm, Query List for a `#playing` tag).                                                                             | No dedicated on-ramp — see R-12.                                                                                                                           |

**R-10 — Researchers.** A "Note Graph" widget (backlink index rendered as a force-graph, reading the same index
`MetadataIndexer` already builds) isn't a Notion-style block — it's a Query List/generic widget reading existing
data differently, so it doesn't violate ADR-0011 or D-17. Not a Stage-1 blocker; worth adding to the S2-12 catalogue
list as a Stage-5-or-later candidate alongside Backlinks, since Backlinks already gives you half the data model.

**R-11 — Generalise Video Spot's** ***pattern*****, not its scope, for Stage 3+.** The valuable idea in S2-8/S2-9 isn't
"YouTube embed" — it's *single item, rotating on a schedule, sitting in the Realm* (a "Spot"). That's exactly what a
clergy user wants for verse-of-the-day, what a language learner wants for word-of-the-day, what anyone wants for
quote-of-the-day. Recommend the Data Contract for Video Spot be designed (per S2-13's own instruction to design
contracts before the widget ships) as `spot-v1` — `{item, metadata, published, seen}` — generic enough that a
Markdown Query List *and* the YouTube plugin can both satisfy it. Video Spot becomes the first implementation of a
"Spot" contract, not a one-off. Cheap to do now, expensive to generalise after the video-specific frontmatter keys
(`channel`, `watched`) have calcified into the only shape ever tested.

**R-12 — Hobbyists/gamers have no on-ramp, not no capability.** The system can do it (Gallery + Query List + Chart
cover almost anything), but "create a Realm, hand-edit `.realm.md`" is a much colder start than "Coding ships with
Repo Status already wired." This isn't a widget gap, it's a **Realm template gap** at creation time (R-5 above
deliberately kept Realm creation template-free for Stage 1 simplicity — that's the right call for Stage 1, but flag
it as the thing to revisit once Realm creation gets richer: a small set of starter `.realm.md` presets — "Tracking
board," "Reading list," "Media log" — each just a pre-filled Generic-widget configuration, no new code).

### 3.3 Is anything currently *too much*?

Not structurally — the catalogue is disciplined and the taxonomy actively prevents bloat. The one place to watch is
the Task Widget's capture friction (S2-5's own "five keystrokes vs two" admission). The design already names a
fallback (a one-line quick-input on the Pool) but defers it "unless needed." **R-13 — build the fallback at Stage 1
alongside the Task Widget, not after.** Capture friction is exactly the kind of thing that kills daily-driver
adoption in week one, before anyone reports it as needed — by the time it's "needed" per usage data, the habit has
already failed to form. It's cheap (a single always-current-Realm input, no destination picker) and the design
already scoped it precisely enough to build in parallel with the Task Widget rather than as a follow-up.

> **Status: resolved — superseded by the settled Stage 1 fallback contract.** The Pool quick-input is included at Stage 1 and always writes to the current Realm’s `Tasks.md`; only its default visibility remains open.

***

## 4. Data contracts and structures

### 4.1 Generic widget Data Contracts — concrete shapes

Right now "versioned data contract" is named a dozen times but never instantiated. Since Widgets and Plugins are
explicitly meant to never share code (§7.1), the contract *is* the entire interface — it needs to exist as an
actual schema before Stage 5 (when Generic widgets ship), and honestly before Stage 1 ends, since **Projects**
(shipping at Stage 1) is already a Query List instance.

Proposed shape — every contract carries the same envelope, versioned independently per widget type:

```jsonc
// packages/shared/contracts/query-list-v1.schema.json
{
  "contract": "query-list",
  "version": 1,
  "query": {
    "type": "folder" | "tag" | "checklist",
    "value": "string"          // folder path, tag name, or checklist filter expression
  },
  "display": {
    "fields": ["title", "status", "open_task_count"],  // which indexed columns to render
    "sort": "mtime" | "title" | "created"
  }
}
```

```jsonc
// packages/shared/contracts/chart-v1.schema.json
{
  "contract": "chart",
  "version": 1,
  "source": {
    "kind": "frontmatter-series" | "markdown-table",
    "path": "string",           // note path
    "key": "string"             // frontmatter key, if frontmatter-series
  },
  "display": { "type": "line" | "bar", "unit": "string" }
}
```

```jsonc
// packages/shared/contracts/spot-v1.schema.json   — see R-11
{
  "contract": "spot",
  "version": 1,
  "item": { "title": "string", "url": "string?", "body": "string?" },
  "published": "ISO-8601",
  "seen": "boolean"
}
```

`Gallery` and `Embed` need no schema beyond a path/URL — they're intentionally the thinnest contracts, which is
correct, not a gap.

**Validation belongs in the Service, at write time from a plugin and at read time for a widget** (H-9's rail 2) —
recommend `ajv` or similar against these JSON Schemas, run in the plugin's isolated process before its output is
accepted, and again by the widget-serving endpoint before the payload reaches the app tab. This gives you H-9's
"contract validation before any widget reads it" as an actual mechanism, not just a stated rail.

### 4.2 SQLite v1 schema — a starting draft

`IMPLEMENTATION.md` names this as one of the four frozen contracts (D-24) but never drafts it. A rough first pass,
enough to unblock the migration-file work in S2-22:

```sql
-- meta: schema version + small key/value cache
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- realms: mirrors .realm.md, rebuildable
CREATE TABLE realms (
  id            TEXT PRIMARY KEY,   -- slug, e.g. "coding"
  path          TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL CHECK (kind IN ('realm','core')),
  config_json   TEXT NOT NULL,      -- parsed .realm.md frontmatter, cached
  updated_at    INTEGER NOT NULL
);

-- notes: one row per Markdown file, rebuildable from disk
CREATE TABLE notes (
  path          TEXT PRIMARY KEY,   -- forward-slash, vault-relative
  id            TEXT UNIQUE,        -- R-2's frontmatter UUID, nullable only for legacy notes until the one-time migration completes
  realm_id      TEXT REFERENCES realms(id),
  title         TEXT,
  frontmatter_json TEXT,
  tasks_enabled INTEGER NOT NULL DEFAULT 1,   -- false if `tasks: false`
  mtime         INTEGER NOT NULL,
  hash          TEXT NOT NULL       -- content hash, for stale-vs-changed checks
);
CREATE INDEX idx_notes_realm ON notes(realm_id);

-- tasks: checklist lines, indexed regardless of file (source or daily-copy)
CREATE TABLE tasks (
  rowid         INTEGER PRIMARY KEY,
  block_id      TEXT NOT NULL,      -- NOT unique — daily copies share it (D-14)
  note_path     TEXT NOT NULL REFERENCES notes(path),
  parent_block_id TEXT,             -- subtask nesting (S2-7)
  level         INTEGER NOT NULL DEFAULT 0,  -- 0..2, flattened below that
  role          TEXT NOT NULL CHECK (role IN ('source','daily-copy')),  -- see note below
  text          TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('open','done','deferred')), -- [ ] [x] [>]
  reminder_time TEXT,               -- HH:MM or null
  carried_count INTEGER NOT NULL DEFAULT 0,
  line_no       INTEGER NOT NULL
);
CREATE INDEX idx_tasks_block ON tasks(block_id);
CREATE INDEX idx_tasks_note ON tasks(note_path);

-- backlinks, for D-19's rekey-by-reference and the Backlinks widget
CREATE TABLE backlinks (
  source_path   TEXT NOT NULL,
  target_path   TEXT,               -- resolved, nullable if broken link
  target_id     TEXT,               -- resolved via R-2 uuid if target has one
  raw_target    TEXT NOT NULL       -- as written, for broken-link display
);

-- chat: keyed by note id where available, else path (D-19)
CREATE TABLE chats (
  id            TEXT PRIMARY KEY,
  note_path     TEXT NOT NULL,
  note_id       TEXT,               -- R-2 uuid, nullable
  created_at    INTEGER NOT NULL
);
CREATE TABLE chat_messages (
  chat_id       TEXT NOT NULL REFERENCES chats(id),
  role          TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content       TEXT NOT NULL,
  ts            INTEGER NOT NULL
);

-- fts5, over note bodies (stage 6, but schema should exist from v1 to avoid a later migration)
CREATE VIRTUAL TABLE notes_fts USING fts5(path UNINDEXED, body);

-- tab log: stage 2, per-session only, never committed (ADR-0013)
CREATE TABLE tab_log (
  session_id    TEXT NOT NULL,
  url           TEXT NOT NULL,
  title         TEXT,
  entered_at    INTEGER NOT NULL,
  left_at       INTEGER
);
```

A few structural notes worth flagging explicitly:

  * **`tasks.block_id`** **deliberately has no uniqueness constraint.** This is the direct consequence of D-14
    (repeating tasks and daily copies can share an ID); Reading B is settled, so there is no mirror role. Do not add a unique constraint later without revisiting that decision.

* **`realms`,** **`notes`,** **`tasks`,** **`backlinks`,** **`notes_fts`** **are entirely rebuildable** from the vault — the design's
  own stated invariant ("all of it is a cache," §4). `chats` and `tab_log` are the two tables that are *not*
  rebuildable, which is exactly why ADR-0013 pulled Sessions out into vault files instead of leaving them as rows —
  worth literally commenting that distinction in the schema file itself (`-- REBUILDABLE` / `-- NOT REBUILDABLE`
  section headers) since it's a load-bearing property for your rescan/rebuild story and a schema file is where a
  future contributor will actually be looking when they add a table.

* **Projects need no dedicated table.** "Which project does this task belong to" (S2-4) is answerable as
  `note_path LIKE '<realm>/Projects/%'` at query time — adding a `projects` table would just be a second source of
  truth for something the path already encodes, and the design has already rejected that pattern once (projects
  moved *away* from being their own construct into being folders precisely to keep path as the single truth,
  S2-1). Don't undo that by adding a table for it.

***

## 5. Summary of new recommendations

| ID   | One line                                                              | Blocks                                |
| ---- | --------------------------------------------------------------------- | ------------------------------------- |
| R-1  | **Resolved — superseded by ADR-0022.** Resolve S2-6 as Reading B (no dual-write) | ADR-0022 |
| R-2  | **Resolved — superseded by the settled migration contract.** Add `id:` UUID to note frontmatter at creation | D-19, chat rekey |
| R-3  | Concrete `Core/Presets.md` schema                                     | ADR-0018, Stage 2                     |
| R-4  | Exempt Sessions/Presets from D-18's JSON-for-machine-output rule      | ADR-0011 amendment                    |
| R-5  | Minimal Stage-1 Realm-creation flow (no template picker)              | Welcome tab, `+` button               |
| R-6  | Yesterday's Review excludes `#daily`/`#weekly` lines                  | Yesterday's Review widget             |
| R-7  | Filename sanitisation + collision rule                                | Vault write layer                     |
| R-8  | Daily note template (no frontmatter)                                  | Daily note creation                   |
| R-9  | Config-editing UI must write through the same file path as hand-edits | Settings panel                        |
| R-10 | Note Graph as a future Generic-widget candidate                       | Catalogue (S2-12), not Stage 1        |
| R-11 | Generalise Video Spot into a `spot-v1` contract                       | ADR-0023, before Stage 3 widget build |
| R-12 | Starter `.realm.md` templates for non-dev personas                    | Post-Stage-1 Realm creation           |
| R-13 | **Resolved — superseded by the settled fallback contract.** Build the Pool quick-input fallback *with* the Task Widget, not after | Stage 1 (S2-5) |

None of these are large. All of them are the kind of thing that's cheap now and expensive once `ported/` code and
real user data exist on top of the current shape — which is exactly the criterion your own docs use everywhere
else to decide what gets settled early.
