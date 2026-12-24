# Ascend Realms — build handoff

**One document.** It is the whole context an AI assistant needs to continue building this app
without reading the repository, plus the ordered work list that finishes Stage 1.

**Written:** 24 October 2026, against commit `d598e5b`. 133 tests pass, `bun run typecheck` is
clean. If the numbers below disagree with the repo, the repo is right — ask for a fresh audit.

> **Status, 25 November 2026.** T1–T12 are built. `bun run test` passes 222 service tests and
> 60 app tests; `bun run typecheck` and `bun run build` are clean. §5 below still describes the
> October code and is out of date in places. In particular, `operations.ts`, `protocol.ts`,
> `auth.ts` and `inbox.ts` are new, and the live preview in `decorations.ts` is now a
> `StateField`. What remains is the human part of T12: run `docs/stage1-dogfood-checklist.md`
> against a real vault, and decide the items in `docs/stage1-known-limitations.md` and the
> "Still open after T12" list below. The end-to-end loop is
> `packages/service/tests/e2e.test.ts`.

> **Stage 2 blocking, 28 November 2026.** Hard Blocks (#12) and Soft Blocks (#13) are built.
> The Service holds a Dungeon's rules and its Soft Block passes (`service/src/blocking.ts`,
> `dungeon.ts`) and pushes them as `blocking.rules`. The extension compiles them into
> `declarativeNetRequest` rules (`extension/src/rules.ts`). A pass is `blocking.pass
> { host, phrase }`: 10 minutes on the Service clock, one Override in the Session, pushed to
> every browser. `packages/extension/README.md` has the flow. One rule there is easy to break:
> `requestDomains` matches subdomains, so the priority order (always-blocked > allowed now >
> Hard > open pass > Soft) is what stops a pass on `google.com` from reopening a Hard
> `mail.google.com`. Change a priority only with `tests/rules.test.ts` open. Since #49 priority
> settles only two tiers naming the same host: between a parent and its subdomain the most
> specific entry wins, through `excludedRequestDomains` (`tests/resolver.test.ts`), and
> `normaliseHost` (which drops `www.`) is the only host normaliser.

---

## 0. Instructions for the assistant reading this

You cannot see the repository. You are writing files that a human will paste in. So:

1. **Work one task at a time**, in the order of §7. Do not skip ahead; each task assumes the
   previous one landed.
2. **Emit complete files**, not diffs or fragments, and name the exact path at the top of every
   file (`packages/service/src/git.ts`). If a change is genuinely a few lines inside a large
   existing file you have not been shown, say precisely what to search for and what to replace it
   with, and ask for the file if you need it.
3. **Ask for a file before modifying it.** The §6 contracts tell you the shapes; they do not tell
   you the current body of `App.tsx` (~700 lines) or `api.ts`. Request what you need.
4. **Every task ships with tests.** The human's only verification loop is `bun test` and
   `bun run typecheck`. Code the human cannot check is worse than no code. Service tests go in
   `packages/service/tests/<topic>.test.ts` using `bun:test`.
5. **TypeScript is strict**, including `exactOptionalPropertyTypes`. An optional property is
   `foo: string | undefined` in the type and is *conditionally spread* when constructing
   (`...(x ? { x } : {})`), never set to `undefined`.
6. **Do not invent vocabulary or scope.** §2 is binding. §9 is out of scope — do not build it,
   do not stub it beyond what already exists.
7. **Match the house style** in §6.5. This codebase has a voice: comments explain *why*, and
   they are written for the next person, not as labels.

---

## 1. What Ascend Realms is

A local-first workspace for focused work, organised around **Realms**. Markdown files the user
owns are the only source of truth. The UI is a pinned browser tab served by a background Service
on loopback.

A **Realm** is an area of work — Coding, Studying, Writing. Each owns a vault folder, its own
view, its own widget set, its own focus Presets, its own bound sources. Switching Realm changes
the whole interface deliberately, to prime a mental context. **Core** is a Realm-like scope above
all Realms, holding Daily Notes, Sessions, Presets, Profile, Schedule, Goals and the one Inbox.

The predecessor, `ascend-v3`, is a browser-extension app with quests, XP and levels. It lives
outside this repo, is in daily use, and must not be modified. Ascend Realms deletes the game
layer: no XP, no levels, no quests.

---

## 2. Vocabulary — non-negotiable

| Use | Never | Why |
|---|---|---|
| **Realm** — an area of work | "domain" for a Realm | `domain` means a website hostname and nothing else; the blocking code uses it that way throughout |
| **Steward** — the AI partner | "the GM", "the assistant", "Operations Partner" | |
| **Task** — an unchecked checklist line in a note | a Task table, a Task entity | there is no task table; the note is truth and the index is a cache |
| **Dungeon** — a focus run of a chosen duration, optional Preset | "session timer", "pomodoro" | a **Session** is the record a Dungeon writes |
| **Preset** — a named focus configuration | "profile", "mode" | user-level, in `Core/Presets.md` (ADR-0018) |
| **Project** — a folder with an `index.md` | a project entity | ADR-0021 |
| **Vault** — the Markdown repo on disk | "database", "workspace folder" | |

Hard rules that follow from the words:

- **The note is truth, an indexer makes it queryable, the UI reads the index.** Nothing parses
  Markdown on render. This applies to checklist lines and to `.realm.md` config alike.
- **Never write app state anywhere but the vault or the SQLite cache.** No `localStorage`, no
  IndexedDB — the Service cannot reach them and it needs Realm and Dungeon state to serve the
  WebSocket and drive the timer.
- **The vault stays legible to Obsidian and to Claude Code.** Relative Markdown links, standard
  frontmatter, free-form subfolders. No app-only conventions that break outside Ascend.
- **There are no filesystem change notifications.** Rescan on tab focus and on a 30-second poll,
  comparing `lastModified` per file.
- **Ascend is single-user and the vault has one writer.** No assignees, no shared boards
  (ADR-0010).
- **The Service owns the clock.** Browsers throttle background-tab timers; the tab displays a
  countdown the Service keeps.
- **Localhost is hostile.** Any page the user visits can probe `127.0.0.1`.

---

## 3. Architecture

A background **Service** + a browser-tab **UI** + a thin MV3 **extension** (Stage 2, not built).

**Service** — a Bun program holding all state, logic and storage, serving the UI at
`http://127.0.0.1:<random port>`. TypeScript throughout, no Rust. `Bun.serve()` for HTTP and
WebSocket, `bun:sqlite` for the cache, `Bun.spawn` for git and plugins. Starts at login, **no tray
icon** (ADR-0017).

**Storage in two layers:**

1. **The vault** — Markdown on disk, a git repo pushed to a private remote. The source of truth.
   Sessions and Presets are files here too (ADR-0013).
2. **SQLite** at `<vault>/.ascend/ascend.sqlite` (`.ascend-dev/` in development), gitignored.
   Purely a **cache**: Realm configs, the checklist index, FTS, blocks, pins, chat history, the
   Tab Log. Either rebuildable from the notes or deliberately machine-local. A schema version bump
   drops the rebuildable tables and rebuilds from the vault — the cheap correct move for a cache,
   and it exercises the rebuild path on every bump.

Service *configuration* lives outside the vault, in the OS app-data directory
(`%APPDATA%/ascend/`, `~/Library/Application Support/ascend/`, `~/.config/ascend/`;
`ascend-dev` in development) and holds `config.json`, the lock file and `logs/service.log`.

**Auth, as implemented.** Serving the app document sets an `HttpOnly`, `SameSite=Strict`,
loopback-bound session cookie. Browsers are identified by `Origin` (unforgeable); the allowlist is
the app origin plus known `chrome-extension://` IDs. Non-browser clients send no `Origin` at all
and authenticate with the token from the lock file. `/api/handshake` rejects a hostile origin with
a 401, no CORS headers and no token in the body. An allowed `Origin` narrows access but is never a
credential by itself: every route and the upgrade also need the session cookie or the CLI token
(the extension's upgrade spends a one-time token instead), and a `Host` other than
`127.0.0.1:<port>` or `localhost:<port>` is refused (issue #55, IMPLEMENTATION.md §3). In
development, Vite serves the document, so its proxy presents the dev origin, and adds the CLI token
to `/api/handshake` only, which `scripts/dev.ts` passes in as `ASCEND_DEV_TOKEN`.

**Service discovery** for the extension is OS-mediated native messaging, returning
`{ port, token }` — no fixed port, no port scan, no readable discovery file (ADR-0019).

---

## 4. Repo layout

```text
ascend-realms/
├── CLAUDE.md          agent guidance
├── CONTEXT.md         the glossary; the _Avoid_ lines are not suggestions
├── DESIGN.md          the agreed design, ~50 decisions with rejected alternatives
├── IMPLEMENTATION.md  the implementation reference: protocol, security, vault conventions
├── PORTING.md         what came from the predecessor and what must change
├── HANDOFF.md         this file
├── docs/
│   ├── adr/0003..0027             decisions that would otherwise be re-litigated
│   ├── stage1-product-requirements-document.md   what Stage 1 is; §6 substages, §9 acceptance
│   ├── stage1-completion-plan.md                 where the code actually is, phase by phase
│   ├── stage1-ui-design.md                       the interface; §6 is the port order P1..P7
│   └── stage1-review-and-recommendations.md      open recommendations R-1..R-12
├── dev-vault/         a real vault used for development
├── ported/            source copied verbatim from ascend-v3, not yet adapted
├── scripts/dev.ts     runs Service + Vite together
└── packages/
    ├── shared/   92 lines of types, imported as @ascend/shared
    ├── service/  the Bun Service — ~4,000 lines + 12 test files
    ├── app/      React + Vite + Tailwind v4 + CodeMirror 6
    └── extension/  package.json only; src/ is empty. Stage 2. A placeholder, not debt.
```

Commands, from the root: `bun run dev` (Service + Vite on 5173), `bun test`, `bun run typecheck`,
`bun run build`, `bun run ascend -- --vault <path>`, `bun run start|stop|status`.

**Running it, verified 4 November 2026.** `bun run dev` starts the Service in development mode
against `dev-vault/` on a random loopback port, prints that port, then starts Vite on
**http://127.0.0.1:5173** — that URL is the app tab. The vault path and both config directories
are already set in `config.json` (development and production both point at `dev-vault/`), so no
`--vault` argument is needed. `/api/status` answers with `indexCount: 14` and the hardcoded
`gitState: "unavailable"` that T2 replaces.

---

## 5. What is built, verified

### Service — `packages/service/src/`

| File | What it does |
|---|---|
| `cli.ts`, `cli-commands.ts`, `help.ts` | `ascend`, `start`, `stop`, `status`, `config get/set`, `--vault`, `--help`, `--version`. Background start detaches and unrefs the child. |
| `config.ts`, `config-runtime.ts` | `config.json` in the OS app-data dir, dev/prod split, `getCacheDirectory(root, env)`, `getDatabasePath(root, env)`, atomic write. |
| `lock.ts` | Single-instance lock in the config dir; holds port, token, pid, vault. Recovered after a crash. |
| `logger.ts` | Rolling `service.log`, 5 MB × 3. Never logs vault content, tokens or model output. |
| `server.ts` | `Bun.serve()`, random loopback port, the session cookie, the 30-second rescan poll, graceful shutdown, a **stub** WebSocket handler. |
| `api.ts` | Every HTTP route (§6.2). Path containment check on all vault paths. |
| `database.ts`, `migrate.ts`, `db/schema/*.sql` | `bun:sqlite`, numbered migrations, the REBUILDABLE / NOT REBUILDABLE split written into the schema file so it is visible where someone would add a table. |
| `indexer.ts` | Fills the cache from the vault: notes, tasks, FTS5, `[[wiki link]]` backlinks, `^blockid` blocks, note size and mtime. Exclusions by path: `Core/Sessions/` yields no tasks, `Core/Daily/` is `role='daily-copy'` so completion finds both sides but it stays out of the pool, dotfile notes are configuration, `tasks: false` in frontmatter opts a note out. Cards (ADR-0034, grammar in `packages/shared/src/cards.ts`) are indexed only in notes inside a non-Core Realm, minus fenced code and `cards: false` notes; the indexer never writes a block id. |
| `vault.ts` | Bootstrap and seeding, Realm and Project creation, note read and write through temp-file-and-rename, task-line parse and render, Daily Note creation, `ensureVaultIdentity` (the one-time git-visible id migration), `sanitizeName`, `uniquePath`. |
| `tasks.ts` | The completion rules: subtask cascade over three levels, commit refusal for a parent with open children (409), ADR-0008 write-back to both copies with rollback if the second write fails, Yesterday's Review four actions (done / carry / defer / drop). |
| `frontmatter.ts` | A deliberate YAML *subset* — nested maps, block and compact sequences (`key:` then `- a` at the same indent), sequences of maps, inline flow arrays, quoted and typed scalars. `replaceFrontmatterEntry` rewrites one key and leaves every other byte (BOM, CRLF, comments) as it was. Enough for `.realm.md` and `Core/Presets.md` as documented. Not YAML; when the vault needs anchors or multi-line scalars, that is the moment to take a real parser. |
| `relocate.ts` | `moveEntry` / `copyEntry` for notes and folders, with collision handling. |
| `native-host.ts` | Writes the native-messaging manifest with `allowed_extensions`, installs it into browser directories. |

12 test files, 133 tests: `api-auth`, `blocks`, `bootstrap`, `cli-config`, `config`,
`frontmatter`, `identity`, `indexer`, `native-host`, `relocate`, `tasks`, `vault`.

### App — `packages/app/src/`

| File | What it does |
|---|---|
| `main.tsx`, `App.tsx` | The shell. All state, all data loading, the focus rescan, the beforeunload save. ~700 lines. |
| `api.ts` | The typed HTTP client. One `request<T>()`, `credentials: "same-origin"`, `ApiError`. |
| `layout.tsx` | `RealmTabs` (dots, numbers, accent-filled active tab, git indicator, a **dead** settings gear), the `Widget` frame with spans, `widgetsFor()` reading the widget list out of `.realm.md`, `isDotfileNote`. |
| `styles.css` | 831 lines. The visual system: three surfaces — `chrome` (near-black furniture), `wash` (the Realm's own dark hue behind the widget canvas), `paper` (pale cards holding the work). A Realm sets `--accent` and `--wash` from its `view:` block; everything else derives with `color-mix`. Tailwind v4 via `@import "tailwindcss"`. |
| `NoteEditor.tsx` | CodeMirror 6, Markdown + GFM, highlighting, history, search, themed from the same CSS variables. |
| `decorations.ts` | Live preview on Obsidian's model, not Notion's: the file stays plain Markdown and ranges are replaced with widgets only while the cursor is elsewhere. Off-cursor it renders checkboxes, hides syntax marks, hides `^blockid`, turns `%%carried:N%%` into a ×N badge, draws `#tags` as pills, resolves `[[note#^id]]`. Three task states: `[ ]` square, `[x]` filled and struck, `[>]` round. |
| `explorer/FileExplorer.tsx` | Workspace header with purpose, Inbox count, standing-context section, hover actions, **Move to…** and **Copy to…** behind a ⋯. |
| `explorer/DestinationPicker.tsx` | Folder picker for move and copy. |
| `notes/NoteTabs.tsx` | Per-Realm note tabs with icons and pin, status row with lines/words/saved. Every note, Daily included, opens in the editor; there is no Preview view (#53). Pins are global, capped at three, stored in SQLite via `/api/pins`. |
| `notes/Properties.tsx` | Frontmatter display. |
| `tasks/TaskPool.tsx` | Count badges, grouped headings with counts, card rows with Commit and delete, level-0 default with a flat view. |
| `widgets.tsx` | `NotesWidget`, `ProjectsWidget`, `YesterdayWidget`, `BacklinksWidget`. |
| `panels/Rail.tsx`, `RightPanel.tsx`, `PanelFrame.tsx` | The floating rail and the docked panel. Six buttons: **outline**, **search** and **project** are built; **triage**, **chat** (Stage 6) and **dungeon** (Stage 2) render a frame explaining their stage rather than doing nothing. |
| `panels/OutlinePanel.tsx`, `SearchPanel.tsx`, `NewProjectPanel.tsx` | The three live panels. Outline and backlinks lists the open note's `#` to `###` headings from the editor's syntax tree, via `outline.ts`. |

**`packages/app` has no test harness.** Everything app-side so far was verified by driving a real
browser. That is the first thing §7 fixes.

### Substage status against the PRD

| Substage | State |
|---|---|
| 1.1 Repo, runtime, bootstrap | **Done** |
| 1.2 Vault, files, data model | **Done** — indexer, note identity, atomic writes, rescan on focus and poll |
| 1.3 Notes, navigation, linking | **Done** — editor, decorations, tabs, pins, per-Realm theming, search, backlinks, block refs |
| 1.4 Tasks, subtasks, daily | **Done** except repeating-task behaviour (T6) |
| 1.5 Projects | **Done** |
| 1.6 Search, linking, polish | **Partial** — search, backlinks and empty states exist; no keyboard navigation, no accessibility pass |
| 1.7 Verification | **Partial** — 133 service tests; no app tests, no end-to-end pass, no dogfood checklist |

Two Stage-1 scope items have no code at all: **local git** and the **WebSocket protocol**.

---

## 6. The contracts you must code against

### 6.1 `@ascend/shared` — `packages/shared/src/index.ts`

```ts
export type Environment = "development" | "production";

export interface ServiceConfig { environment: Environment; vault: string; portPreferences: number[]; }
export interface ServiceInfo { port: number; token: string; vault: string; environment: Environment; pid?: number; startedAt?: string; }
export interface ServiceStatus { ok: boolean; port: number; vault: string; environment: Environment; uptimeSeconds: number; gitState: string; indexCount: number; }

export interface ProtocolEnvelope<P = unknown> { v: 1; id: string; kind: "command" | "response" | "event" | "error"; type: string; payload: P; }
export interface ProtocolError { code: string; message: string; details?: unknown; }

export interface VaultLayout { root: string; core: string; cacheDirectory: string; databasePath: string; }
export interface Realm { path: string; name: string; config: Record<string, unknown>; }
export interface Note { path: string; id: string | undefined; title: string; content: string; realm: string; updated_at: string; }
export interface Task {
  id: string; path: string; line: number; text: string; done: boolean;
  created_at: string; updated_at: string;
  parentId: string | undefined; blockId: string | undefined; carried: number | undefined; indent: number;
}
export interface Project { path: string; name: string; index_path: string; task_count: number; }
export interface ServiceState { vault: string; realms: Realm[]; notes: Note[]; tasks: Task[]; projects: Project[]; status: ServiceStatus; }
```

`path` is always **vault-relative and POSIX-separated**, even on Windows. `line` is **1-based**.

### 6.2 HTTP API, as it stands

All routes sit behind the same authorisation; `/api/handshake` is the one that runs before it.
Errors come back as `{ message, details? }` with a 4xx status. Vault paths in a URL are
`encodeURIComponent`'d.

```text
POST /api/handshake              → { ok, port, vault, environment }   sets the session cookie; never returns a token
POST /api/handshake/token        → { token }   CLI credential only, no Origin; a one-time handshake token
GET  /api/ws                     → WebSocket upgrade (T9 protocol, src/protocol.ts); same auth as HTTP
GET  /api/health                 → { ok, port, vault, environment }
GET  /api/protection-gaps        → { gaps: ProtectionGap[] } newest first, cache only (#22)
GET  /api/status                 → ServiceStatus            gitState is HARDCODED "unavailable"
GET  /api/bootstrap              → { ok, vault, realms, files, inboxCount }
GET  /api/vault                  → { ok, root, realms, files, inboxCount }
GET  /api/realms                 → { realms }
POST /api/realm         { name, purpose }                   → Realm
POST /api/realm/import/scan { path, name? }                 → RealmImportScan   preview of copying an outside folder, nothing written (#113)
POST /api/realm/import { path, name, purpose? }             → RealmImportProgress (202)   copy into <cache>/import-<id>, rename into place; app tab or CLI token only
GET/DELETE /api/realm/import/:id                            → RealmImportProgress   poll / cancel
GET  /api/config                 → ServiceConfig
GET  /api/pins                   → { pins: string[] }
PUT  /api/pins          { pins }                            → { pins }
GET  /api/logs.tail?lines=N      → { logs }
POST /api/stop                   → { ok }   response flushed before shutdown
GET  /api/reindex | /api/rescan  → { ok, notes, tasks, changed, removed }
POST /api/reset-cache            → { ok, notes, tasks }     drops and rebuilds from the vault
POST /api/move | /api/copy  { source, destination }         → { ok, from, to }
GET  /api/blocks?id=&note=       → { ok, matches[], ambiguous }
GET  /api/notes/:path            → Note   with `properties` (parsed frontmatter) and `tags`
POST /api/notes   { realm, title, content, path? }          → Note
PUT  /api/notes/:path  { content, baseVersion? }            → Note   409 note_conflict { details.current } when stale
PUT  /api/notes/:path/tags  { tags: string[], baseVersion? }  → Note   rewrites only `tags:` via frontmatter.ts; [] removes it; 409 as above
DELETE /api/notes/:path          → { ok }                   no UI calls this yet
GET  /api/tasks?realm=           → { tasks }
GET  /api/cards?realm=&source=   → { cards }   ScheduledCard[] (IndexedCard + text, state, due, intervals per grade in minutes); source is a folder/ (recursive) or a note, inside the Realm, else 400
GET  /api/cards/queue?realm=&source= → CardQueue { cards, newRemaining }   learning due now, due, new (≤20 new/Realm/day), learning later today; interleaved across notes
POST /api/cards/review { path, side, grade, blockId? | text, line? } → CardReviewResult   stamps ^blockid on first review (file lock), appends to Core/Reviews/YYYY-MM-DD.md; 404 card_not_found
POST /api/import/anki  multipart { file, realm, deck? } → AnkiImportReport   .apkg (legacy collection) or CSV into <Realm>/Decks; anki21b is a 400 with the re-export instruction; 413 over the size caps; atomic with rollback (#80)
POST /api/tasks   { path, text }                            → Task
PATCH /api/tasks  { path, line, blockId?, done }            → { ok, written: string[] }
DELETE /api/tasks { path, line, blockId? }                  → { ok }
GET  /api/daily?date=YYYY-MM-DD  → Note                     creates on demand
POST /api/daily/commit { path, line, blockId?, date }       → { path }   409 if children are open
GET  /api/daily/committed?date=  → { date, blockIds }       ids in that Daily Note; the pool's badge
GET  /api/inbox                  → { items: InboxItem[], inboxCount }   sweeps expired reviewed items first
POST /api/inbox/file  { line, hash, destination }           → { ok, written, inboxCount }   409 if changed
POST /api/inbox/keep  { line, hash }                        → { ok, written, inboxCount }   409 if changed
DELETE /api/inbox     { line, hash }                        → { ok, written, inboxCount }   409 if changed
GET  /api/yesterday              → { date, tasks }
POST /api/yesterday/carry  { path, line, blockId? }         → { written, carried }
POST /api/yesterday/defer  { path, line, blockId? }         → { ok }
GET  /api/projects?realm=        → { projects }
POST /api/projects { realm, name }                          → Project
GET  /api/search?q=              → { results: Note[] }      FTS5 over title and body
GET  /api/backlinks?path=        → { links, backlinks }
```

Anything else falls through to the static app build in `packages/app/dist`, then a 404.

Unused client methods exist in `packages/app/src/api.ts` for `deleteNote`, `resetCache`, `reindex`
and `logs` — the routes work; nothing in the UI calls them yet.

### 6.3 Vault conventions

```text
<Realm>/                    /Core/
├── .realm.md               ├── .realm.md        (kind: core)
├── Tasks.md                ├── Daily/           YYYY-MM-DD.md, no frontmatter
├── Inbox.md                ├── Sessions/        YYYY-MM-DD.md
                            ├── Reviews/         YYYY-MM-DD.md, the Review Log (ADR-0034)
├── Projects/               ├── Presets.md
└── free-form notes         ├── Profile.md, Schedule.md, Goals.md
                            ├── Inbox.md         the ONE inbox (ADR-0025)
                            └── Tasks.md, Welcome.md, Projects/
```

Existing root notes move into `Core/` wholesale on the vault's first bootstrap only — the one that
creates `Core/.realm.md` — and `README.md`, `CLAUDE.md` and `AGENTS.md` always stay at the root.
A note the user later puts at the root stays there. `Projects/` contains direct child
folders only; nested folders are not projects.

**`.realm.md`** — YAML frontmatter, read by `frontmatter.ts`, cached in SQLite:

```yaml
---
realm: Coding
kind: realm            # or `core`; those are the only two values the CHECK constraint allows
number: 2
purpose: "Ship Ascend"
view:
  background: "#0f172a"
  accent: "#38bdf8"
  typography: sans
widgets:
  - id: notes
    open: true
  - id: task-pool
    open: true
  - id: backlinks
    open: false
    span: half          # full | half | third; a 6-column grid
presets: []
allowlist: []
---
```

**Note identity.** Every Note carries an `id:` UUID v4 in frontmatter, written once at creation
and never rewritten. `.realm.md` has none — it is configuration, not a Note. Daily Notes have none
by design. Path stays authoritative for display, Realm membership and Projects; `id` is a fallback
key. Two notes may share an id if a file was copied on disk, and the indexer tolerates that by
indexing the copy without one rather than failing the scan.

**Task grammar.**

```markdown
- [ ] 09:30 Call mom
- [ ] Write the launch email %%carried:3%% ^t7f3a2
  - [ ] Draft the subject line ^a1b2c3
- [x] Done
- [>] Deferred
```

- A leading `HH:MM` or `@HHMM` is a reminder, and fires only from an open line in today's Daily
  Note. No time means no notification; an unparseable time, or a bare `2024`, is text. Grammar
  in `@ascend/shared` (`parseReminderTime`), scheduling in `service/src/reminders.ts`.
- Block IDs are `^` plus six base-36 characters. Generated on first commit when absent,
  regenerated on collision, copied to the Daily counterpart. A rename or move does not change one.
- Carry count is inline `%%carried:N%%`. The parser lifts the carry count and the block id off the
  tail **in either order**; `renderTaskLine` emits the documented order.
- **`@` tokens** (ADR-0037, parser in `packages/shared/src/recurrence.ts`): a run of tokens at the
  END of the text, in any order, ahead of `%%carried:N%%` and `^id`. `@YYYY-MM-DD` is the Planned
  day (or the Anchor of a repeat); `@daily`, `@weekly`, `@monthly`, `@mon`..`@sun`,
  `@every<N>days|weeks|months` are the Recurrence rule; `@until<YYYY-MM-DD>` ends it. A leading
  `@HHMM` or `HH:MM` with optional `+45m`/`+1h30m` is the Schedule block. An unknown `@word`
  ends the run and stays text. Write through `parseTaskTokens` and `renderTaskText`, never by
  string splice, so the order cannot drift. The old `#daily`/`#weekly %%days:...%%` tags mean
  nothing; `service/src/migrate-repeat-rules.ts` rewrites them once at start-up (meta key
  `repeat_rules_migrated`, commit `ascend: migrate repeat rules`) and never runs again.
- `- [>]` is a distinct deferred state. Deferred is carry-over's decision, never a click's — a
  click toggles done and not-done only.
- Up to three levels of nesting; deeper is flattened to level three, with the original raw
  indentation stored separately so a rewrite preserves the user's formatting. IDs for lines
  without a block id are **deterministic** — hashed from vault-relative path and line number,
  never `randomUUID()`.
- A parent completes only when all children do; ticking a parent ticks every child, ticking the
  last child ticks the parent, un-ticking one child reopens the parent. A parent with open
  children **cannot** be committed to a Daily Note.
- Completion is transactional across both copies: both files written, or both reverted.
- A Task Widget submission creates a top-level task in exactly one destination — the current
  Realm's `Tasks.md`, another Realm's `Tasks.md`, or a project `index.md` under `## Tasks`. Never
  a mirror in both.

**Daily Note** — `Core/Daily/YYYY-MM-DD.md`, created on demand, no frontmatter:

```markdown
# YYYY-MM-DD

## Plan

## Notes
```

`## Plan` is where committed tasks land. The headers are conventions, not parsed structure. The
boundary is local midnight.

**Yesterday's Review** lists yesterday's unfinished work and offers four actions. **Carry** marks
yesterday `- [>]`, copies the line into today's Plan with the carry count raised, and **drops the
leading time** — re-arming it would fire a notification at an hour that already failed once.
Repeating work (any `@` Recurrence rule) is excluded from the Review: it is unfinished every morning
by design, and offering it back as carry-over buries the real leftovers.

**Atomic writes.** Every note write goes through temp-file-and-rename. A crash may leave a `.tmp`
file; startup cleans it. External edits are found by a rescan on tab focus and a 30-second poll.

**File format policy.** If a human hand-edits it, or Obsidian must render it, it is Markdown with
optional YAML frontmatter. Service-internal plumbing no human should edit is JSON. The deliberate
exception is machine output the design wants casually audited — plugin output, Video Spot,
Sessions — which stays Markdown.

### 6.4 UI conventions

Three surfaces, in order of depth: **chrome** (near-black furniture — top bar, explorer, right
panel, rail), **wash** (the Realm's own dark hue behind the widget canvas), **paper** (pale cards
holding the work — notes, the pool, the review).

```css
--page --page-2 --chrome        chrome surfaces
--ink --ink-dim --ink-line      chrome text and hairlines
--surface --surface-2 --line    paper surfaces
--text --text-dim --bg          paper text
--accent --accent-dim --wash    set per Realm from `view:`
--danger --radius
```

Only `--bg`/`--wash`, `--accent` and the font come from a Realm. Everything else derives with
`color-mix`, so one override restyles the workspace coherently. A new Realm gets a palette picked
from its name, because an identical-looking Realm is the failure being designed out.

Tailwind v4 utilities are used freely alongside these variables
(`className="text-xs text-[var(--ink-dim)]"`). Icons are `lucide-react`. The docked Right Panel
takes its own column and the page reflows beside it rather than being covered — a panel that hides
the note it is about defeats itself. Below a narrow breakpoint it floats over instead.

**Never use `window.alert`, `confirm` or `prompt`.** Two `window.prompt` calls survive in
`App.tsx` for new note and new folder; T7 replaces them. A modal browser dialog blocks the event
loop and is untestable.

### 6.5 House style

- Comments explain **why**, in full sentences, and are addressed to the next person. The codebase
  is full of lines like *"a checkbox that silently discards its own change is the predecessor's
  complaint in a new form."* Match that. Do not write `// set the state`.
- TSDoc on every exported function; one sentence is enough when the name carries the rest.
- Service modules are plain functions over an explicit context object. No classes, no DI
  container, no global singletons beyond the lock and the logger.
- Routes stay thin: parse, call a module, send JSON. Logic lives in `vault.ts`, `tasks.ts`,
  `indexer.ts`, `relocate.ts` and their successors.
- **One implementation per query.** `listProjects`, `searchNotes` and `getBacklinks` were deleted
  from `vault.ts` once the index answered them, because leaving a second implementation of a query
  is how the two drift apart.
- Prefer deleting a second code path to adding a flag.
- Reads use `node:fs/promises`; `bun:sqlite` for the cache; `Bun.spawn` with an **argument array**,
  never an interpolated string, for subprocesses.

---

## 7. The ordered work list

Each task is a unit of work for one conversation. Finish it, run `bun test` and
`bun run typecheck`, commit, then start the next.

### T1 — An app test harness

**Why first.** Every remaining task touches `packages/app`, and there is currently no way to check
app code except by driving a browser by hand. Without this, the human cannot verify anything you
write for the UI.

**Build.** Add `happy-dom`, `@testing-library/react` and `@testing-library/dom` to
`packages/app` devDependencies. Create `packages/app/tests/setup.ts` registering the DOM global
for `bun:test`, and `packages/app/bunfig.toml` with `[test] preload = ["./tests/setup.ts"]`. Add a
`test` script to `packages/app/package.json`. Prove it with two real tests:
`packages/app/tests/layout.test.ts` covering `widgetsFor()` (the default pair when `.realm.md`
declares nothing, the declared list when it does, bad entries skipped, span clamped to
full/half/third) and `isDotfileNote`.

**Acceptance.** `bun test` from the root runs both the service and app suites and stays green;
`bun run typecheck` is clean.

**Ask the human for.** `packages/app/package.json`, `packages/app/src/layout.tsx`, the root
`package.json` and `bunfig.toml`.

---

### T2 — Local git (PRD §5, ADR-0014)

**Why.** It is Stage 1 scope, it is the last piece of "the vault is safe", and `/api/status`
currently lies: `gitState` is the hardcoded string `"unavailable"` and the top-bar indicator
faithfully reports it.

**Build `packages/service/src/git.ts`** — every call `Bun.spawn` with an argument array, cwd the
vault, never an interpolated string:

- `isRepository(vault)`, `initRepository(vault)` — `git init` plus a `.gitignore` carrying
  `.ascend/` and `.ascend-dev/` if the vault is not a repo.
- `status(vault)` → `{ repo: boolean; dirty: number; ahead: number; behind: number; conflicted: string[] }`
  from `git status --porcelain=v2 --branch`.
- `commitAll(vault, message)` — stage and commit, a no-op when the tree is clean.
- `sync(vault)` — pull with rebase, then push. **On conflict, stop**: halt auto-commit, keep both
  versions, return a conflicted state and notify. Never resolve unattended. At v1 this can only
  fire on an external edit, since there is one machine.
- A commit timer in `server.ts`, and a commit on quit in the graceful-shutdown path. Auto-commit
  stays halted while `conflicted` is non-empty, until an explicit resume.

**Wire.** `/api/status` returns a real `gitState` — `"clean"`, a count of uncommitted files as a
string, `"conflict"`, or `"unavailable"` when the vault is not a repo (the existing indicator
already reads all four). Add `GET /api/git` for the full status object and `POST /api/git/sync`.

**Test** `packages/service/tests/git.test.ts` against a temp repo: a non-repo reports
`repo: false`; init then commit leaves a clean tree; an uncommitted file is counted; a conflicted
state halts auto-commit and leaves both versions on disk.

**Ask for.** `packages/service/src/server.ts`, `api.ts`, `config.ts`.

---

### T3 — Rename and delete in the explorer

**Why.** PRD §7.2 requires notes that can be created, renamed, moved and deleted. Move and copy
landed; rename and delete did not. `DELETE /api/notes/:path` exists and nothing calls it.

**Build.** Rename is a move to a new path in the same folder — reuse `relocate.ts`, do not add a
second code path. Add a `Rename…` and a `Delete…` entry to the explorer's ⋯ menu next to
`Move to…` and `Copy to…`. Rename takes an inline editable row, not a dialog. Delete asks for
confirmation in an in-app element (not `window.confirm`) and says what it is deleting; a folder
delete states how many notes go with it. Closing an open tab for a deleted or renamed note is part
of the task — a tab pointing at a path that no longer exists is the bug this creates if you skip
it. Add a folder-delete route, or extend the relocate module, if one is needed.

**Test.** Service: rename preserves the note's `id` and its block ids, and the index follows the
new path; delete removes the note and its index rows. App: the menu renders both actions.

**Ask for.** `explorer/FileExplorer.tsx`, `relocate.ts`, the `/api/notes` and `/api/move` sections
of `api.ts`, and the tab-state part of `App.tsx`.

---

### T4 — Triage (UI design §6, P6)

**Why.** There is one inbox, above the Realms (ADR-0025), the explorer already shows its count,
and the rail button currently renders an apology.

**Build.** Replace the placeholder in `RightPanel.tsx` with a real Triage panel that drains
`Core/Inbox.md` line by line: each item shows its text and offers **file into a Realm**
(appending to that Realm's `Tasks.md` as a top-level task, or to a chosen note), **keep**, or
**drop**. Filing removes the line from `Core/Inbox.md` and writes it in one transaction — a line
lost between the two files is the one outcome that must not happen, so write the destination first
and only then rewrite the inbox. Service side: `GET /api/inbox` → the items,
`POST /api/inbox/file { line, destination }`, `DELETE /api/inbox { line }`. The explorer's count
refreshes after each action.

**Test.** `packages/service/tests/inbox.test.ts`: items parse, filing appends to the destination
and removes exactly one line from the inbox, a failed destination write leaves the inbox intact.

**Ask for.** `panels/RightPanel.tsx`, `panels/PanelFrame.tsx`, `vault.ts`'s inbox helpers.

---

### T5 — The New Realm modal (UI design §6, P7)

**Why.** Realm creation is inline state in `App.tsx` (`realmDraft`) with no proper surface, and
R-5 asks for a minimal creation flow with no template picker.

**Build** `packages/app/src/NewRealmModal.tsx`: name, purpose, a colour swatch row, a **Shuffle**
button that re-rolls the palette, and an `Initialize Realm` button. It posts to the existing
`POST /api/realm { name, purpose }`. If the modal lets the user choose a colour, `createRealm` must
accept and write it into the `view:` block instead of always deriving the palette from the name —
extend the route rather than writing `.realm.md` from the app. Focus trap, Escape to close, focus
returned to the trigger. No template picker.

**Test.** App: renders, Shuffle changes the swatch, submit calls the client with the typed values,
Escape closes without submitting.

**Ask for.** `App.tsx`'s realm-creation section, `layout.tsx`'s `RealmTabs`, `createRealm` in
`vault.ts`.

---

### T6 — Repeating tasks stay in the pool

**Why.** PRD §7.3: "repeating tasks remain in the pool after commitment." The exclusion from
Yesterday's Review is implemented; the pool side is not confirmed.

**Build.** A line with a Recurrence rule (`@daily`, `@mon`, ...) is committed to the Daily Note but is **not** removed from
the pool and is not treated as satisfied by that commit. Both Daily copies of a repeating task
carry the same block id, and completion is deduplicated by id and current state. Decide and
document what the pool shows for a repeating task already committed today — a badge, not a
disappearance.

**Test.** Extend `packages/service/tests/tasks.test.ts`: committing an `@daily` line leaves it in
`/api/tasks`; committing it twice in one day produces two Daily lines sharing one block id;
completing one does not double-complete.

**Ask for.** `tasks.ts`, `indexer.ts`'s task query, `tasks/TaskPool.tsx`.

---

### T7 — Keyboard navigation, accessibility, states (Substage 1.6)

**Why.** The last open substage before verification, and the two `window.prompt` calls are a
correctness problem, not only a polish one.

**Build.**

- Replace both `window.prompt` calls in `App.tsx` (new note, new folder) with inline inputs in the
  explorer. A new note's name is typed in the tree where the note will appear.
- Keyboard: `Ctrl/Cmd+P` note switcher over the open tabs and recent notes, `Ctrl/Cmd+K` search
  panel, `Ctrl/Cmd+S` save, `Escape` closes the Right Panel, `Ctrl/Cmd+1..9` switches Realm. Tab
  order through explorer → widgets → panel. Arrow keys inside the file tree.
- Accessibility: every icon-only button keeps its `aria-label` (most already have one), the tree is
  a `role="tree"` with `aria-expanded`, the panel is `role="complementary"` with an accessible
  name, focus is visible against both chrome and paper, and a live region announces save state.
- Error states: an `ApiError` surfaces as an in-app message naming what failed and what to try, not
  a blank widget.

**Test.** App tests for the shortcut map as a pure function (key event → action) and for the
explorer's inline-input flow. Keep the shortcut table in one module so it is testable and
documentable.

**Ask for.** `App.tsx`, `explorer/FileExplorer.tsx`, `panels/Rail.tsx`.

---

### T8 — Frontmatter in the editor

**Why.** A known gap: `---` is a valid Markdown rule, so a note's frontmatter renders as a setext
heading in CodeMirror. The base layer has no YAML awareness.

**Build.** In `decorations.ts`, detect a frontmatter block only when it starts at line 1, and
collapse it off-cursor into a compact properties strip (`notes/Properties.tsx` already renders
one). On-cursor, the raw YAML comes back, exactly like every other decoration.

**Test.** App test over the decoration helpers: a leading block is recognised; a `---` further down
the note is not; the collapse releases when the cursor enters the range.

**Ask for.** `decorations.ts`, `notes/Properties.tsx`.

---

### T9 — The WebSocket protocol (IMPLEMENTATION.md §2)

**Why.** Stage 1 runs on HTTP alone, which is why this is late — but it is Stage 1 scope and
Stage 2's extension assumes it.

**Build.** Replace the stub in `server.ts` with the real protocol:

- The versioned envelope from §6.1 on every message.
- Named commands: `note.read`, `note.save`, `task.create`, `task.commit`, `task.complete`,
  `task.remove`, `task.subtask.toggle`, `realm.list`, `realm.create`, `project.create`,
  `logs.tail`. Each dispatches to the same module function the HTTP route calls — **one
  implementation, two transports**. Do not reimplement logic in the socket handler.
- Errors as `{ code, message, details? }`.
- `hello { since }` on reconnect: replay events since `since`, or send a full `ServiceState`
  snapshot when replay is not possible.
- Every command carries a client-generated `id`, deduplicated for 60 seconds so a retry does not
  act twice.
- Push events the tab needs: index changes from the poll, git state changes, Daily Note rollover.
- Auth is the same middleware as HTTP — an allowed or absent `Origin`, and a credential.

Keep the HTTP routes. The app may migrate to the socket incrementally; the extension needs the
socket from the start.

**Test.** `packages/service/tests/protocol.test.ts`: a bad envelope errors with a stable code; a
duplicate `id` inside 60 seconds performs the action once; `hello { since }` replays; a hostile
origin is refused the upgrade.

**Ask for.** `server.ts`, `api.ts`'s auth section.

---

### T10 — The one-time handshake token

**Why.** The last item open from the Phase 1 security pass. IMPLEMENTATION.md §3 specifies a
one-time-use token exchanged for the session cookie; the token is currently long-lived because the
CLI reuses it for `status` and `stop` on every call.

**Build.** Give the CLI its own credential in the lock file — separate from the app-handshake
token — so the handshake token can be consumed on first use. The app's cookie path is unchanged.
A second handshake with a spent token is a 401.

**Test.** Extend `packages/service/tests/api-auth.test.ts`: a token works once and then does not;
the CLI credential keeps working across repeated `status` calls; a hostile origin still gets a 401
with no CORS headers and no token in the body.

**Ask for.** `api.ts`, `lock.ts`, `cli-commands.ts`.

---

### T11 — ~~`scripts/dev.ts` leaves Vite running~~ — already done

`stage1-completion-plan.md` lists this as an open gap. It is not: `scripts/dev.ts` already kills
the Vite child on `SIGINT`/`SIGTERM` and when the Service exits, uses `taskkill /T /F` on Windows
because bun spawns through a shell and Vite is a grandchild that would otherwise survive and keep
port 5173, and refuses to start at all if something is already serving 5173. **Verified by running
it, 4 November 2026.** Nothing to build. The slot is kept so the numbering of T1–T12 stays stable.

The one residual, not worth a task: a hard kill (`timeout`, a closed terminal) leaves
`service.lock` behind in the config directory. The next start detects the dead pid and recovers,
so it costs nothing.

---

### T12 — Verification and the dogfood pass (Substage 1.7)

**Why.** The exit gate. Stage 1 is done when the loop is proven, not when the features exist.

**Build.**

- One end-to-end happy path: create a Realm → create a note → add a task → commit it to the Daily
  Note → complete it → assert both files on disk. Write it as a Bun test driving the HTTP API
  against a temp vault if Playwright is not already a dependency; a real browser pass is the
  human's job and belongs in the checklist below.
- `docs/stage1-dogfood-checklist.md` — the PRD §9 acceptance list as tickable steps the human runs
  by hand against a real vault.
- `docs/stage1-known-limitations.md` — what Stage 1 ships without, including anything deferred
  from T1–T11.

**Acceptance.** `bun test` green, `bun run typecheck` clean, `bun run build` succeeds, the
end-to-end test passes, and the PRD §9 list is either ticked or has a recorded limitation.

---

### Still open after T12 — decide, do not guess

Three Stage-1-adjacent items are deliberately unresolved and need the human's answer before code:

1. **The Stage 1 acceptance bar.** Confirm or amend *"usable as the daily driver for a week
   without opening `ascend-v3`."*
2. **Settings (R-9).** The top-bar gear is a dead button. A config-editing UI must write through
   the same file path as a hand edit, so a hand-edited `config.json` and an app-edited one cannot
   diverge. Scope it, or remove the gear until it does something.
3. **The remaining UI-design §7 questions.** Whether `Sessions/` hides when empty, whether the
   sidebar's collapsed state persists and where (`meta`, like pins), and whether a Realm's
   `number` renumbers on delete or is a permanent identity.

---

## 8. Traps — these were bugs once; do not reintroduce them

Each of these was found and fixed, several of them destructive. They are the shape of mistake this
codebase invites.

1. **`writeIfMissing` must open with flag `wx`.** `writeFile` defaults to `w`, so it overwrote, and
   its `EEXIST` catch was dead code. Since `bootstrapVault` runs on **every Service start**, every
   restart reset `Goals.md`, `Profile.md`, `Schedule.md`, `Presets.md` and every `Tasks.md` and
   `Inbox.md` to seed content. The single most destructive bug in the project's history.
2. **`saveNote` must write the incoming content.** It once computed the final text from the
   existing file and dropped the edit; saving an existing note rewrote the old text.
3. **Indentation is a count, not a string.** `parsed.indent` is a number. Interpolating it directly
   writes `0- [x] …` and mangles the line on every toggle. It is `" ".repeat(parsed.indent)`.
4. **A task at column zero has indent `""`, which is falsy.** A guard of `!match[1]` rejects every
   top-level task, which once made the Task Pool structurally empty no matter what the vault held.
5. **`/api/handshake` must sit below the authorisation check** and must not return the token in its
   body to an unknown origin, and `corsHeaders` must not echo an arbitrary `Origin` with
   `access-control-allow-credentials: true`. Any page on any port could otherwise read the token
   and take the vault.
6. **CodeMirror widget clicks must bind to the widget's own element on `mousedown`**, with
   `ignoreEvent` keeping CodeMirror's own mouse handling away. A view-level `click` handler using
   `closest('[data-task]')` cannot work: the selection moves on mousedown, the line becomes
   on-cursor, the widget is removed from the DOM, and `click` fires against a detached target.
   This is why the predecessor's checkboxes never respond.
7. **One completion path, not two.** Ticking a checkbox in the editor once bypassed the whole
   completion module — the editor saved raw content while the pool went through the route — so a
   subtask ticked in a note cascaded to nothing and never reached the Daily copy. The editor
   reports which line it toggled and the completion goes through the same route as everything else.
8. **A rescan must not move the user.** `loadWorkspace` once re-picked the first file in the Realm,
   throwing the user out of the open note on every focus rescan; and the focus handler then closed
   over a stale `selectedPath`. Keep the current note when the file still exists, and list
   `selectedPath` as a dependency.
9. **`uniquePath` must not `readdir` a file path** — it throws `ENOTDIR` instead of reporting that
   the file exists.
10. **Background start must spawn `cli.ts`, not `cli-commands.ts`**, and must pass flags
    `parseArgs` actually understands, and must `unref` the child. All three were broken at once and
    `ascend start` had never worked.
11. **`config set` must not write the original values back over the mutation.**
12. **`/api/stop` must flush its response before tearing down the server**, or the CLI prints a
    socket error and falls through to killing the process.
13. **Ticking a checkbox saves immediately.** It is a discrete act, not typing, so it does not wait
    for the explicit Save that text editing uses. A checkbox that silently discards its own change
    is the predecessor's complaint in a new form.
14. **Only `ENOENT` means "empty".** `createTask` once read with `.catch(() => "")`, so an `EBUSY`
    or `EPERM` from antivirus or OneDrive made the note look empty and the atomic write replaced
    it with the one new task. Read through `readTextIfExists`; every other error aborts the write.
15. **Find frontmatter with `locateFrontmatter`, never `startsWith("---\n")`.** A BOM or CRLF hid
    the user's block, `ensureNoteIdentity` prepended a second one, and the real one became body.
16. **Every read-modify-write of a vault file runs under `withFileLocks` (`write-lock.ts`).**
    Handlers interleave at every `await`: two ticks in one note both read the original and the
    second write dropped the first. A multi-file write names all its files up front so they
    lock in one sorted order; taking a new file from inside a locked section throws rather than
    risk a deadlock. A note save quotes the `version` it loaded (`baseVersion`), and a stale
    one is a 409 `note_conflict` that writes nothing.

---

## 9. Out of scope — do not build, do not stub further

Stage 1 is the local workspace spine. Everything below belongs to a later stage, and the empty
`packages/extension` is a placeholder, not debt.

- **Stage 2 — Focus.** Presets and the Dungeon, the MV3 extension, site blocking, the side panel,
  Reminders, Session records. The extension does four things and only four: enforce blocking,
  forward captures, host the side panel, fire Reminder notifications. It never carries the editor —
  that would push CodeMirror through Web Store review. It needs no auth, no OAuth and no cloud.
- **Stage 3 — Capture.** Context-menu text and image capture into `Inbox.md` and `attachments/`.
- **Stage 4 — Repository status.** Local git first, then the GitHub API for Coding.
- **Stage 5 — Progress and signature widgets.** Garden, Streaks, Analytics, Video Spot,
  Flashcards, Repo Status, Word Count. A Realm gains character by **configuring generic widgets**,
  not by adding widget types: Chart, Gallery, Query List and Embed read a versioned data contract a
  plugin writes. Plugins ship data, never UI code (ADR-0011).
- **Stage 6 — The Steward.** Anchored chat, the Core knowledge base, morning brief, evening review.
  The Steward is an **assistant, not an agent**: one model call per request, the app decides what
  context to include, no tool-calling loop, search is FTS5 and not embeddings (ADR-0015). It
  creates new notes directly; edits to existing notes are proposed as a diff — never silently
  rewrite a note the user authored.
- **Stage 7 — Partner feed and plugins.**
- **Stage 8 — Account and paid infrastructure.** An account is never required and never gates a
  local feature. Credentials live in the OS credential store — never the vault, never SQLite
  (ADR-0016).

---

## 10. Stage 1 is done when

- Every substage in PRD §6 has its exit criteria met.
- `bun test`, `bun run typecheck` and `bun run build` are green.
- The end-to-end pass — Realm → note → task → Daily commit → completion, both files correct — runs
  clean.
- Local git commits on a timer and on quit, pull-rebases before pushing, and halts on conflict.
- `/api/status` reports a real git state.
- The dogfood checklist is completed against a real vault, and the known limitations are written
  down.
- And the bar the human still has to confirm: **usable as the daily driver for a week without
  opening `ascend-v3`.**
