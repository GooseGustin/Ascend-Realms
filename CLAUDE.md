# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

**Ascend Realms** — a local-first workspace for focused work, organised around Realms. The UI is a pinned browser tab served by a background Service.
Markdown files the user owns are the only source of truth.

A **Realm** is an area of work (Coding, Studying, Writing). Each owns a vault folder, its own
view, its own widget set, its own focus Presets, and its own bound sources. Switching Realm
changes the whole interface deliberately, to prime a mental context.

**Status: design complete, no application code yet.** `ported/` holds source copied verbatim
from the predecessor and not yet adapted — see `PORTING.md`.

## Read these first

| File | What it is |
|------|-----------|
| `DESIGN.md` | The agreed design. ~50 decisions, with the rejected alternatives and what each cost. Authoritative for scope. |
| `CONTEXT.md` | The glossary. Use these words exactly; the `_Avoid_` lines are not suggestions. |
| `docs/adr/` | Decisions that would otherwise be re-litigated. |
| `PORTING.md` | What came from the predecessor and what has to change. |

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
- The **extension** does four things: enforce site blocking, forward captures, host the side panel, and fire Reminder notifications. **The extension** needs no auth, no OAuth and no cloud — it talks only to the Service's WebSocket. (The app may gain an optional account; the extension never does.) The side panel carries the Dungeon timer, quick-capture to `Inbox.md`, and tickable Tasks — **never the editor**, which would push CodeMirror through Web Store review.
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

## Issue tracker

GitHub issues via the `gh` CLI, once a remote exists.

Triage labels are the five canonical roles: `needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`.

## Predecessor

[`ascend-v3`](../../webDevelopment/ascend-project/ascend-v3) is the previous version — a browser-extension app with quests, XP and levels.
It lives outside this folder, at `projects/webDevelopment/ascend-project/ascend-v3`.
**It is still in daily use and must keep working.** Do not modify it. Its ADR-0001 and ADR-0002
describe tables that only ever existed there.

Why the split is recorded in `docs/adr/0004-separate-repository-from-ascend-v3.md`.
