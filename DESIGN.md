# Ascend — Realms Design

**Status:** agreed in design, not yet built. Supersedes `ascend_v3_feature_list.md` and `ascend_srs_v2.md`.
**Date:** 19 September 2026

---

## 1. What Ascend is now

Ascend is a **local-first workspace for focused work, organised around Realms** — a pinned browser tab served by a small background Service on the user's machine.

A Realm is an area of work or life: Coding, Studying, Writing, Prayer or any other long-lived area the user names. Each Realm owns a folder of Markdown notes, a visual identity, an ordered widget set and its bound sources. Switching Realm changes the whole interface deliberately: the point is to prime a mental context, not to filter a list.

Everything the app knows lives in Markdown files the user owns. The app helps the user plan a day, hold focus, see what has actually been done and talk to an AI partner about it. The vault remains readable in Obsidian and to Claude Code; SQLite is a cache, not the product's memory.

**What changed from v3.** Quests, XP, levels, grades, the Pomodoro timer and the gamified economy fell to near zero while the notes vault and Daily Note remained the daily surface. The new product replaces that machinery with a notes-centred workspace. This is recorded in [ADR-0003](docs/adr/0003-ascend-becomes-a-local-first-desktop-app-around-realms.md).

> Ascend is an environment, not a method. It leans towards a daily-note-centred, Realms-as-areas, task-and-progress model, which is compatible with GTD, PARA, and most systems people actually run. It does not impose one, and it does not have modes. Any method that fits in Markdown and free-form folders can be built on top, because that is all Ascend is.

See [ADR-0024](docs/adr/0024-ascend-has-a-flavour-not-a-method.md) for the complete flavour and constraints.

---

## 2. Platform

The workspace is a **browser tab**, because most of the work happens in the browser and app switching is the friction being designed out. A tab cannot run `git`, spawn a plugin process or write the vault when it is closed, so the heavy lifting moves behind it into a background Service.

| Part | What it is |
|---|---|
| **Service** | A **Bun** program owning SQLite, the vault and its git repo, plugins, reminders and the WebSocket. It serves the React app at `http://127.0.0.1:<port>` and has no tray icon (ADR-0017). |
| **The app** | The React UI served by the Service and opened as a pinned browser tab. This is the workspace. |
| **Extension** | A minimal MV3 limb. Chrome and Edge share one adapter at first; Firefox receives an isolated adapter later. It enforces blocking, forwards Captures, hosts the Dungeon timer in a side panel and fires Reminder notifications. |
| **Pill** *(optional, deferred)* | A small always-on-top native window that may be added later for stretches of work outside the browser. It is not part of Stage 1. |

**Bun, not Tauri.** Tauri was chosen for a desktop window; once the workspace became a browser tab, the window and its justification disappeared. Bun gives the UI, Service and extension one language, `Bun.serve()` with WebSocket support, and `bun:sqlite` without a native module to compile. The measured idle footprint is accepted and recorded in ADR-0006.

**Notifications belong to the extension.** Reminders were the strongest remaining argument for a native shell. `chrome.notifications` covers them for the first browser release, and a browser is normally running. The Service has no tray icon and no fixed discovery port.

**Why not a plain desktop app.** The earlier desktop decision was wrong for this user: the workspace must be a tab. **Why not a pure extension** (what ascend-v3 already is)? That would remove the git-backed vault, the plugin escape hatch, the repository-status widget and Capture that works with no tab open.

**The Service owns the clock.** Browsers throttle timers in background tabs, so the app tab and side panel only display a countdown the Service keeps. A Dungeon survives the tab being closed.

### Localhost security

Any page the user visits can attempt `fetch("http://127.0.0.1:...")`, so localhost is hostile:

- Bind the Service to loopback only.
- Choose a random port at runtime; never expose a fixed discovery port.
- Use native messaging for Service discovery. The OS-mediated host returns `{ port, token }`; there is no discovery file and no port scan.
- Authenticate every HTTP and WebSocket route. The app tab performs a one-time token handshake and exchanges it for a loopback-bound `HttpOnly`, `SameSite=Strict` session cookie.
- Allowlist the app origin and known browser-extension origins. A hostile origin is rejected.
- Run plugins in a separate process with the vault as working directory and no network access by default.

### The blocking limb

The extension is the only component that enforces site blocking. It receives the active rules over the already-authenticated WebSocket and wakes its background worker when a Preset starts or rules change. Closing the app tab does not silently disable blocking. Chrome and Edge are the first supported browsers; Firefox support is a later isolated adapter, not a different Service-discovery design.

---

## 3. The Realm

### Realm tabs and Core

**Core** is the scope above every Realm, holding notes about the user rather than a subject: Daily Notes, long-term plans, a self-profile, a CV, Sessions and the Steward's knowledge base. It has a tab of its own, first in the bar, but is not a fourth Realm.

Realms are presented as a **tab bar**. Selecting a Realm shows that Realm's Notes. The first Realm restored on launch is the user's previous Realm; with no last Realm, the user lands in Core on the current Daily Note.

### Realm configuration

A Realm's configuration lives in a human-editable, git-versioned `.realm.md` note with YAML frontmatter:

```yaml
---
realm: Coding
kind: realm
view:
  background: "#0f1115"
  accent: "#7aa2f7"
  typography: mono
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
presets: []
default-preset: Deep
allowlist: []
---

# Coding

Free-form body. Nothing here is parsed.
```

`realm` and `kind` are required; all other keys are optional. `kind` is `realm` or `core`. `widgets` is an ordered list with an `open` state; unknown widget IDs are ignored, not errors. `presets`, `default-preset` and `allowlist` are accepted now and remain inert until Focus ships. Core has its own `.realm.md` with `kind: core`.

The indexer reads `.realm.md` and caches the parsed configuration in SQLite. The UI renders from the cache; nothing parses Markdown on render.

### Widget taxonomy

Widgets have three tiers, recorded in [ADR-0023](docs/adr/0023-widget-taxonomy-and-video-spot.md):

| Tier | Examples | Rule |
|---|---|---|
| **Universal** | Notes, Task Pool, Task Widget, Garden, Chat, Streaks, Analytics, Yesterday's Review, Projects, Backlinks | Available in every Realm; order and visibility are configurable. |
| **Specialised** | Flashcards, Repo Status, Word Count, Video Spot | Purpose-built presentation for a media type or workflow generic configuration cannot express well. |
| **Generic** | Chart, Gallery, Query List, Embed | Reads a versioned data contract; gains character through configuration rather than new UI code. |

A Realm should have one signature widget only it has: Repo Status for Coding, Flashcards for Studying, Word Count for Writing and Yesterday's Review for Core. A weather player or generic panel should not appear in every Realm.

### Project folders

A project is a **direct child folder** of `<Realm>/Projects/`. Its folder name is the project name and `<Realm>/Projects/<Project Name>/index.md` is the project note. Supporting files live beside it as free-form material.

The path is authoritative. A nested folder is a normal subfolder even if it contains its own `index.md`; nested folders are never subprojects. `project: true` is only a portability marker. The `#project` tag remains useful for manually tagging related notes, but the Projects widget enumerates folders, not tags.

A task's project is the direct project folder containing the note that holds the task line. Projects counts open tasks across the entire project folder, not just `index.md`. Creation uses **+ Project** in the left sidebar, creates the template below and opens the existing folder if it already exists rather than overwriting it.

```markdown
---
project: true
realm: Coding
created: 2026-09-19
deadline:
status: active
---

# Project Name

## Description

## Deadline

## Tasks

- [ ]
## Notes
```

`## Tasks` is a convention, not a parser requirement. `status:` is deliberately inert at Stage 1; status, progress bars and project analytics belong to Stage 5.

### What a Realm contains

Stage 1 seeds each Realm with:

| Path | Contents |
|---|---|
| `.realm.md` | Realm configuration and widget order. |
| `Tasks.md` | One sample line: `- [ ] Add tasks here, or use the Task Widget.` |
| `Inbox.md` | One line: `Captured links and text land here.` No sample capture. |
| `Projects/` | Empty directory; projects are created on demand. |

`attachments/` is created on the first image Capture in Stage 3, not at Realm bootstrap. Existing root notes move into `/Core/` wholesale; no forced classification happens before the user has used the product.

### Notes above Realms

`/Core/` holds notes that outlive any single Realm. It is always in view and part of the Steward's context. Tags handle rare genuine overlap between Realms. Core is seeded with `.realm.md`, `Daily/`, `Sessions/`, `Presets.md`, `Profile.md`, `Schedule.md` and `Goals.md`.

---

## 4. Storage

### The vault — source of truth

Markdown files on disk form a **git repository pushed to a private remote**. The remote is optional. With no remote configured, pull-rebase is a no-op, push is skipped and local commits continue on the normal timer. With a remote, the Service pulls and rebases before pushing; on conflict it halts auto-commit, leaves both versions, resolves nothing unattended and notifies.

The Service never fails quietly on anything that stops the vault being saved. A stalled sync is a Reminder-class notification through the extension plus a persistent state indicator in the app tab.

Ascend is single-user and has one vault writer. Shared work arrives as a **Bound Source** rather than a second contributor. The private remote is a deliberate reversal of v3's local-only rule; the user controls the remote and its credentials.

### Vault layout

```text
<Realm>/
├── .realm.md
├── Tasks.md
├── Inbox.md
├── Projects/
│   └── <Project Name>/index.md
└── <free-form notes and folders>

/Core/
├── .realm.md
├── Daily/
├── Sessions/
├── Presets.md
├── Profile.md
├── Schedule.md
└── Goals.md
```

Daily Notes use `Core/Daily/YYYY-MM-DD.md`. Session records use `Core/Sessions/YYYY-MM-DD.md`. Plugin and Video Spot output uses `<Realm>/data/`.

### Local database

SQLite lives in the Service under `.ascend/` (or `.ascend-dev/` in development), outside the vault and out of git history. `bun:sqlite` is used with no ORM. It holds Realm configuration, the checklist index, backlinks, FTS, Garden, chat history and the Tab Log. Every row is either rebuildable from the vault or deliberately machine-local.

Presets and Sessions are exceptions to the ordinary machine-output rule: they are vault-canonical, human-legible Markdown records and remain files even though the Service writes them. This is explicit in ADR-0011 and ADR-0013.

### Note identity

Every note has an `id:` UUID v4 in frontmatter, written once when the note is created and never rewritten. Existing notes receive a one-time, git-visible migration that adds the field without changing other content. Path remains authoritative for display, Realm membership, and project membership; `id` is a fallback key for chat rekeying and future touch analytics when a path changes.

### File formats

If a human is expected to open and hand-edit a file, or Obsidian must render it, it is Markdown with optional YAML frontmatter. Service-internal plumbing that no human should edit is JSON. The deliberate exception is machine output the design wants the user to audit casually—plugin output, Video Spot and Sessions—which stays Markdown in `data/` or the vault.

### The checklist index

A background indexer extracts frontmatter, tags, backlinks, checklist lines and `.realm.md` configuration into SQLite. It excludes `Core/Daily/`, `Core/Sessions/`, dotfile notes and any note with `tasks: false` in frontmatter. The UI reads the index rather than parsing Markdown on render.

There are no filesystem change notifications. The Service rescans on tab focus, comparing `lastModified` per file, and polls the vault root every 30 seconds for long-open-tab and plugin cases. A rebuild command repairs a stale or corrupted index.


## 5. Notes, planning and reminders

**Notes is the landing route.** There is no Home page. The main area is a file tree and tabbed CodeMirror editor. Tabs, not cards, are used because the working half of the product is note editing; cards remain a choosing surface, not an editing surface.

The editor renders standard Markdown plus frontmatter. Checkbox and tag interactions are CodeMirror decorations over ordinary Markdown, not a proprietary block format. The editor stays in the workspace tab; extension pages never receive CodeMirror merely to perform quick capture.

### Daily Note

Daily Notes are created on demand, not pre-seeded. The first explicit open or task commit creates `Core/Daily/YYYY-MM-DD.md`; existing files are reused. Each Daily Note is named by date and pinned by default. It is the plan for the day. Its Stage 1 template is:

```markdown
# YYYY-MM-DD

## Plan
- [ ] 

## Notes
```

The date in the filename is the identity; there is no empty frontmatter block on this high-churn file. `## Plan` is where committed tasks land and `## Notes` is free scratch space. The empty `- [ ] ` under Plan is a starting point for typing the day's list; a checkbox with no text is not a Task, so nothing indexes it. The headers are conventions, not parsed structure.

### Committing a task

A Task Pool line can be **committed** by copying it into today's Daily Note. The source line receives an Obsidian block ID and the daily copy carries the same ID. Ticking either copy flips both; removing a source line removes the task from the pool permanently.

Reminder syntax is a leading `HH:MM` at the start of a task line. An unparseable time is ordinary text. Carry count lives inline as `%%carried:N%%`. Repeating tasks tagged `#daily` or `#weekly` remain in the pool after commitment; they still receive an ID and write back on completion, but they opt out of removal.

### Task capture and the Task Pool

The **Task Widget** is the primary capture surface. It is universal, appears in every Realm by default, and has a name field, destination picker and submit action. It does not complete, remove or edit tasks. It remembers the last destination for the session and is reachable through a Ctrl/Cmd+K-style overlay focused on the name field.

The destination picker offers:

- the current Realm's `Tasks.md` (default);
- another Realm's `Tasks.md`; or
- a project index at `<Realm>/Projects/<Name>/index.md` under `## Tasks`.

The Task Widget writes to **exactly one** destination. A project selection does not also write a mirror into `Tasks.md`; the Pool already indexes every unchecked task line in every ordinary Realm note. A small Pool quick-input is included as a Stage 1 fallback and always writes to the current Realm's `Tasks.md`.

`Tasks.md` is the Realm's task home note. `Inbox.md` remains the destination for browser Captures; the two are deliberately not the same file.

The **Task Pool** is read-and-act only. It indexes unchecked task lines from ordinary Realm notes, excludes Daily Notes, Sessions and dotfile notes, groups by note or project, and expands nested lines. It offers commit, complete and remove actions but no input of its own.

### Subtasks

A **Subtask** is a nested checklist line inside a Task line. The parser handles up to three levels; deeper nesting is flattened to level three.

```markdown
- [ ] Write the launch email ^t7f3a2
  - [ ] Draft the subject line ^a1b2c3
  - [ ] Get approval from marketing ^d4e5f6
  - [ ] Send ^g7h8i9
```

Each nested line gets its own block ID at first commit. A parent completes only when all children complete; ticking the parent ticks every child and ticking the last child ticks the parent. A parent with unchecked children cannot be committed to a Daily Note; commit the leaves or finish the parent. The pool shows top-level lines by default and offers a flat nested-line view. There is no subtask widget.

### Yesterday's Review

Yesterday's Review is a Stage 1 widget that lists yesterday's unchecked lines with complete, defer, carry and remove actions. It is Steward-free and works offline. It excludes lines tagged `#daily` or `#weekly`, which belong to the Pool as repeating work and should not be offered as abandoned carry-over. The Steward may narrate the review later, but does not own the mechanism.

### Goals

Periodic goals get periodic notes: `Core/Weekly/YYYY-Www.md` and `Core/Monthly/YYYY-MM.md`. Standing goals live in `Core/Goals.md`. A single file would force either destructive overwrite or unbounded accumulation, so dated notes parallel Daily Notes.

---

## 6. Focus

Presets are user-level and live in `Core/Presets.md`; a Realm does not own a copy. The Stage 1 schema is:

```yaml
---
presets:
  - name: Deep
    allowlist: []
    blocklist:
      - facebook.com
      - instagram.com
      - pinterest.com
      - x.com
      - reddit.com
      - youtube.com
    hard: [facebook.com, instagram.com, pinterest.com]
    soft: [reddit.com, x.com]
    phrase: "I am choosing distraction over my goal"
    suggested-duration-minutes: 50
---
```

At Dungeon start the effective rules resolve in this order:

1. the global default blocklist;
2. the Realm allowlist union the selected Preset allowlist; and
3. everything else, blocked hard or soft according to the selected Preset.

The Dungeon launcher shows the effective allowlist before the run begins. The Preset may suggest a duration but does not own one.

A Dungeon run creates a Session record with start, end, focus minutes, Realm, Preset, interruption count and override count. Sessions are appended as delimited Markdown sections to `Core/Sessions/YYYY-MM-DD.md`, for example:

```markdown
## Session — 14:32–15:22 (Coding · Deep)

- Focus minutes: 46
- Interruptions: 2
- Overrides: 0
```

Sessions are machine-written but vault-canonical and human-legible. The Tab Log remains SQLite-only and disposable; it is not part of a Session note.

Focus, the extension blocking limb, side panel, reminders and Session capture are Stage 2. The Service owns the timer; the browser only displays it.

---

## 7. Progress

No XP, levels or grades. Progress is completion and focus, not a game economy.

The **Garden** is a per-Realm heatmap. Its default fill is completed tasks; a toggle can show focus minutes. A day of real work with sloppy bookkeeping may render as a dead square, and that tradeoff is accepted. **Streaks** are always per Realm, never global. **Analytics** shows focus minutes as the time spine, with session counts, interruptions, blocked attempts and completed tasks as texture. Quality Score is dropped; interruption and override counts are shown directly.

Garden, Streaks and Analytics ship at Stage 5, after there is data worth charting. Project status and progress bars are also Stage 5; the `status:` field in a project template is reserved for that future.

---

## 8. The Steward

The AI partner is named **Steward** because it manages plans, notes and schedule and serves the user. It is an assistant with app-driven retrieval, not an agent: one model call per request, with the app choosing context and the model returning text. It does not run a tool-calling loop.

The Steward reads `Profile.md`, `Schedule.md`, `Goals.md`, the current week, recent Daily Notes and carry counts. It creates notes as Markdown and the app writes them; edits to existing notes are proposed as a diff for approval. It never silently rewrites a user-authored note. Cross-vault questions use SQLite FTS5 over note bodies; no embeddings are used.

Chats belong to the Note in which they were opened. Their context is that Note and its Realm, and the Note's tab is marked while one is anchored. Chat history is SQLite and is keyed first by note `id:` UUID and then by path fallback, so a rename or move can reattach the conversation instead of silently orphaning it.

### First run and Welcome

The first run lands in Core on the current Daily Note with seeded Realms and a standalone Welcome tab. The Welcome tab has four static sections in order:

1. **What this is.** Ascend is a local-first workspace for focused work, organised around Realms. Notes are Markdown files on the machine; nothing is sent anywhere.
2. **Realms.** What a Realm is; Coding, Studying and Writing ship seeded; the user can create more.
3. **The daily note and the pool.** The Daily Note is the plan and the Pool is available work; commit, carry and defer are explained.
4. **The Steward is coming.** An AI partner arrives in a later build. There is no call to action.

The Welcome tab is closable and reachable again from Settings. Realm creation is a small, deliberate flow: name, Realm (default current), seed `.realm.md`, `Tasks.md`, `Inbox.md` and `Projects/`; there is no template picker or theme picker at Stage 1.

---

## 9. Capture

Capture is a Stage 3 extension feature, not a Stage 1 task-capture feature. Right-clicking a page opens **Save to** with Realms as a submenu, current Realm first. Text is appended to the Realm's `Inbox.md` as a blockquote with source URL and timestamp. Images go to `<Realm>/attachments/`, are recompressed to WebP at roughly quality 80, capped at 1600px on the longest edge and named by the SHA-256 of the encoded bytes.

The lossy recompression is acceptable for screenshots but not for a diagram that must be zoomed; an escape hatch preserves a capture as lossless PNG. Captures are raw material for triage, so they land in `Inbox.md`, never in the Daily Note. The extension queues while the Service is unavailable and flushes on reconnect.

---

## 10. Repositories

The user codes in VS Code with Claude; Ascend does not edit code. A **Bound Repo** is `{ url, localPath }` and the Coding Realm reports on it.

Local path is primary: the Service shells out to `git status` and `git log` for branch, ahead/behind, uncommitted files and recent work. GitHub API is secondary for PRs, issues and CI. Both are stored on one record from the start so the local and hosted views do not diverge.

---

## 11. Accountability partner

The accountability partner receives a daily summary only: Realms worked, focus minutes and completion percentage. It receives no task titles, note titles or URLs. The app generates the summary; the user copies and sends it. There is no account, email, OAuth, server or recipient installation required.

A webhook was rejected as developer-only because it needs somewhere to point. A hosted relay would make a free feature scale the project's cost, so the first path is generate-and-copy. Its weakness is self-selection on good days; a revocable, view-only partner link is the later fallback when hosted infrastructure exists.

---

## 12. Plugins

`plugins.json` lives at the vault root. The Service watches it and spawns user-authored scripts with the vault as working directory. A plugin fetches something the user cannot easily type and writes Markdown data that the user could read without the app. If it breaks, it breaks in a script the user can run by hand.

Named commitments are:

- **Email:** fetch the top unread message and write `email.md` in the Business or Coding Realm; a Query List renders it and triage means editing the file.
- **Calendar:** write `Core/Schedule.md`; it feeds the Daily Note and Schedule strip, but is not itself a calendar widget.
- **GitHub:** fetch PRs, issues and CI status into `Coding/github.md`, complementing the local-git Repo Status widget.

Candidates are a Zotero reference manager, reading-list enricher, task importers, RSS/feed and weather. Focus soundscape is deferred. No plugin or plugin system ships before Stage 7. The contract for each widget they feed is designed before the widget is built.

Plugins never ship UI code to the app. Third-party widget code is never loaded into the app tab because the app holds a token to a Service with filesystem and git access.

---

## 13. What is deleted

Quests and Tasks as database tables, the XP economy, Quest Level and Ascension Level, Grades, GM difficulty validation, AntiQuests, Daily Plans and Committed Tasks as tables, `taskOrders`, the Supabase write-through sync queue and `conflictResolver`, and `ascend-backend/` are deleted or left outside the new implementation.

A quest is now a Markdown note with tags. The Daily Note is the plan. GitHub issues #1, #2, #4, #5 and #6 are superseded; #3 remains true under any future design.

---

## 14. What ports over

Only the following predecessor material is extracted. Everything else is built new.

| Module | Why it survives |
|---|---|
| `NoteEditor.tsx` | CodeMirror configuration that would otherwise be rewritten twice. |
| `FrontmatterService` | Existing frontmatter parsing, subject to the v1 vault conventions. |
| `MetadataIndexer` | Rebuilt to write SQLite and index checklist lines, backlinks and project paths. |
| `DailyNoteService` | Retargeted to `Core/Daily/`. |
| Chart components | `Heatmap365`, `Heatmap90`, `FocusHeatmap`, `AreaChart` and their small SVG helpers are pure and prop-driven. |

`VaultService`, `VisibilityTracker`, `FocusPresetService`, `background/index.ts`, `styles/tokens.css` and all other predecessor modules are not extracted by the Stage 1 boundary. The old Realm-owned Preset service is replaced by `Core/Presets.md`; the old desktop/background limb is replaced by the Service and MV3 extension packages.

`RechartsBarChart.tsx` and the old opt-in Supabase analytics module are deliberately not ported.

---

## 15. Build order

Ordered by when each piece becomes usable, not by feature grouping.

1. **Stage 1 — Local workspace spine.** Bun Service, SQLite, local git, Realm/Core bootstrap, Notes, Daily Note, Task Widget, Task Pool, Projects, Yesterday's Review, Welcome tab, config/CLI and verification. Fully local; no extension, Focus, Capture, Steward, Garden, Repo Status, plugins or account.
2. **Stage 2 — Focus.** Presets and Dungeon, Chrome/Edge extension blocking, side panel, Reminders and Session records. Firefox receives an isolated adapter when cheap.
3. **Stage 3 — Capture.** Browser context-menu text and image Capture into `Inbox.md` and `attachments/`.
4. **Stage 4 — Repository status.** Local git first, then GitHub API data for Coding.
5. **Stage 5 — Progress and specialised widgets.** Garden, Streaks, Analytics, Video Spot, Flashcards, Repo Status, Word Count and other signature widgets.
6. **Stage 6 — Steward.** Anchored chat, Core knowledge base, morning brief, evening review, FTS and BYO key.
7. **Stage 7 — Partner feed and plugins.** Generate-and-copy accountability feed, plugin system and registry.
8. **Stage 8 — Paid infrastructure.** Account, managed Steward proxy and hosted vault sync, gated on sustained use and an outside payer.

The detailed, measurable Stage 1 plan is in [`docs/stage1-product-requirements-document.md`](./docs/stage1-product-requirements-document.md).

---

## 16. How it is paid for

Ascend is free. Two hosted services carry the cost: hosted vault sync and a managed Steward tier. Neither is obligatory. A user's own git remote and own API key remain first-class, free paths.

There is no paid licence, marketplace revenue share, advertising or sale of anything derived from vault content. One subscription can cover both hosted services, with a visible monthly token budget and a fallback to the user's key or the free tier rather than a silent refusal.

The account is additive and never required. It buys billing identity, hosted storage and managed inference quota; credentials live in the OS credential store, never in the vault or SQLite. Account work is Stage 8.

---

## 17. Accepted risks

| Risk | Status |
|---|---|
| Vault content leaves the machine through a private git remote | Accepted — deliberate reversal of the v3 rule. |
| A localhost server is reachable by every page | Mitigated by loopback binding, random port, native messaging, token and origin allowlist. |
| The Bun Service idles near 110 MB | Accepted; a Rust Service rewrite is the escape hatch. |
| Captured images accumulate in git history | Mitigated with WebP recompression and content-addressed names; `attachments/` remains reviewable. |
| Free endpoints are rate-limited and unreliable | Accepted; the Steward is Stage 6 and uses app-driven bounded retrieval. |
| A browser without the extension is unblocked | Accepted for the extension's blocking role; Stage 1 has no extension. |
| Domain-level blocking is leaky | Accepted; the value is friction at the moment of impulse. |
| Garden goes dark on unticked days | Accepted; focus-minute toggle and honest bookkeeping limits remain visible. |
| Dungeon deterrents are self-administered | Watch; live partner presence is the fallback. |
| Index goes stale on external vault edits | Mitigated by focus rescan, 30-second root polling and rebuild. |
| A sync stall goes unnoticed while the tab is closed | Mitigated by halt-and-notify plus state indicators. |
| Free managed Steward cost is unbounded | Mitigated by BYO key, managed quota and visible fallback. |
| Partner check-ins self-select good days | Watch; the view-only link is the later fallback. |
