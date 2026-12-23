# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Ascend Realms** — a local-first workspace for focused work, organised around Realms. The UI is a pinned browser tab served by a background Service.
Markdown files the user owns are the only source of truth.

A **Realm** is an area of work (Coding, Studying, Writing). Each owns a vault folder, its own
view, its own widget set, its own focus Presets, and its own bound sources. Switching Realm
changes the whole interface deliberately, to prime a mental context.

**Status: Stage 1 (the local workspace spine) is in progress.** The Service and the app tab work;
the extension (`packages/extension`) is a Stage 2 placeholder, not debt. `ported/` holds source
copied verbatim from the predecessor and not yet adapted — reference material, not a second
implementation; see `PORTING.md`.

## Read these first

| File | What it is |
|------|-----------|
| `DESIGN.md` | The agreed design. ~50 decisions, with the rejected alternatives and what each cost. Authoritative for scope. |
| `CONTEXT.md` | The glossary. Use these words exactly; the `_Avoid_` lines are not suggestions. |
| `HANDOFF.md` | Build state: what each module does (§5), the HTTP API and vault conventions (§6), the ordered Stage 1 work list (§7), **traps that were once real bugs (§8)**, and what is out of scope (§9). |
| `IMPLEMENTATION.md` | Protocol envelope, security, config/CLI, vault and task grammar, atomic writes. |
| `docs/adr/` | Decisions that would otherwise be re-litigated. |
| `docs/stage1-*.md` | Stage 1 PRD, UI design, completion plan, open recommendations. |
| `PORTING.md` | What came from the predecessor and what has to change. |

## Commands

Bun workspace (Bun version pinned in `.bun-version`). Run from the repo root:

```sh
bun install
bun run dev              # Service (dev mode, against dev-vault/) + Vite on http://127.0.0.1:5173
bun run test             # service suite, then app suite (separate processes)
bun run typecheck        # shared, service, app — tsc --noEmit
bun run build            # shared bundle + app build to packages/app/dist
bun run ascend -- --vault <path>   # Service in the foreground
bun run start | stop | status      # background Service via the CLI
```

Single tests:

```sh
bun test packages/service/tests/tasks.test.ts
bun test packages/service/tests/tasks.test.ts -t "cascade"
cd packages/app && bun test tests/layout.test.ts
```

App tests need `packages/app` as the working directory: their happy-dom preload lives in
`packages/app/bunfig.toml`. The root `bunfig.toml` deliberately leaves that preload commented out
so the DOM globals cannot leak into the service suite.

Service tests go in `packages/service/tests/<topic>.test.ts`, app tests in `packages/app/tests/`,
both on `bun:test`. A change is done when `bun run test` and `bun run typecheck` are green.

## Code map

- `packages/shared` — the cross-process types (`Note`, `Task`, `Realm`, `ProtocolEnvelope`, …),
  imported as `@ascend/shared`. `path` is always vault-relative and POSIX; task `line` is 1-based.
- `packages/service/src` — `cli.ts` is the entry point; `server.ts` runs `Bun.serve()`, the session
  cookie and the 30 s rescan poll; `api.ts` holds every HTTP route. Logic lives in `vault.ts`
  (bootstrap, note I/O, task-line parse/render), `tasks.ts` (completion cascade, Daily commit,
  two-file write-back with rollback), `indexer.ts` (vault into SQLite: notes, tasks, FTS5,
  backlinks, `^block` ids), `relocate.ts`, `trash.ts`, `git.ts`. `frontmatter.ts` is a deliberate
  YAML subset, not YAML. The schema lives in `db/schema/NNN_*.sql`; a version bump drops the
  rebuildable tables and reindexes.
- `packages/app/src` — React + Vite + Tailwind v4 + CodeMirror 6. `App.tsx` owns state and
  loading; `api.ts` is the typed HTTP client; `decorations.ts` is the Obsidian-style live preview
  (widgets only off-cursor; the file stays plain Markdown). In dev, Vite proxies `/api` to the
  Service's random port; `scripts/dev.ts` passes that port in as `ASCEND_DEV_PORT`.
- Service config, the lock file and logs live in the OS app-data dir (`%APPDATA%/ascend/`, or
  `ascend-dev` in dev), never in the vault. The cache is `<vault>/.ascend/` (`.ascend-dev/` in dev).

## House style

- Strict TypeScript with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. Type an
  optional as `T | undefined` and conditionally spread it (`...(x ? { x } : {})`); never assign
  `undefined`. Use `unknown` plus narrowing, not `any`.
- Service modules are plain functions over an explicit context object. No classes, no DI, no
  singletons beyond the lock and the logger. Routes stay thin: parse, call a module, send JSON.
- One implementation per query. Once the index answers something, delete the old code path.
  Prefer deleting a second code path to adding a flag.
- Comments explain *why*, in full sentences, for the next person. Put TSDoc on every export.
- `Bun.spawn` takes an argument array, never an interpolated string.
- UI: never use `window.alert`, `confirm` or `prompt`. A Realm sets only `--wash`/`--bg`,
  `--accent` and the font; every other colour derives from those through `color-mix`.
- Read `HANDOFF.md` §8 before touching bootstrap, note saving, task rendering, the handshake,
  editor checkbox widgets or the rescan. Each trap there was a real bug, and several destroyed data.

## Vocabulary that bites

- **Realm** is an area of work. **Domain** means a website hostname and nothing else — the blocking code uses it that way throughout. Never use "domain" for a Realm.
- **Steward** is the AI partner. Not "the GM", not "the assistant", not "Operations Partner".
- **Task** is an unchecked checklist line in a note. There is no Task table.
- **Dungeon** is a focus run of a chosen duration with an optional Preset.

## Architecture

**A background Service + a browser-tab UI + a thin MV3 extension.** The workspace is a pinned
tab, not a desktop window — see `docs/adr/0005-*`. The Service starts at login and has **no tray
icon** (ADR-0017); its state shows in the app tab, and in extension notifications when the tab is
closed.

- The **Service** is a **Bun** program holding all state, logic and storage, serving the UI at `http://127.0.0.1:<port>`. TypeScript throughout — no Rust. `Bun.serve()` for HTTP and WebSocket, `bun:sqlite` for the cache, `Bun.spawn` for git and plugins. Verified in `spike/bun/spike.ts`.
- The **extension** does four things: enforce site blocking, forward captures, host the side panel, and fire Reminder notifications. **The extension** needs no auth, no OAuth and no cloud — it talks only to the Service's WebSocket. (The app may gain an optional account; the extension never does.) The side panel is a notes companion for the Realm in front in the app (ADR-0036): the Dungeon timer, tickable Tasks with "+ Add Task", quick-capture to `Inbox.md`, and a plain `<textarea>` for that Realm's notes — **never the CodeMirror editor**, which would push the extension through heavier Web Store review. The Service, not the panel, enforces the Realm and Private-note limits.
- Install the extension in every browser; blocking state lives in one process, so switching browsers is not an escape.
- **Localhost is hostile.** Bind loopback only, random port, per-session token, and an `Origin` allowlist (the app's origin plus known `chrome-extension://` IDs). Any page the user visits can probe 127.0.0.1. **Two auth paths:** browsers by `Origin` (unforgeable), everything else by token — non-browser clients send no `Origin` at all.
- **The Service owns the clock.** Browsers throttle background-tab timers; the tab and panel only display a countdown the Service keeps.

**Storage, in two layers:**

1. The **vault** — Markdown on disk, a git repo pushed to a private remote. The source of truth. Sessions and Presets are files here too (ADR-0013).
2. **SQLite** in the Service, under `.ascend/`. Purely a **cache** — Realm configs, the Garden, the checklist index, the FTS index, chat history, the Tab Log. Either rebuildable from the notes or deliberately machine-local.

The recurring pattern: **the note is truth, an indexer makes it queryable, the UI reads the
index.** Applies to checklist lines (the task pool) and to `.realm.md` config alike. Nothing
parses Markdown on render.

## Rules that are easy to get wrong

- **Never write app state anywhere but the vault or the SQLite cache.** No IndexedDB — the Service can't reach it, and it needs Realm and Dungeon state to serve the WebSocket and drive the timer.
- **The vault must stay legible to Obsidian and to Claude Code.** Relative Markdown links, standard frontmatter, free-form subfolders. No app-only conventions that break outside Ascend.
- **There are no filesystem change notifications.** Rescan on tab focus, comparing `lastModified` per file.
- **The Steward creates new notes directly; edits to existing notes are proposed as a diff.** Never silently rewrite a note the user authored.
- **Ascend is single-user and the vault has one writer.** Shared work enters as a bound source — something else owns it, Ascend reports on it. No assignees, no shared boards. ADR-0010.
- **v1 is single-machine; the git layer still assumes it may be behind.** Pull-rebase before every push, and **on conflict stop** — halt auto-commit, keep both versions, notify. Never resolve unattended. ADR-0014.
- **The Steward is an assistant, not an agent.** One model call per request; the app decides what context to include. No tool-calling loop. Search is FTS5, not embeddings. ADR-0015.
- **An account is never required and never gates local features.** It buys billing, hosted storage and quota. Credentials go in the OS credential store — never the vault, never SQLite. ADR-0016.
- **A Realm gains character by configuring generic widgets, not by adding widget types.** Chart, Gallery, Query List and Embed read a versioned data contract that a plugin writes. Plugins ship data, never UI code. ADR-0011.

## Agent skills

### Issue tracker

GitHub Issues on `GooseGustin/Ascend-Realms`, through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, label strings unchanged: `needs-triage`, `needs-info`,
`ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `CONTEXT.md` plus `docs/adr/`. See `docs/agents/domain.md`.

## Predecessor

[`ascend-v3`](../../webDevelopment/ascend-project/ascend-v3) is the previous version — a browser-extension app with quests, XP and levels.
It lives outside this folder, at `projects/webDevelopment/ascend-project/ascend-v3`.
**It is still in daily use and must keep working.** Do not modify it. Its ADR-0001 and ADR-0002
describe tables that only ever existed there.

Why the split is recorded in `docs/adr/0004-separate-repository-from-ascend-v3.md`.
