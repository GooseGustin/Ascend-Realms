
# Ascend Realms — Stage 1 Product Requirements Document

**Status:** Draft for implementation
**Scope:** Stage 1 — local-first workspace spine
**Companion docs:** `DESIGN.md`, `IMPLEMENTATION.md`, `docs/session-decisions-and-implementation-brief2.md`

---

## 1. Product intent

Stage 1 is the first usable slice of Ascend Realms. It should let a user open the app, choose or create a Realm, read and edit notes, manage tasks, review yesterday, and start a new project without leaving the local workspace.

The goal is not to build the whole product. The goal is to build the smallest complete loop that proves the core workflow:

1. open a Realm;
2. read and edit notes;
3. capture a task;
4. see that task in the pool;
5. commit it into today's Daily Note;
6. review yesterday's work;
7. create and browse Projects.

Everything else is intentionally deferred.

---

## 2. Product goals

- Make the local vault the single source of truth.
- Make the daily note the primary planning surface.
- Make task capture fast, predictable, and linkable.
- Make Projects first-class folders with a simple landing page.
- Keep the app usable without an account, internet connection, or external service.
- Preserve a clear path from local-first MVP to later stages.

---

## 3. Non-goals for Stage 1

Stage 1 does **not** include:

- Focus / Dungeon mode
- Browser extension blocking
- Web Captures
- Steward AI
- Plugin system
- Hosted sync
- Account system
- Analytics dashboard
- Video Spot
- GitHub integration
- Advanced search beyond local indexing
- Multi-user collaboration

These are either later stages or intentionally out of scope for the first usable build.

---

## 4. Primary users

### 4.1 The focused individual

A single user who wants a calm place to plan the day, keep tasks visible, and remember what matters.

### 4.2 The project owner

A user who wants a folder per project, with a simple landing page and task rollups.

### 4.3 The local-first power user

A user who values Markdown, git, portability, and inspectable files over cloud convenience.

---

## 5. Stage 1 scope

Stage 1 includes:

- Bun Service + React app shell
- Local vault bootstrap
- Realm and Core navigation
- Markdown note editing
- Daily Note creation
- Task Pool and Task Widget
- Subtask support
- Project folders and Projects widget
- Yesterday's Review
- Basic search and backlinks
- Local git integration
- Config/CLI shell
- Basic telemetry-free diagnostics

Stage 1 does **not** include Focus, Captures, Steward, plugins, hosted sync, or the account system.

---

## 6. Substage plan

### 6.1 Substage 1.1 — Repository, runtime, and bootstrap

**Goal:** Establish the runnable local app.

**In scope:**

- Bun monorepo with `packages/service`, `packages/app`, `packages/extension`, and `packages/shared`
- Vite app shell
- Service process with random loopback port
- One-time `ascend --vault <path>` setup
- Basic CLI commands: `ascend`, `ascend start`, `ascend stop`, `ascend status`, `ascend --help`, `ascend --version`
- Config directory outside the vault
- `.ascend/` SQLite cache outside the vault
- Basic logging and crash cleanup

**Exit criteria:**

- `bun install` works.
- `bun run dev` starts both app and Service.
- `ascend --vault <path>` can create a vault.
- The app can connect to the Service without a fixed port.
- The Service can be started and stopped from the CLI.

**Progress metric:**

- [ ] repo skeleton exists
- [ ] dev server starts
- [ ] Service starts on random port
- [ ] first vault can be created
- [ ] CLI status works

---

### 6.2 Substage 1.2 — Vault, files, and data model

**Goal:** Make the vault the durable source of truth.

**In scope:**

- Realm bootstrap
- Core bootstrap
- `.realm.md` parsing
- `Tasks.md`, `Inbox.md`, `Projects/`, `Core/Daily/`, `Core/Sessions/`, `Core/Presets.md`
- Note UUIDs in frontmatter
- File naming and collision rules
- Atomic writes
- Rescan on focus and periodic polling
- SQLite schema and migrations

**Exit criteria:**

- New Realm can be created from the app.
- New Core folder exists with expected seed files.
- Existing vaults can be opened without data loss.
- File changes are detected and indexed.
- SQLite rebuild works from disk.

**Progress metric:**

- [ ] Realm bootstrap works
- [ ] Core bootstrap works
- [ ] Note UUIDs are generated and persisted
- [ ] Atomic write path is tested
- [ ] Index rebuild is tested

---

### 6.3 Substage 1.3 — Notes, navigation, and linking

**Goal:** Make the workspace feel like a real notes app.

**In scope:**

- Realm tabs
- File tree
- Note tabs
- CodeMirror editor
- Inline Markdown rendering
- Backlinks
- Basic search
- Pinning
- Per-Realm theming

**Exit criteria:**

- User can open any note in the vault.
- User can create and rename notes.
- Backlinks update after edits.
- Search returns results from indexed notes.
- Realm switching changes the visible workspace.

**Progress metric:**

- [ ] Realm tabs work
- [ ] Note editor works
- [ ] Backlinks work
- [ ] Search works
- [ ] Theming works

---

### 6.4 Substage 1.4 — Tasks, subtasks, and daily planning

**Goal:** Make planning and execution loop work end to end.

**In scope:**

- Task Pool
- Task Widget
- Task commit
- Task completion
- Task removal
- Subtask parsing
- Parent/child completion rules
- Daily Note commit target
- Yesterday's Review
- Repeating task basics

**Exit criteria:**

- User can add a task from the Task Widget.
- Task appears in the Task Pool.
- User can commit task to today's Daily Note.
- Completing one copy updates the other copy.
- Subtasks expand and collapse.
- Yesterday's Review shows only actionable unfinished work.

**Progress metric:**

- [ ] Task Widget works
- [ ] Task Pool works
- [ ] Commit path works
- [ ] Subtasks work
- [ ] Yesterday's Review works

---

### 6.5 Substage 1.5 — Projects

**Goal:** Give users a simple way to organize work by folder.

**In scope:**

- `Projects/` folder
- Project creation flow
- Project index template
- Project folder enumeration
- Project task rollups
- Nested folder exclusion

**Exit criteria:**

- User can create a project from the sidebar.
- Project folder is created with `index.md`.
- Project widget lists projects.
- Task counts reflect the whole project folder.
- Nested folders do not become projects.

**Progress metric:**

- [ ] Project creation works
- [ ] Project index template exists
- [ ] Project widget lists folders
- [ ] Project task counts are correct

---

### 6.6 Substage 1.6 — Search, linking, and polish

**Goal:** Make the workspace pleasant to use day to day.

**In scope:**

- Local search
- Backlinks
- Note preview
- Keyboard navigation
- Basic accessibility
- Empty states
- Error states

**Exit criteria:**

- User can find notes by title or content.
- Backlinks are visible from notes.
- Empty states explain what to do next.
- Keyboard navigation is usable.
- No critical layout breakage on common window sizes.

**Progress metric:**

- [ ] Search works
- [ ] Backlinks work
- [ ] Empty states are clear
- [ ] Keyboard navigation works
- [ ] No critical layout breakage

---

### 6.7 Substage 1.7 — Verification and rollout

**Goal:** Prove the Stage 1 loop is safe and usable.

**In scope:**

- Unit tests for parsers and pure functions
- Integration tests for Service and SQLite
- Git integration tests
- WebSocket auth tests
- One Playwright happy path
- Manual dogfood checklist

**Exit criteria:**

- Unit tests pass.
- Integration tests pass.
- One end-to-end happy path passes.
- Manual dogfood checklist is completed.
- Known limitations are documented.

**Progress metric:**

- [ ] Unit tests pass
- [ ] Integration tests pass
- [ ] Playwright happy path passes
- [ ] Manual dogfood checklist completed
- [ ] Known limitations documented

---

## 7. Functional requirements

### 7.1 Realm and Core

- Realms are top-level folders.
- Core is a special Realm-like scope above all Realms.
- Each Realm has `.realm.md`, `Tasks.md`, `Inbox.md`, and `Projects/`.
- Core has `.realm.md`, `Daily/`, `Sessions/`, `Presets.md`, `Profile.md`, `Schedule.md`, and `Goals.md`.
- `Projects/` contains direct child folders only.

### 7.2 Notes

- Notes are Markdown files.
- Notes have a stable UUID in frontmatter.
- Notes can be created, renamed, moved, and deleted.
- Notes can be pinned.
- Notes can be searched and linked.

### 7.3 Tasks

- Tasks are checklist lines.
- Tasks can have subtasks.
- Tasks can be committed to the Daily Note.
- Tasks can be completed from either source or Daily Note.
- Tasks can be removed from the source note.
- Repeating tasks remain in the pool after commitment.

### 7.4 Projects

- Projects are folders.
- Each project has an `index.md` landing note.
- Project tasks are counted from the whole folder.
- Nested folders are not projects.

### 7.5 Daily Note and Review

- Daily Notes are created on demand, not pre-seeded. The first explicit open or task commit
  creates `Core/Daily/YYYY-MM-DD.md`; existing files are reused.
- Daily Notes have `## Plan` and `## Notes`.
- Yesterday's Review lists unfinished work from yesterday.
- Repeating tasks are excluded from Yesterday's Review.

### 7.6 Search and linking

- Search uses the local index.
- Backlinks are computed from note links.
- Search results show title, path, and snippet.

### 7.7 UI

- Realm tabs at the top.
- File tree on the left.
- Note editor in the center.
- Widgets below the editor.
- Settings in the right rail.
- Welcome tab on first run.

---

## 8. Data contracts

### 8.1 `.realm.md`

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
```

### 8.2 `Core/Presets.md`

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

### 8.3 Note frontmatter

```yaml
---
id: 550e8400-e89b-12d3-a456-426614174000
project: true
realm: Coding
created: 2026-09-19
deadline:
status: active
---
```

### 8.4 Task line

```markdown
- [ ] 09:30 Write the launch email %%carried:2%% ^t7f3a2
  - [ ] Draft the subject line ^a1b2c3
  - [ ] Get approval from marketing ^d4e5f6
  - [ ] Send ^g7h8i9
```

### 8.5 Daily Note

```markdown
# 2026-09-19

## Plan

- [ ] Write the launch email ^t7f3a2

## Notes
```

### 8.6 Video Spot contract

```jsonc
{
  "contract": "spot",
  "version": 1,
  "item": { "title": "string", "url": "string?", "body": "string?" },
  "metadata": { "channel": "string?", "playlist": "string?", "source": "string?" },
  "published": "ISO-8601",
  "seen": "boolean"
}
```

Video Spot is Stage 5 only. This contract is frozen now so future widgets can reuse it.

---

## 9. Acceptance criteria

Stage 1 is done when:

- A new user can open the app and reach a usable workspace.
- A user can create a Realm and a Project.
- A user can create, edit, search, and link Notes.
- A user can add a task, commit it to today's Daily Note, and complete it.
- A user can review yesterday's unfinished work.
- A user can see project task counts.
- The app works with no account and no network.
- The app survives a Service restart.
- The vault remains readable in Obsidian and git.

---

## 10. Test strategy

### 10.1 Unit tests

- YAML frontmatter parsing
- Task line parsing
- Subtask parsing
- Block ID generation
- Carry count logic
- Project path detection
- Daily Note date handling
- Preset parsing

### 10.2 Integration tests

- Service startup
- Vault bootstrap
- SQLite migration
- Index rebuild
- Git status and commit
- WebSocket auth
- Note create/read/update/delete
- Task commit and completion
- Project creation

### 10.3 End-to-end tests

One Playwright happy path should cover:

1. Open app.
2. Create a Realm.
3. Create a Project.
4. Add a task.
5. Commit it to today's Daily Note.
6. Complete it.
7. Review yesterday's task list.

### 10.4 Manual dogfood checklist

- Open the app with no account.
- Create a Realm.
- Create a Project.
- Add a task.
- Commit it to today's Daily Note.
- Complete it.
- Review yesterday's work.
- Restart the Service.
- Confirm the vault is still readable in Obsidian.

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Task capture friction | Keep Task Widget simple and add quick-input fallback. |
| Project folder naming collisions | Use sanitized names and ` 2`, ` 3` suffixes. |
| Stale index after external edits | Rescan on focus and periodic poll. |
| Daily Note churn | Use one file per day and avoid frontmatter churn. |
| Subtask complexity | Limit to three levels and flatten deeper nesting. |
| Local-only MVP feels limited | Document what is deferred and keep the local loop excellent. |

---

## 12. Implementation choices and open questions

The following choices are already fixed by the current design and ADRs, so they are not blockers for the Stage 1 spine:

- **Task Widget default destination:** the current Realm's `Tasks.md`. The picker remembers the last destination for the session, but the initial default is the current Realm.
- **Project `status:`:** accepted in the Stage 1 template but inert; status, progress bars and project analytics belong to Stage 5.
- **Existing-note `id:` migration:** add a UUID v4 to every existing note in one git-visible migration at Stage 1, without changing other content. The field is written once and never rewritten; path remains authoritative for display, Realm membership and Projects.

The Pool quick-input's visibility remains an implementation choice: it is included at Stage 1, but whether it is visible by default or only on demand is not yet fixed.
