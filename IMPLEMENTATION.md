
# Ascend Realms implementation reference

This document records the operational decisions that support the design in `DESIGN.md`. It is intentionally separate from product narrative: implementers can use it as the build and verification checklist.

## 1. Repo and build

Use one Bun monorepo with these workspaces:

- `packages/service`
- `packages/app`
- `packages/extension`
- `packages/shared`

Run `bun install` at the repository root. `bun run dev` starts the Service and a Vite development server for the app in parallel; the extension builds to `dist/extension/`. `bun test` runs unit and integration tests.

Use Vite for the React app. Use Vite with `@crxjs/vite-plugin` for the extension, or esbuild if the CRX plugin proves awkward. In development, the Service binds to a random loopback port and the fixed-port Vite server proxies to it. In production, the Service serves the built app directly.

Before production code, freeze exactly four cross-process boundaries:

1. the WebSocket envelope and named messages;
2. the v1 SQLite schema and migration mechanism;
3. the vault conventions (`.realm.md` frontmatter, `Core/Presets.md` frontmatter, note UUIDs and task grammar); and
4. the extension↔Service message set.

`ported/` is reference material, not a second implementation. The extraction boundary is the list in `PORTING.md`: chart components, `ImageWidget` if present, `FrontmatterService`, `MetadataIndexer`, `DailyNoteService`, and `NoteEditor`; everything else is built new.

## 2. Protocol

Every WebSocket message uses this versioned envelope:

```ts
{
  v: 1,
  id: string,
  kind: 'command' | 'response' | 'event' | 'error',
  type: string,
  payload: unknown,
}
```

Commands and events are named, for example `note.read`, `note.save`, `task.commit`, `task.complete`, `task.remove`, `task.create`, `task.subtask.toggle`, `realm.list`, `realm.create`, `project.create`, `session.start`, `session.stop`, `logs.tail`, and `block.rules.updated`. Errors have a stable shape:

```ts
{ code: string, message: string, details?: unknown }
```

On reconnect, the client sends `hello { since }`. The Service replays events since `since`; if that is not possible, it sends a full state snapshot. Every command carries a client-generated `id`, and the Service deduplicates it for 60 seconds so retries do not perform an action twice.

The extension synchronises blocking rules on every connection or reconnection by sending `hello` and receiving the full active ruleset. The Service also wakes the extension background worker when a Preset starts or rules change, because suspended MV3 workers cannot be trusted to deliver late updates.

## 3. Security

Native messaging is the Service-discovery mechanism. The OS-mediated native host returns `{ port, token }`; there is no fixed port, port scan, or extension-readable discovery file. The CLI installs the host manifest and updates it when an extension reinstall changes its ID.

All HTTP and WebSocket routes pass through the same authentication middleware. The Service issues a one-time-use token for the initial app-tab handshake. The first authenticated request exchanges that token for a loopback-bound `HttpOnly`, `SameSite=Strict` session cookie. The token never appears in a URL that survives navigation.

Browsers are identified by their `Origin`; the Service allowlists the app origin and known `chrome-extension://` IDs. Non-browser clients send no `Origin` and authenticate with the token. A hostile origin is rejected.

Plugins execute in a separate process with the vault as their working directory, no network access by default, and read-only output handling. Markdown rendering sanitises HTML; relative links resolve against the note path; absolute file links and `file://` URLs are stripped. Git subprocess arguments are always arrays, never interpolated strings.

## 4. Runtime, config and CLI

Application configuration lives outside the vault, in the operating system's standard application-data directory. The vault remains the only place for user notes, Realm configuration, task data, Presets, Sessions, plugin output and Video Spot output.

Production configuration is `%APPDATA%/ascend/config.json` on Windows, `~/Library/Application Support/ascend/config.json` on macOS, and `~/.config/ascend/config.json` on Linux. The SQLite directory is `<vault>/.ascend/`. Development uses `%APPDATA%/ascend-dev/config.json` when selected with `ASCEND_ENV=dev` or `--dev`, with SQLite in `<vault>/.ascend-dev/`.

The CLI exposes:

```text
ascend                       start the Service in the foreground
ascend --vault <path>        establish a vault on first run, then start
ascend start                 start the Service in the background
ascend stop                  stop the Service for this configuration directory
ascend status                show port, vault, uptime, git state and index counts
ascend config get <key>      read one configuration value
ascend config set <key> <v>  write one configuration value
ascend --help                usage
ascend --version             version
```

Only `ascend`, `--vault` and `--help` are required for the first build; the remaining commands are intentionally small and useful.

The Service creates a lock file in its configuration directory. If another Service owns that lock, the new process exits with a clear error containing the existing port and vault path. The lock is released on normal shutdown and recovered on startup after a crash.

Foreground runs write to stdout. All runs also append a rolling file at `<configuration-directory>/logs/service.log`, with five MB files and three rotations. The app tab can request the last N lines through `logs.tail` for diagnostics. Logs must not contain vault content, tokens, credentials or model responses.

Pin the latest stable Bun release in `package.json` and add `.bun-version`; pre-release Bun is not acceptable. TypeScript is compiled with:

```json
{
  "strict": true,
  "noUncheckedIndexedAccess": true,
  "exactOptionalPropertyTypes": true,
  "noImplicitOverride": true
}
```

Committed application code uses `unknown` plus narrowing helpers instead of `any`.

## 5. Vault conventions

### File format policy

If a human is expected to open and hand-edit a file, or Obsidian must render it, it is Markdown with optional YAML frontmatter. Service-internal plumbing that no human should edit is JSON. The deliberate exception is machine output the design wants the user to audit casually — plugin output, Video Spot and Sessions — which stays Markdown in `data/` or the vault.

### Bootstrap

On first run, `ascend --vault <path>` creates or validates the vault and seeds:

```text
<Realm>/
├── .realm.md
├── Tasks.md
├── Inbox.md
├── Projects/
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

Each Realm has exactly the seeded `.realm.md`, `Tasks.md`, `Inbox.md` and empty `Projects/` directory. `Tasks.md` contains one sample line `- [ ] Add tasks here, or use the Task Widget.` `Inbox.md` contains one line `Captured links and text land here.` No sample capture is written. `attachments/` is created on the first image Capture in Stage 3, not at Realm bootstrap.

Existing root notes move into `/Core/` wholesale; no forced classification happens before the user has used the product. Core's `.realm.md` has `kind: core`.

### Realm configuration

The Realm configuration is a YAML frontmatter block in `.realm.md`:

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

`realm` and `kind` are required; all other keys are optional. `kind` is `realm` or `core`. `widgets` is an ordered list with an `open` state; unknown widget IDs are ignored, not errors. `presets`, `default-preset` and `allowlist` are accepted now and remain inert until Focus ships.

Any UI control that edits a note-backed config file writes through the same atomic file path as a hand edit, debounced if necessary. It never keeps local-only state that can diverge from the file.

### Presets

`Core/Presets.md` is user-owned Markdown with YAML frontmatter:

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

The Stage 1 seed contains only `Deep`; `Research` can be added by the user. `allowlist` is merged with the Realm allowlist at Dungeon resolution. `blocklist` is the selected Preset's blocked-domain list; an empty list inherits the global default. `hard` and `soft` classify blocked domains, with hard taking precedence when both lists mention a domain. `phrase` is required when a Preset is selected for a Dungeon; `suggested-duration-minutes` is advisory.

Presets are inert at Stage 1 but the parser accepts the schema now, the same reasoning as `.realm.md`'s inert `presets`, `default-preset` and `allowlist` keys.

### Note identity

Every Note has an `id:` UUID v4 in frontmatter, written once when the note is created and never rewritten. Existing notes receive a one-time, git-visible migration that adds the field without changing other content. Path remains authoritative for display, Realm membership and Projects; `id` is a fallback key for chat rekeying and future touch analytics when a path changes.

### Task grammar

Reminder syntax is a leading `HH:MM` at the start of a task line, for example `- [ ] 09:30 Call mom`. A line without a time has no notification; an unparseable time is treated as text.

Block IDs use `^` followed by six base-36 characters, for example `^t7f3a2`. They are generated on first commit when absent, regenerated on collision, and copied to the Daily Note counterpart. A source rename or move does not change the ID; if the source is deleted, the Daily copy remains completable but has no write-back target.

`- [>]` is a distinct deferred state, separate from unchecked `- [ ]` and completed `- [x]`. Completion is transactional: one SQLite write, both files written, and both reverted if anything fails. The Daily Note boundary is local midnight, configurable later.

Carry count lives inline as `%%carried:N%%`, for example `- [ ] Write the launch email %%carried:3%% ^t7f3a2`. Repeating tasks may be committed twice; both Daily copies carry the same ID, and completion is deduplicated by ID and current state.

A Task Widget submission creates a top-level task in the selected destination. The destination is exactly one of current Realm `Tasks.md`, another Realm's `Tasks.md`, or a project `index.md` under `## Tasks`. It never writes a mirror to both `Tasks.md` and a project index.

### Subtasks

A Subtask is a nested checklist line inside a Task line. The parser handles up to three levels; deeper nesting is flattened to level three.

```markdown
- [ ] Write the launch email ^t7f3a2
  - [ ] Draft the subject line ^a1b2c3
  - [ ] Get approval from marketing ^d4e5f6
  - [ ] Send ^g7h8i9
```

Each nested line gets its own block ID at first commit. A parent completes only when all children complete; ticking the parent ticks every child and ticking the last child ticks the parent. A parent with unchecked children cannot be committed to a Daily Note; commit the leaves or finish the parent. The pool shows top-level lines by default and offers a flat nested-line view. There is no subtask widget.

### Daily and Session records

Daily Notes use `Core/Daily/YYYY-MM-DD.md` and have no frontmatter. The Stage 1 template is:

```markdown
# YYYY-MM-DD

## Plan

## Notes
```

The date in the filename is the identity; there is no empty frontmatter block on this high-churn file. `## Plan` is where committed tasks land and `## Notes` is free scratch space. The headers are conventions, not parsed structure.

Sessions are machine-written but vault-canonical and human-legible. A Dungeon run appends a delimited section to `Core/Sessions/YYYY-MM-DD.md`:

```markdown
## Session — 14:32–15:22 (Coding · Deep)

- Focus minutes: 46
- Interruptions: 2
- Overrides: 0
```

The Tab Log remains SQLite-only and disposable; it is not part of a Session note.

### Atomic writes and rescan

`.ascend/` is gitignored and is backed up only when the user opts in. A crash during a write may leave a `.tmp` file; startup cleans it. External edits are detected by a rescan on tab focus and by a 30-second background poll of the vault root's `lastModified` for long-open-tab and plugin cases.
