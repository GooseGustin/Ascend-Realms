# Ascend Realms — Session 2 Decisions & Implementation Brief

**Scope.** This document records only the decisions made in the **second planning session** (2026-09-19). It is a companion to the first session brief, which already recorded decisions from 2026-09-18 (security, Service discovery, Presets ownership, task grammar, git policy, build system, repository boundaries, stage plan, and the `.realm.md` drafts). Those are **not repeated here** — this document assumes the first brief is authoritative for them and only adds or amends.

**How to read it.**

- **Firm decisions** were explicitly approved by the user.
- **Working defaults** were proposed by the assistant, not objected to, and stand unless the user says otherwise.
- **Open items** are still awaiting the user's answer.
- Each decision has an ID (`S2-n`), the question, the answer, the reasoning, and what documents it affects.

**One item blocks finalisation:** `S2-6` (Task Widget dual-write) has two readings and the user has not chosen. Everything else can be written up now.

> **Historical status: superseded.** This sentence records the Session 2 state. The later Stage 1 review resolved S2-6 as Reading B; ADR-0022 and the current design and implementation now use the accepted no-dual-write contract. The original wording is retained for provenance.

---

## 1. Summary

This session changed four things and confirmed a fifth.

1. **Projects become folders**, not notes tagged `#project`.
2. **Task capture is split from task display** — a new Task Widget is the sole capture surface; the Task Pool becomes read-and-act only.
3. **Video Spot replaces the video feed** — one video at a time, changing on a schedule, fetched by the Service from YouTube's public RSS.
4. **Subtask** becomes a first-class term.
5. **Ascend has a flavour of productivity system but does not impose one** — stated honestly rather than implied.

It also settled the widget taxonomy (universal / specialised / generic) and named a small plugin shortlist.

**Six new ADRs** are required. **No previously-agreed decision is reversed** — the earlier brief stands.

---

## 2. Decision log

### 2.1 Projects

**S2-1 — Are projects folders or notes? [Firm]**

- **Answer:** **Folders.**

  ```
  <Realm>/Projects/<Project Name>/
  ├── index.md                ← the project's main note, from a template
  ├── <user files...>         ← free-form: research, mockups, meeting notes
  ```

  - A project is a **direct child folder** of `<Realm>/Projects/`. The folder name is the project name.
  - **`index.md`** is the project note. It sorts first and is the obvious landing file.
  - Frontmatter carries `project: true` for portability, but **the folder path is authoritative**. The Projects widget enumerates folders, not tags.
  - Supporting files are free-form.

- **Why:** A folder lets the user put real material next to the plan (mockups, research notes, meeting minutes) without those becoming sub-items of a single note.
- **Rejected:** the earlier "project is a Note tagged `#project`, no file type, no table." That was zero-ceremony; the folder earns its structure.
- **The `#project` tag is not deleted, just demoted.** It still works to tag a note as project-related. It is no longer how the widget finds projects.
- **Creation flow:** a **+ Project** button in the left sidebar → overlay for *Project name* and *Realm* (defaults to current) → creates `<Realm>/Projects/<Name>/index.md` from the template → opens it. If the folder exists, offer to open it instead of overwriting.
- **Affects:** New ADR-0021. `DESIGN.md` §3, §5. `CONTEXT.md` Project entry. `IMPLEMENTATION.md` project template.

**S2-2 — Are nested folders subprojects? [Firm]**

- **Answer:** **No.** Only direct children of `<Realm>/Projects/` are projects. Anything nested is a regular subfolder, **even if it contains its own `index.md`**. The name `index.md` carries no special meaning below the project root. No `project: true` check on nested folders — path is the truth.
- **Why:** User's explicit clarification. Prevents accidental nested projects and keeps the widget's enumeration trivial.
- **Affects:** ADR-0021.

**S2-3 — Project index template. [Working default]**

- **Answer:**

  ```markdown
  ---
  project: true
  realm: Coding
  created: 2026-09-19
  deadline:
  status: active
  ---

  # <Project Name>

  ## Description

  ## Deadline

  ## Tasks

  - [ ]

  ## Notes
  ```

  The `## Tasks` header is a convention, not parsed. **`status:` is deliberately omitted from behaviour** — status, progress bars, and project analytics belong to stage 5. It appears in the template so the field exists when stage 5 arrives, but nothing reads it at stage 1.
- **Affects:** `IMPLEMENTATION.md`.

**S2-4 — What is a task's "project"? [Firm]**

- **Answer:** Which **folder** the task's containing note sits under. The Projects widget counts open tasks across the entire project folder, not one specific note.
- **Why:** Cleaner than the old "task inside the tagged note" rule, and the Task Pool picks up folder projects unchanged, because they are just notes in subfolders.
- **Affects:** ADR-0021.

---

### 2.2 Task capture

**S2-5 — Is the Task Widget separate from the Task Pool? [Firm]**

- **Answer:** **Yes.** The **Task Pool is read-and-act only. The Task Widget is the sole capture surface.**

  **Task Pool** (changes):
  - Click to commit, `x` to remove, expand nested lines, group by note or project.
  - **No input.** The old line in `DESIGN.md` §5 ("an input to add") is deleted.
  - Optionally hides mirror lines produced by dual-write (see S2-6).

  > **Historical notice:** This mirror-line wording reflects the pre-resolution S2-6 discussion; it is superseded by the accepted no-dual-write contract.

  **Task Widget** (new):
  - Universal widget — appears in every Realm by default, order configurable in `.realm.md`.
  - Capture only. Name field, destination picker, submit. No completion, no removal, no editing.
  - Destination picker options:
    - Current Realm's `Tasks.md` (default)
    - Any other Realm's `Tasks.md`
    - A specific project (`<Realm>/Projects/<Name>/index.md` under `## Tasks`)
  - Remembers the last destination for the session.
  - Also reachable globally via a keyboard shortcut (Ctrl/Cmd+K style) that opens the widget focused as a small overlay. This is the "capture from wherever" case.

- **Trade named:** The old pool input was two keystrokes (focus, type, Enter). The Task Widget with a destination picker is more like five for the common case. **Mitigation:** the hotkey, destination defaults to the current Realm, and previous choice persists. **Fallback if it turns out to be friction:** a one-line quick-input on the pool that always writes to the current Realm's `Tasks.md`. This is deliberately not built unless needed.

  > **Historical status: superseded.** The fallback is included at Stage 1 and always writes to the current Realm’s `Tasks.md`; only its default visibility remains open.
- **Why:** User's explicit request. Splitting capture from review is the right call — the pool becomes a clean list of what is available; the widget becomes the single capture path.
- **Affects:** New ADR-0022. `DESIGN.md` §5. `CONTEXT.md` Task Widget entry.

**S2-6 — Does the Task Widget write to both `Tasks.md` and a project index? [AWAITING USER — TWO READINGS]**

Two readings were proposed. **The user did not choose.**

> **Historical status: resolved — superseded.** The user did not choose in Session 2; the later Stage 1 review resolved S2-6 as Reading B. The readings below remain historical; the accepted contract is exactly one destination and no mirror.

**Reading A (assistant's primary proposal).** The Task Widget **always** writes to `<Realm>/Tasks.md`, and **additionally** writes to the project's `index.md` when a project destination is selected. Both lines carry the same block ID; completion anywhere flips both.

| Destination selected | `Tasks.md` | Project `index.md` |
|---|---|---|
| Realm only (default) | primary line | — |
| Project | mirror line (same block ID) | primary line (same block ID) |

- **Pro:** `Tasks.md` becomes the Realm's universal capture log — a skim of every task added recently, regardless of where it is filed. The project index holds the contextual copy. Block ID links them the same way ADR-0008 links a project note to a daily note.
- **Con:** `Tasks.md` fills with mirror lines. Two mitigations: (a) the pool can filter out mirror lines by default (trivial query — same block ID as a project copy); (b) the mirror is optional via a `.realm.md` setting.

**Reading B.** The destination is **either** `Tasks.md` **or** a project index, whichever the user picks. Simpler; the destination picker has two kinds of targets.

  - **Status:** Awaiting user confirmation before ADR-0022 and `IMPLEMENTATION.md` task grammar are finalised.

  > **Historical status: superseded.** S2-6 is now resolved as Reading B; ADR-0022 and the current implementation use that contract.
- **Affects:** ADR-0022. `IMPLEMENTATION.md` task grammar.

---

### 2.3 Subtasks

**S2-7 — Is Subtask a first-class term? [Firm]**

- **Answer:** **Yes.** A **Subtask** is a nested checklist line inside a Task line, distinct from a Task, which is top-level. The parser handles up to three levels; deeper is flattened to level three.

  ```markdown
  - [ ] Write the launch email ^t7f3a2
    - [ ] Draft the subject line ^a1b2c3
    - [ ] Get approval from marketing ^d4e5f6
    - [ ] Send ^g7h8i9
  ```

  **Rules:**
  - Each nested line gets its own block ID at first commit, like any task.
  - **A parent completes only when all children complete.** Ticking the parent ticks every child; ticking the last child ticks the parent. A parent with unchecked children shows a distinct "in progress" state.
  - **A parent with unchecked children cannot be committed to a daily note** — commit the leaves or finish the parent.
  - The pool shows top-level lines by default, with an expand affordance per line. A toggle shows all nested lines flat.
  - **No subtask widget.** Nested `- [ ]` lines are handled by the indexer and displayed inline.

- **CONTEXT.md:** `Subtask` is added as a first-class term. The `_Avoid_` line on Task narrows to *todo, item, quest* (removes *subtask*).
- **Affects:** `CONTEXT.md`. `DESIGN.md` §5. `IMPLEMENTATION.md` task grammar.

---

### 2.4 Video Spot

**S2-8 — Is the video widget a feed or a single-video spot? [Firm]**

- **Answer:** **A single-video spot, not a feed.**

  **Name:** Video Spot (working name).

  **What it shows:** one embedded YouTube video, rendered inline. Same rendering path as Embed.

  **Config in `.realm.md`:**

  ```yaml
  widgets:
    - id: video-spot
      open: true
      config:
        mode: channel           # channel | playlist | fixed
        source: https://www.youtube.com/channel/UCxxxxx
        frequency: daily        # daily | on-open | manual
        exclude-watched: true
  ```

  **Three modes:**
  - `fixed` — a URL in `source`. Always the same video. (Equivalent to Embed, but named.)
  - `channel` — the next unwatched video from a channel's recent uploads.
  - `playlist` — the next unwatched video from a playlist, advancing at the configured frequency.

  **Frequency options:**
  - `daily` — one new video per calendar day.
  - `on-open` — a new pick each time the Realm tab is opened.
  - `manual` — only when the user clicks refresh.

- **Why a spot, not a feed:** The user's point is not browsing. It is *a single video, changing on a schedule, sitting in the Realm.* A feed would be a second place to look, which is exactly the friction the tab is designed to remove.
- **Use case named by the user:** a Prayer Realm with a daily video from a channel like Ascension Presents. Also a Coding Realm where the user develops project ideas and watches tech videos.
- **Affects:** New ADR-0023 (taxonomy). `DESIGN.md` §5. `CONTEXT.md` Video Spot entry.

**S2-9 — How is Video Spot populated? [Firm]**

- **Answer:** The **Service** writes the current pick to `<Realm>/data/video-spot.md` — Markdown, frontmatter-driven, user-editable:

  ```markdown
  ---
  url: https://youtube.com/watch?v=...
  title: "..."
  channel: "Ascension Presents"
  published: 2026-09-18
  watched: false
  ---

  Optional notes about today's video.
  ```

  **The Service fetches.** Not a plugin, not the Steward. A small scheduled fetch that runs when the frequency ticks over (daily at a configurable local time, default 6 AM; or on tab focus if stale for `on-open` mode). The Service already owns the clock, so this slots in without a new mechanism.

  **Data source: YouTube public RSS feeds.** No API key, no OAuth, no external account.
  - Channel: `https://www.youtube.com/feeds/videos.xml?channel_id=UC…`
  - Playlist: `https://www.youtube.com/feeds/videos.xml?playlist_id=PL…`

  Each returns the 15 most recent items — plenty.

  **The Steward's role, restated.** The user's initial instinct was that the Steward would pull the video. The cleaner answer is that the **Service** pulls it — because it is a fetch on a timer, which is exactly what the Service does. The Steward can *comment* on today's video in the brief, *suggest* one for a project in flight, or write a note about what was watched. But the Steward reading and the Service fetching are separate concerns; mixing them would make video fetching depend on a model call and a rate limit.

- **Rendering:** inline player, same as Embed. A small header above it with title and channel. A "watched" toggle. A refresh button that forces a new pick regardless of frequency.
- **Stage:** the widget ships at **stage 5** alongside the other widgets. No plugin needed.
- **Affects:** ADR-0023. `DESIGN.md` §5. `IMPLEMENTATION.md` Video Spot spec.

---

### 2.5 Productivity philosophy

**S2-10 — Does Ascend impose a productivity system? [Firm]**

- **Answer:** **No. But it has a flavour, and the flavour should be stated plainly rather than implied.**

  **What Ascend imposes (structurally):**
  1. Realms at the top.
  2. `Projects/` inside each Realm.
  3. `Tasks.md`, `Inbox.md`, `.realm.md` as seeded files.
  4. A daily note, one per day, in Core.

  Everything below is free-form: *"subfolders inside a Realm are free-form. The Realm is the only structural level Ascend imposes."*

  **What Ascend flavours (softly):**
  - A daily-note-centred workflow.
  - Tasks as unchecked checklist lines.
  - Progress by completion (the Garden).
  - Realms as long-lived areas.

  **How major systems map:**
  - **PARA** — Realms ≈ Areas; `Projects/` ≈ Projects; Resources = subfolders or a `Resources/` folder; Archive = a folder you make.
  - **GTD** — `Inbox.md` ≈ inbox; Task Pool ≈ next actions; project folders ≈ projects; tags (`@home`, `@computer`) ≈ contexts.
  - **Zettelkasten** — partial. Notes, links, backlinks, and free-form subfolders work; but the daily-note-centred gravity pulls against it.
  - **Johnny.Decimal, Bullet Journal, custom** — all work, because they are about folders and conventions, and Ascend imposes none below the Realm.

  **No settings, no modes, no "choose your framework" onboarding.**

  **`DESIGN.md` §1 gains a paragraph:**

  > Ascend is an environment, not a method. It leans towards a daily-note-centred, Realms-as-areas, task-and-progress model, which is compatible with GTD, PARA, and most systems people actually run. It does not impose one, and it does not have modes. Any method that fits in Markdown and free-form folders can be built on top, because that is all Ascend is.

  **Constraint named honestly:** making the app equally at home with Zettelkasten and GTD would require removing the daily note from the default flow and making the Task Pool optional. That would cost the very thing the first brief's D-16 was designed to protect — a plan made every morning. Keep the flavour and state it rather than trying to be neutral.
- **Affects:** New ADR-0024. `DESIGN.md` §1.

---

### 2.6 Widget taxonomy and catalogue

**S2-11 — What is the widget taxonomy? [Firm]**

- **Answer:** Three tiers. ADR-0011 is clarified by naming the tier that Flashcards already occupied.

  | Tier | Examples | Rule |
  |---|---|---|
  | **Universal** | Notes, Task Pool, Task Widget, Garden, Chat, Streaks, Analytics, Yesterday's Review, Projects, Backlinks | Ship in every Realm; order and visibility configurable |
  | **Specialised** | Flashcards (Studying), Repo Status (Coding), Word Count (Writing), Video Spot | Ship when a specific media type earns a purpose-built presentation |
  | **Generic** | Chart, Gallery, Query List, Embed | The default way to gain character without new code |

- **Why:** ADR-0011 says "a Realm gains character by configuring generic widgets, not by adding widget types." But the design already has an exception — Flashcards is a fixed type. The taxonomy names this without breaking the rule.
- **What makes the interface immersive** is not more panels — it is that each Realm's view is drastically different (background, typography, accent, widget arrangement) and that each Realm has **one signature widget only it has**. Coding has Repo Status. Studying has Flashcards. Writing has Word Count. Core has Yesterday's Review. A music player or weather widget in every Realm would dilute this.
- **Note:** A **quick-open / command palette** (fuzzy find over notes, commands, Realms) is standard and reduces friction more than any panel. It is a keyboard-triggered overlay, **not a widget**, so it does not violate ADR-0011. Not scoped for stage 1.
- **Affects:** New ADR-0023. `DESIGN.md` §3, §5 widget sections.

**S2-12 — What other widgets earn a place in the catalogue? [Working default]**

- **Answer:**

  | Widget | Built from | What it shows | Where |
  |---|---|---|---|
  | **Week at a glance** | Query List + mini Garden | This week's weekly-note goals, completion so far, what's scheduled | Core |
  | **Projects** | Query List over project folders | Every project with open/total task counts and last-touched | Universal |
  | **Backlinks** | Query List over the backlink index | What references the currently-open note | Universal |
  | **Schedule strip** | Query List over `Core/Schedule.md` | Today's events, read-only | Core |
  | **Reading queue** | Query List over `#source` | Sources with `unread` status | Studying |

  Only **Projects** ships at stage 1. The others are catalogue members that ship in their stage.
- **Affects:** `DESIGN.md` §5 widgets.

---

### 2.7 Plugin shortlist

**S2-13 — What plugins earn a place? [Firm for the named three; working default for the rest]**

Every plugin follows the email precedent: a script runs on a trigger, fetches something the user cannot easily type, and writes a Markdown file the user could read without the app. If it breaks, it breaks in a script they can run by hand.

**Named commitments (earn their place now):**

- **Email.** Fetches top unread, writes `email.md` into the Business or Coding Realm. A Query List over that file renders it. Triage means editing the file — a captured email becomes a task line, or a link to a note.
- **Calendar.** Writes to `Core/Schedule.md`, which the daily note and the Schedule strip read. **Not a calendar widget** — a calendar view would be a second place to look, exactly the friction the tab is designed to remove. The calendar feeds the plan; the plan is the daily note.
- **GitHub.** The API half of the Coding Realm's repo status. Fetches PRs, issues, CI status; writes `Coding/github.md`. Complements the local-`git` widget, which stays the primary because it needs no token.

**Candidates (named, not designed):**

- **Reference manager** (Zotero) for Studying — writes citations and abstracts as `#source` notes.
- **Reading-list enricher** — takes captured URLs from `Inbox.md` and adds title, description, OG image.
- **Task importers** (Linear, Todoist, GitHub Issues) — pulls external tasks into `Tasks.md`.
- **RSS/feed** for a Studying or Writing Realm.
- **Weather** — one line into the daily note header.
- **Focus soundscape** — plays a playlist when a Dungeon starts. Borderline; defer.

**None ship before stage 7.** The plugin *system* is stage 7. Naming them now only means the Data Contract for each widget they feed should be designed before the widget is built.

- **Affects:** `DESIGN.md` §12. `IMPLEMENTATION.md` plugin section.

---

### 2.8 Config, CLI, and operational defaults

These were proposed in the first question round of this session and not objected to. They stand as working defaults and fold into ADR-0020 alongside the security ADRs.

**S2-14 — Where does the config live? [Working default]**

- **Answer:** OS standard config directory, outside the vault.
  - Windows: `%APPDATA%\ascend\`
  - macOS: `~/Library/Application Support/ascend/`
  - Linux: `~/.config/ascend/`

  SQLite lives inside `<vault>/.ascend/` (gitignored). Only the config file (vault path, dev/prod flag, port preferences) lives in the OS config dir.
- **Why:** The config is what tells the Service where the vault is, so it cannot live inside it.
- **Affects:** New ADR-0020. `IMPLEMENTATION.md`.

**S2-15 — Dev/prod separation during dogfood. [Working default]**

- **Answer:** A `--dev` flag (or `ASCEND_ENV=dev`) switches to `%APPDATA%\ascend-dev\`, a different port range, and a separate `.ascend-dev/` inside the same vault. The prod vault is not touched.
- **Why:** If the user uses Ascend as their daily driver during stage-1 development, dev and prod must not fight over config, port, or SQLite.
- **Affects:** ADR-0020. `IMPLEMENTATION.md`.

**S2-16 — Bun version and TypeScript strictness. [Working default]**

- **Answer:** Bun: latest stable pinned in `package.json` and a `.bun-version` file. No pre-releases. TypeScript: `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`. No `any` in committed code — `unknown` with a narrowing helper instead.
- **Affects:** ADR-0020. `IMPLEMENTATION.md`.

**S2-17 — Seed content for a new Realm. [Working default]**

- **Answer:** Three files per Realm.
  - **`.realm.md`** — the config frontmatter (schema in §4.1).
  - **`Tasks.md`** — one sample line `- [ ] Add tasks here, or use the Task Widget.` (so the file is not empty on disk — an empty file is hostile to git and to Obsidian). The user deletes it.
  - **`Inbox.md`** — one line `Captured links and text land here.` No sample capture.
  - **`Projects/`** — empty directory.

  `Core/` seeds the same way, plus `Core/Daily/` and `Core/Sessions/` (empty directories), `Core/Presets.md` (with a single `Deep` Preset using the §6 default blocklist), and `Core/Profile.md`, `Core/Schedule.md`, `Core/Goals.md` (each with a header and one italic hint line). The Steward fills the Core files at stage 6; for stage 1 they exist so the layout is real.
- **Affects:** `DESIGN.md` §4. `IMPLEMENTATION.md` bootstrap.

**S2-18 — Welcome tab outline. [Working default]**

- **Answer:** Four sections, in order, all static:
  1. **What this is.** One paragraph: Ascend is a local-first workspace for focused work, organised around Realms. Notes are Markdown files on the machine; nothing is sent anywhere.
  2. **Realms.** What a Realm is; that Coding/Studying/Writing ship seeded; that the user can create more. One button: **Create a Realm** (opens the same dialog the "+" tab does).
  3. **The daily note and the pool.** Three sentences on the daily note as the plan and the pool as available work; how commit/carry/defer work. No buttons.
  4. **The Steward is coming.** One paragraph: an AI partner arrives in a later build. No call to action.

  Closable, does not reopen. Reachable from Settings if closed.
- **Affects:** `DESIGN.md` §8. Stage 1 spec.

**S2-19 — CLI surface at stage 1. [Working default]**

- **Answer:**

  ```
  ascend                       # start the Service in the foreground
  ascend --vault <path>        # first run: set the vault, then start
  ascend start                 # start in the background (detached)
  ascend stop                  # stop the running Service
  ascend status                # port, vault path, uptime, git state, index counts
  ascend config get <key>      # read a config value
  ascend config set <key> <v>  # write a config value
  ascend --help                # usage
  ascend --version             # version
  ```

  Only `ascend`, `--vault`, and `--help` are strictly needed at stage 1; the rest are cheap and worth having.
- **Affects:** `IMPLEMENTATION.md` CLI.

**S2-20 — Single-instance lock. [Working default]**

- **Answer:** One Service per config directory. A second `ascend` exits with a clear "already running on port N" message.
- **Affects:** `IMPLEMENTATION.md`.

**S2-21 — Logging. [Working default]**

- **Answer:** stdout when foreground, plus a rolling file at `<config>/logs/service.log`, 5 MB × 3 rotations. The app tab can request the last N lines via a `logs.tail` command for in-app diagnostics.
- **Affects:** `IMPLEMENTATION.md`.

**S2-22 — SQLite schema location. [Working default]**

- **Answer:** `packages/service/src/db/schema/` with numbered migration files. `bun:sqlite`, no ORM. Schema version in a `meta` table.
- **Affects:** `IMPLEMENTATION.md`.

**S2-23 — Ported files migration. [Working default]**

- **Answer:** Files move out of `ported/` as each is adapted. End of stage 1, `ported/` still holds stage-2 items (DNR blocking logic, side-panel scaffolding). End of stage 2, empty. `PORTING.md` updated as files move.
- **Affects:** `PORTING.md`.

**S2-24 — Error surface. [Working default]**

- **Answer:** A global toast system plus a persistent status pill in the app tab's header showing Service health (git state, sync state, last index time). Sync stalls use both.
- **Affects:** `IMPLEMENTATION.md`.

**S2-25 — Core has its own `.realm.md`. [Working default]**

- **Answer:** `Core/.realm.md` with `kind: core`. Same schema, same parser as Realm `.realm.md`.
- **Affects:** `IMPLEMENTATION.md` `.realm.md` schema.

---

## 3. Documents to produce

### 3.1 New ADRs

- **ADR-0020 — Config, dev/prod separation, single-instance lock, and TypeScript strictness.** Config in OS standard directories; `--dev` flag with separate config dir, port range, and `.ascend-dev/`; single-instance lock per config directory; Bun and TypeScript pins and strictness.
- **ADR-0021 — Projects are folders containing an `index.md`.** Direct child folders of `<Realm>/Projects/`; `index.md` is the project note; nested folders are never subprojects; the path is authoritative, with `project: true` as a portability fallback; the creation flow; the template; a task's "project" is which folder it sits under.
- **ADR-0022 — Task capture is separate from task display.** The Task Pool is read-and-act, no input; the Task Widget is the sole capture surface with a destination picker and a hotkey overlay; the trade named; the Stage 1 Pool quick-input fallback (included, not deferred); the dual-write question (S2-6) resolved as Reading B.
- **ADR-0023 — Widget taxonomy: universal, specialised, generic.** Three tiers with rules; clarifies ADR-0011 by naming the tier Flashcards already occupied and Video Spot joins; Video Spot as a specialised widget showing one video at a time, not a feed; the Service fetches from YouTube RSS; the `data/video-spot.md` file.
- **ADR-0024 — Ascend has a flavour and does not impose a productivity system.** What it imposes structurally; what it flavours softly; how PARA, GTD, and Zettelkasten map; the refusal to add modes; the honest constraint.

*Note: ADR-0018 and ADR-0019 were already scheduled in the first brief and are not repeated here. ADR-0020 through ADR-0024 are new.*

### 3.2 Amendments to `DESIGN.md`

- **§1** — add the flavour paragraph (S2-10).
- **§3** — add `Projects/` to the seeded structure (S2-1, S2-17).
- **§4** — add `Projects/` to the layout; confirm `Tasks.md` and `Inbox.md` split (S2-17).
- **§5** — `Tasks.md` as the pool's home note; Task Widget as sole capture surface and the pool's input removed (S2-5); Yesterday's Review widget at stage 1 (from first brief, unchanged); project folder creation flow and template (S2-1, S2-3); Subtask term and nesting rules (S2-7); Video Spot in the widget catalogue (S2-8, S2-9).
- **§5 widgets** — add Video Spot to the specialised row (S2-11); add Projects, Backlinks, Schedule strip, Reading queue, Week at a glance to the catalogue (S2-12).
- **§12** — plugin shortlist (S2-13); plugin trust posture (from first brief, unchanged).

### 3.3 Amendments to `CONTEXT.md`

- **Project** — amend. A folder inside `<Realm>/Projects/` containing an `index.md`. The folder is the project; the path is authoritative. The `#project` tag remains as a portability fallback but is not how projects are found.
- **Subtask** — new. A nested checklist line inside a Task line. Distinct from a Task, which is top-level. Remove *subtask* from the Task `_Avoid_` line.
- **Task Widget** — new. The capture surface for Tasks, distinct from the Task Pool, which reads them.
- **Video Spot** — new. A widget showing one YouTube video at a time, from a channel, playlist, or fixed URL, advancing on a configured frequency.
- **Widget tier** — new. One of three: Universal (ships in every Realm), Specialised (earns a purpose-built presentation), Generic (reads a data contract; the default way to gain character).

### 3.4 Amendments to `IMPLEMENTATION.md`

The first brief defined the sections; this session adds content to five of them.

- **Section 5 — Task grammar.** Add subtask nesting rules (S2-7). Add the settled no-dual-write Task Widget task-grammar contract (Reading B).
- **Section 7 — Projects.** New. Folder convention, `index.md` template, creation flow, "path is truth" rule, nested-folder rule, project-as-folder task counting (S2-1 through S2-4).
- **Section 8 — Config and CLI.** New. Config file location and schema, `--dev` flag, CLI surface, single-instance lock, logging (S2-14 through S2-22).
- **Section 9 — Widget taxonomy and data contracts.** New. The three tiers, the list of widgets in each, Video Spot's config and data contract (S2-8, S2-9, S2-11, S2-12).
- **Section 10 — Plugin shortlist.** New. Named three plus candidates (S2-13).

### 3.5 Amendments to `PORTING.md`

- Confirm the `ported/` migration status per S2-23.

---

## 4. Reference appendices

### 4.1 `.realm.md` frontmatter schema

```yaml
---
realm: Coding
kind: realm                  # or "core" — Core's own .realm.md uses this
view:
  background: "#0f1115"
  accent: "#7aa2f7"
  typography: mono           # mono | sans | serif
widgets:
  - id: notes
    open: true
  - id: task-widget
    open: true
  - id: task-pool
    open: true
  - id: projects
    open: true
  - id: yesterday-review
    open: true
  - id: garden
    open: false
presets:                     # inert at stage 1, populated at stage 2
  - Deep
  - Research
default-preset: Deep
allowlist:                   # inert at stage 1, populated at stage 2
  - github.com
  - stackoverflow.com
---

# Coding

Free-form body. Nothing here is parsed.
```

- `kind: realm | core` distinguishes the two.
- `presets`, `default-preset`, `allowlist` are inert at stage 1 but the parser accepts them now so the file does not change shape later.
- `widgets` is an ordered list with `open` state. Unknown widget IDs are ignored, not errors.
- All keys optional except `realm` and `kind`.

### 4.2 Stage-1 UI frame

```
┌──────────────────────────────────────────────────────────────────────┐
│  Core   Coding   Studying   Writing   +                              │  ← Realm tabs
├──────────┬───────────────────────────────────────────┬───────────────┤
│  + Proj  │  Note1  Note2  ×                          │               │
│  ────    ├───────────────────────────────────────────┤   icons       │
│  files   │                                           │   vertical    │
│  and     │           Notes widget (editor)           │               │
│  folders │                                           │  chat         │
│          │                                           │  dungeon      │
│  ────    │                                           │  ...          │
│  settings├───────────────────────────────────────────┤               │
│          │  ▸ Task Widget (accordion, open)          │               │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Task Pool (accordion, open)            │               │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Projects (accordion)                   │               │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Yesterday's Review (accordion)         │               │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Garden (accordion, stubbed at s1)      │               │
└──────────┴───────────────────────────────────────────┴───────────────┘
```

- **Realm tabs** at top, Core first, `+` for new.
- **Left sidebar**: **+ Project** button at top; file and folder tree for the current Realm below; Settings gear at bottom.
- **Main area**: Notes widget, occupying the most space. Accordion widgets below for Task Widget, Task Pool, Projects, Yesterday's Review, Garden (stub at stage 1). Order and default open/closed state declared in `.realm.md`.
- **Right rail**: thin vertical icon strip. Each icon opens a side panel. At stage 1 only Settings and (stub) Chat. Dungeon joins at stage 2, Chat at stage 6.
- **Per-Realm theming**: background, typography, colour via CSS custom properties loaded from `.realm.md`.

### 4.3 Plugin, Widget, Data Contract, API

Four things, one analogy — a spreadsheet.

- **Plugin** — a script that produces data. In spreadsheet terms, a formula that pulls numbers from somewhere.
- **Widget** — a panel in the UI that shows something. The rectangle on the screen.
- **Data Contract** — the agreed shape of the data the plugin writes and the widget reads. Without it, plugin and widget cannot talk.
- **API** — the thing the plugin calls to get external data (GitHub, Gmail, the Service's own API). The plugin's problem, not the widget's.

The design's rule: **plugins ship data, widgets read it, neither ships UI code to the other.**

### 4.4 Block IDs

Obsidian's convention: `^abc123` at the end of a line gives that line a permanent address. Another note can link to it (`[[MyNote#^abc123]]`), and the link survives rename, move, or edit around that line — the ID travels with the line, not the position.

Ascend uses this for tasks. When a task is committed from `Coding/Projects/Launch/index.md` into today's daily note:

```
Coding/Projects/Launch/index.md    - [ ] Write the launch email ^t7f3a2
Core/Daily/2026-09-18.md            - [ ] Write the launch email ^t7f3a2
```

Two lines, one ID. Tick either, the Service flips both. Without block IDs, matching would be by text, which breaks the moment a typo is fixed.

---

## 5. Items still open at Session 2

1. **S2-6 — Task Widget dual-write.** Reading A (always write to `Tasks.md`, mirror to project index when a project is selected) or Reading B (destination is either `Tasks.md` or a project index). **Blocks ADR-0022 and `IMPLEMENTATION.md` section 5.**

> **Historical status: resolved — superseded.** S2-6 no longer blocks finalisation; the later Stage 1 review resolved it as Reading B. The original open-item wording is retained above for provenance.
2. **Widget rendering vs. peculiar Markdown rendering.** User is researching whether widgets should be separate from notes or whether Ascend should render some Markdown in richer ways (Notion-style functional objects). Until decided, the widget system uses the standard Markdown-plus-frontmatter data source.

3. **Notes as the largest surface — detailed interface.** User is researching. The stage-1 UI frame in §4.2 is provisional and buildable, but fine details of tab behaviour, accordion behaviour, and per-Realm theming are open.

4. **Confirmation of the stage-1 acceptance bar and UI frame.** Confirm or amend: *"usable as the user's daily driver for a week without opening `ascend-v3`"*; and the UI shape in §4.2.

---

## 6. Cross-reference of questions raised this session

| # | Question | Decision | Status |
|---|---|---|---|
| S2-1 | Are projects folders or notes? | S2-1 | Decided |
| S2-2 | Are nested folders subprojects? | S2-2 | Decided |
| S2-3 | Project index template? | S2-3 | Working default |
| S2-4 | What is a task's "project"? | S2-4 | Decided |
| S2-5 | Is the Task Widget separate from the Pool? | S2-5 | Decided |
| S2-6 | Does the widget write to both files? | S2-6 | **Resolved** (historically **Open**) |
| S2-7 | Is Subtask a first-class term? | S2-7 | Decided |
| S2-8 | Video widget: feed or spot? | S2-8 | Decided |
| S2-9 | How is Video Spot populated? | S2-9 | Decided |
| S2-10 | Does Ascend impose a productivity system? | S2-10 | Decided |
| S2-11 | Widget taxonomy? | S2-11 | Decided |
| S2-12 | What other widgets earn a place? | S2-12 | Working default |
| S2-13 | Plugin shortlist? | S2-13 | Decided |
| S2-14 | Config location? | S2-14 | Working default |
| S2-15 | Dev/prod separation? | S2-15 | Working default |
| S2-16 | Bun/TypeScript versions? | S2-16 | Working default |
| S2-17 | Seed content? | S2-17 | Working default |
| S2-18 | Welcome tab outline? | S2-18 | Working default |
| S2-19 | CLI surface? | S2-19 | Working default |
| S2-20 | Single-instance lock? | S2-20 | Working default |
| S2-21 | Logging? | S2-21 | Working default |
| S2-22 | SQLite schema location? | S2-22 | Working default |
| S2-23 | Ported files migration? | S2-23 | Working default |
| S2-24 | Error surface? | S2-24 | Working default |
| S2-25 | Core `.realm.md`? | S2-25 | Working default |

---

**End of document.**

Historical note: at the time of this session, S2-6 blocked completion while its two readings were under review. The later Stage 1 review resolved it as Reading B, so the accepted no-dual-write contract is now authoritative; the Pool quick-input is included at Stage 1 and always writes to the current Realm’s `Tasks.md`, while its default visibility remains open. This note supersedes the apparent open status above while retaining the Session 2 wording for provenance. Everything else was decided or deferred with a stated default.