# Ascend Realms — Session Decisions & Implementation Brief

**Purpose of this document.** This is the authoritative record of a planning session held on 2026-09-18. It captures every question raised, every answer given, every decision made, and every open item. It is written to be self-contained — it assumes no prior conversation. A coding agent should be able to read this document alone and produce the ADRs, DESIGN.md amendments, and IMPLEMENTATION.md referenced in §11.

**How to use it.**

- §1 states the current repo status.
- §2 is a quick session summary.
- §3 is the decision log — the bulk of the document. Every decision has an ID (`D-n`), the question, the answer, the reasoning, and which documents it affects.
- §4 lists implementation holes from the third source document and how each was resolved.
- §5 explains what each of the eight build stages means.
- §6 gives the concrete stage-1 spec.
- §7 gives the stage-1 UI frame.
- §8 is a plain-language explainer for four terms the user asked about.
- §9 explains block IDs.
- §10 is the glossary additions.
- §11 is the list of documents the coding agent must produce.
- §12 is the list of items still awaiting user decision.

---

## 1. Repo status

`ascend-realms` is a repository with **design complete and no application code**. It contains:

- `DESIGN.md` — the agreed design, ~50 decisions.
- `CONTEXT.md` — the glossary. Words here are binding.
- `CLAUDE.md` — repo guidance for Claude Code.
- `PORTING.md` — what came from the predecessor `ascend-v3` and what must change.
- `README.md` — short intro.
- `docs/adr/` — ADRs 0001 through 0017.
- `ported/` — source files copied verbatim from `ascend-v3`. Not wired to any build. No `package.json`, no `tsconfig.json`.
- `spike/bun/spike.ts` — the Bun capability spike.

`ascend-v3` lives at `projects/webDevelopment/ascend-project/ascend-v3` and **must not be modified**. It is still in daily use.

---

## 2. Session summary

Three things happened in this session:

1. **Open questions from the prior planning pass were answered.** Eighteen kinks had been flagged; the user gave answers, some direct, some deferring, some asking for clarification.
2. **A significant revision to the Preset model was accepted.** Presets move from Realm-owned to user-level. A new ADR is required.
3. **A set of implementation holes was surfaced** (build system, protocol, security implementation, vault operations, testing, browser support) and resolved with recommendations.

Twelve decisions are new. Four documents need updating. Two new ADRs are needed. One new document, `IMPLEMENTATION.md`, must be written.

---

## 3. Decision log

### 3.1 Security and Service discovery

**D-1 — How does the extension discover the Service's random port?**

- **Answer:** Native messaging. The extension asks the OS-mediated native host for `{ port, token }`. No file-reading, no port scanning, no fixed discovery port.
- **Why:** A fixed port is a known attack surface. Reading a file requires filesystem access the extension does not have on all platforms, and the location of that file is guessable. Native messaging is OS-mediated: only the registered extension can talk to the host, and the OS enforces the manifest's allowlist of extension IDs. ADR-0017 already made the CLI the distribution channel, so the CLI installs the host manifest on first run.
- **Cost accepted:** A host manifest must be installed on the machine. This is a one-time CLI action, not a user-facing complexity.
- **Affects:** New ADR-0019 (Native messaging for Service discovery). `IMPLEMENTATION.md` security section.

**D-2 — How does the app tab receive the auth token without leaking it?**

- **Answer:** The Service issues a one-time-use token for the initial tab handshake. On first authenticated request, the tab exchanges it for a session cookie (`HttpOnly`, `SameSite=Strict`, loopback-bound). The token never appears in a URL that survives navigation.
- **Why:** Tokens in query strings leak via history, referrer headers, and logs. A one-time token exchanged for a cookie is the standard pattern and needs no client-side storage.
- **Affects:** `IMPLEMENTATION.md` security section.

**D-3 — What counts as an Interruption in a Session?**

- **Answer:** Tab hidden for more than 5 seconds while a Dungeon is running. This is measured by the extension and reported to the Service over the WebSocket. The threshold is configurable later.
- **Why:** Tab-hidden is the simplest reliable signal available to an extension, it matches what `VisibilityTracker` already measured, and it does not require window-management APIs the extension does not have.
- **Affects:** `DESIGN.md` §6 refinement. Session record fields.

---

### 3.2 Extension and blocking

**D-4 — How is the app tab opened?**

- **Answer:** The extension is the launcher. The user clicks the extension icon; the extension wakes the Service if needed, then opens the app tab. Optionally the user can set the tab to open automatically on browser launch.
- **Why:** This was the user's explicit preference. It puts one obvious entry point in the browser the user is already in, and it means the tab is opened by something that already knows the Service's port and token.
- **Affects:** `IMPLEMENTATION.md` extension section. `DESIGN.md` §2.

**D-5 — How are declarativeNetRequest rules kept in sync when the Service and extension can both lose state?**

- **Answer:** Two mechanisms, both required.
  - **On-demand wake:** When a Preset starts or rules change, the Service sends a light signal to wake the extension's background worker, which reopens the connection and receives the new rules.
  - **Startup synchronisation:** The extension never assumes it knows the current state. The absolute moment it connects (or reconnects), it sends a `hello` message and receives the full active ruleset.
- **Why:** Chrome aggressively suspends MV3 background workers. Without the wake signal, rule changes can sit undelivered for minutes. Without the on-connect sync, a crash, sleep, or worker timeout leaves stale rules in place with no way to detect it.
- **Affects:** `IMPLEMENTATION.md` protocol section. `DESIGN.md` §2.

---

### 3.3 Presets and Focus

**D-6 — Do Presets belong to Realms, or are they user-level?**

- **Answer:** **User-level.** Presets live in `Core/Presets.md` as a single file with YAML frontmatter. A Realm does not own Presets. Instead, `.realm.md` names which Presets it surfaces and which is its default — exactly as it already declares which widgets it shows.
- **Why:** Only one field of a Preset actually varies by Realm.

  | Part of a Preset | Varies by Realm? |
  |---|---|
  | Blocklist (Facebook, Instagram, Pinterest…) | No — distractions are identical everywhere |
  | Confirmation phrase | No — it is about the user, not the work |
  | Duration | No — a Preset suggests a duration but does not own one |
  | Allowlist | **Yes** — GitHub and StackOverflow for Coding; Coursera for Studying |

  Duplicating the whole Preset object to vary one field makes "Deep" exist five times and rot four ways.

- **Resolution order at Dungeon start:**
  1. `always blocked` = global default blocklist (applies whether or not a Dungeon runs)
  2. `allowed now` = Realm allowlist ∪ Preset allowlist
  3. `everything else` = blocked, hard or soft per the Preset

  The Dungeon launcher must show the effective allowlist before the run begins, so "why is this site blocked" is answerable before focus time, not during it.

- **Affects:** New ADR-0018 (Presets are user-level). `DESIGN.md` §6 revision. `CONTEXT.md` Preset entry (currently says "owned by a Realm"). `IMPLEMENTATION.md` resolution rules.

**D-7 — Do Presets still get their own page?**

- **Answer:** Yes. Presets are a first-class feature, not a corner control. A single page lists all Presets and lets the user edit them. A Realm's Dungeon launcher shows the Realm's surfaced Presets, with the full pool one click away.
- **Why:** Presets are the escape hatch from a distraction. Making them hard to find defeats the point. This was already in the design; it survives the ownership change.
- **Affects:** `DESIGN.md` §6.

---

### 3.4 Vault, notes, and tasks

**D-8 — How does the Service learn the vault path on first run?**

- **Answer:** `ascend --vault <path>` on first run. The path is persisted to a config file next to the SQLite database. It can be changed later from settings by typing a path.
- **Why:** The browser cannot supply a filesystem path to a Service it talks to over HTTP. A CLI flag is the natural way to establish it, and ADR-0017 made the CLI the distribution channel.
- **Affects:** `DESIGN.md` §4. `IMPLEMENTATION.md` bootstrap section.

**D-9 — Is a git remote required at stage 1?**

- **Answer:** No. The Service performs local commits on the same ~15-minute timer regardless. Push is enabled only once a remote is configured. Local git alone already buys the thing §4 actually wanted — "finding the version before you wrecked a note." Backup becomes a setting the user turns on.
- **Why:** Requiring a remote on day one blocks first launch on creating a private repo, which is a brutal first five minutes for a product whose stage-8 pitch is that it removes exactly that step.
- **Affects:** `DESIGN.md` §4. ADR-0014 clarification. `IMPLEMENTATION.md` git section.

**D-10 — Which notes feed the Task Pool?**

- **Answer:** Exclude by path, not by heuristics:
  - `Core/Daily/` — never contributes.
  - `Core/Sessions/` — never contributes.
  - Any dotfile note (`.realm.md` and similar) — never contributes.
  - Everything else in Core does contribute, because a long-term plan with unchecked steps is genuinely available work.
  - One escape hatch: `tasks: false` in a note's frontmatter excludes that note specifically.

- **Why:** Core is not a Realm but has a tab and contains `Goals.md`, `Monthly/`, `Profile.md`, `Schedule.md`, and `Sessions/`. `- [ ]` lines in these notes are not all tasks. Path rules are predictable and explainable; heuristics about what "looks like" a task are what you debug at 11pm.
- **Affects:** `DESIGN.md` §5. `IMPLEMENTATION.md` indexer section.

**D-11 — Where does the user's hand-typed task go?**

- **Answer:** `Tasks.md`, a new seeded note per Realm. This is the pool's home note. Quick-add from the pool widget writes there. `Inbox.md` remains the destination for web Captures (text and images).
- **Why:** This was the user's proposal and it is a clean split — "I'm adding a task" and "I captured something" are different acts with different triage needs. One destination each, no ambiguity.
- **Affects:** `DESIGN.md` §5 revision. `DESIGN.md` §4 layout. `CONTEXT.md` may need a Tasks.md entry.

**D-12 — Where does the carry count live?**

- **Answer:** As an inline marker in the task line, using Obsidian's comment syntax:
  ```
  - [ ] Write the launch email %%carried:3%% ^t7f3a2
  ```
  It renders as nothing in Obsidian and in Ascend, but is readable in source and survives a vault rebuild.
- **Why:** The carry count must survive vault rebuilds to be useful, which means it belongs in a file. Inline markers are the only place in a task line that survives both the source line and its daily-note copy consistently. `%%...%%` is Obsidian's native comment syntax, so it does not break vault legibility.
- **Affects:** `DESIGN.md` §5. `IMPLEMENTATION.md` task grammar.

**D-13 — How are block IDs generated and what is their lifetime?**

- **Answer:** `^` followed by 6 base-36 characters (`^t7f3a2`). Generated at first commit if the line does not already have one. A collision (astronomically unlikely) causes regeneration. The ID lives on the source line; daily-note copies carry the same ID. A rename or move of the source note does not affect the ID. If the source note is deleted, the daily-note copy keeps its ID and remains completable but has no write-back target.
- **Why:** Obsidian's block-ID convention is the only stable per-line address that survives edits, moves, and renames. Matching by text breaks the moment you fix a typo. Block IDs are the reason commit/complete/remove work across two files.
- **Affects:** `IMPLEMENTATION.md` task grammar. `DESIGN.md` §5 (current text is close but does not specify collision handling or the deleted-source case).

**D-14 — What happens when a repeating task is committed twice?**

- **Answer:** Assume the user may want two copies in the daily note. Both carry the same block ID. The user edits the file to disambiguate if desired. On completion, last-write-wins: ticking either copy flips both, and a second tick of the other copy is a no-op (the Service dedupes by ID and current state).
- **Why:** The user's explicit preference for flexibility over automatic handling. The alternative — a synthetic second ID for the daily copy — breaks the flip-both semantics that ADR-0008 established and would require a second concept.
- **Affects:** `IMPLEMENTATION.md` task grammar.

**D-15 — Does the app write `- [>]` (deferred) automatically?**

- **Answer:** The app can edit yesterday's note, but only through explicit user action in the Yesterday's Review widget. Three actions per line:
  - **Complete** — flip both copies to `- [x]`.
  - **Defer** — write `- [>]` on yesterday's line. The source line is already in the pool; nothing else happens.
  - **Carry** — write `- [>]` on yesterday's line, and add a fresh copy to today's daily note (with a fresh block-ID link if the source has one).
  - **Remove** (`x`) — delete the source line for good. This is the existing remove action.
  
  Special case: a task typed directly into a daily note with no source has nowhere to fall back to. Defer/carry on such a line writes it to `Inbox.md`, the same destination quick-add uses.
- **Why:** Any automatic behaviour here is the silent-rewrite problem in miniature. The user's explicit preference was "let it be the user's choice."
- **Affects:** `DESIGN.md` §5. `IMPLEMENTATION.md` task grammar and Yesterday's Review widget spec.

**D-16 — How much of the carry-over surface ships at stage 1, before the Steward exists?**

- **Answer:** A **Yesterday's Review widget** ships at stage 1. It lists yesterday's unchecked lines with the three buttons above plus `x`. The widget is Steward-free: it works offline, without an AI, without a network. At stage 6, the Steward's assessment becomes a paragraph above the widget, narrating it rather than owning it.
- **Why:** §5 says carry-over appears "in the morning brief's review of yesterday." The morning brief is the Steward, which is stage 6. Without this decision, stage 1 would ship with every unfinished task silently stranded in yesterday's note — the single most common thing that happens to a daily plan. The Steward must narrate the widget, not own it, so the mechanism survives rate limits and outages.
- **Affects:** `DESIGN.md` §5. Stage 1 spec (§6 below).

**D-17 — How far into note interactivity does Ascend go?**

- **Answer:** As far as CodeMirror decorations over standard Markdown, and no further. Clickable checkboxes, rendered tags, hoverable block IDs, inline task affordances — all of these are decorations over text the file already contains, exactly how Obsidian's Live Preview draws a tickable checkbox over `- [ ]`. Full Notion-style functional blocks (embedded database views, block handles, slash-command objects) are rejected because they require syntax only Ascend understands.
- **Why:** The design has already committed to "the vault must stay legible to Obsidian and to Claude Code. No app-only conventions." Notion-style blocks collide with that rule head-on. Decorations over standard Markdown do not.
- **Corollary:** Any interaction that needs a second file to change (commit, defer, delete) belongs in a widget, not in the document. A click inside yesterday's note that silently edits today's note is delightful twice and frightening after that.
- **Affects:** `DESIGN.md` §5. `IMPLEMENTATION.md` editor section.

**D-18 — Should widget data ever be YAML or JSON rather than Markdown?**

- **Answer:** Split by authorship, not by format.
  - **User-authored data** stays Markdown — a table, a list, or YAML frontmatter inside a note. Obsidian renders all three, and the user can hand-edit any of them.
  - **Machine-generated plugin output** may be JSON or YAML, and lives in a `data/` subfolder of the Realm so it is obvious nobody hand-maintains it.
  - **The default remains Markdown**, following §12's email plugin precedent: it writes `email.md`, deliberately, "if the feed breaks, it breaks in a script you can run by hand."
- **Why:** A `.json` file in the vault is legible to Claude Code but not to Obsidian, which shows it as an unsupported file. The Obsidian-legibility rule is what decides this.
- **Affects:** ADR-0011 amendment. `DESIGN.md` §5 widget section.

**D-19 — What happens to chat history when a note is renamed or moved?**

- **Answer:** Rekey on rename/move, using the same mechanism the indexer already needs for `moveMetadata`. Where a stable reference exists (block IDs, or a note UUID in frontmatter if we add one), reattach by that. Otherwise reattach by path match, and if the match is ambiguous, orphan the chat with a "recover" prompt rather than silently reassigning it.
- **Why:** Chat keyed purely by path silently orphans on rename — a real problem given how often notes move. The indexer already solves this class of problem; chat history should use the same mechanism.
- **Affects:** `DESIGN.md` §8. `IMPLEMENTATION.md` Steward storage.

**D-20 — How does the Steward write a summary into a note?**

- **Answer:** After a chat response, one of the offered actions is **"Append summary to note."** It writes a clearly delimited section at the bottom of the focused note:
  ```
  ## Steward summary — 2026-09-18 14:32
  
  <prose summary>
  ```
  It never writes the transcript.
- **Why:** The user's proposal. Summaries keep the note as a note; transcripts would destroy it. The write policy already forbids editing existing content, and appending a delimited section at the end is the least-invasive interpretation.
- **Affects:** `DESIGN.md` §8. `IMPLEMENTATION.md` Steward storage.

**D-21 — Is the stale tool-calling paragraph in `DESIGN.md` §8 a problem?**

- **Answer:** Yes. §8's "two consequences of the free default" paragraph still says free endpoints' unreliable tool calling "is exactly what the index-plus-fetch design depends on." ADR-0015 supersedes index-plus-fetch with app-driven retrieval and removes the loop. The concern about rate limits and small-model quality is still real, but the stated mechanism is no longer the design. The paragraph needs rewriting.
- **Affects:** `DESIGN.md` §8.

**D-22 — Does the Steward keep the app-driven retrieval model?**

- **Answer:** Yes. Stick with ADR-0015. App-driven retrieval plus SQLite FTS5 scales linearly with vault size and does not burn rate limit on tool-call rounds. The answer to the user's "which scales better with rate limits" was: the one without a loop, which is the one already chosen.
- **Why:** Tool-calling loops multiply the number of model calls per request and are exactly where small free-tier models are least reliable. App-driven retrieval is one call per request regardless of vault size.
- **Affects:** `DESIGN.md` §8 (confirmation, not change).

---

### 3.5 Implementation foundation

**D-23 — Repository and package boundary.**

- **Answer:** **One Bun monorepo** with workspaces at `packages/service`, `packages/app`, `packages/extension`, `packages/shared`.
- **Why:** One `bun install`, one `bun run dev`, one place to bump protocol versions, shared types imported directly. The build-system complexity is a one-time cost paid on day one; separate repositories cost every day after.
- **Affects:** `IMPLEMENTATION.md`. `README.md` (project structure section).

**D-24 — What contracts are frozen before production code is written?**

- **Answer:** Exactly four things, and nothing else:
  1. The WebSocket protocol envelope and named messages.
  2. The SQLite schema (v1) with a migration mechanism.
  3. The vault file conventions — `.realm.md` frontmatter, `Core/Presets.md` frontmatter, task grammar.
  4. The extension↔Service message set.
  
  Everything else — UI component props, plugin data contracts beyond v1, the exact shape of a widget's config — evolves freely.
- **Why:** Full freeze is a trap; a partial freeze that covers the cross-process boundaries is what actually prevents rework. UI props change cheaply; a message shape change means three packages move at once.
- **Affects:** `IMPLEMENTATION.md` protocol section.

**D-25 — Vault and git writer contract.**

- **Answer:** **Option A.**
  - The Service is the sole writer.
  - Writes are atomic: temp file in the same directory, `fsync`, `rename`.
  - Pull-rebase before every push. On conflict, halt auto-commit, keep both versions, notify. Never resolve unattended.
  - With no remote configured, pull-rebase is a no-op and push is skipped. Local commits continue on the same timer.
- **Why:** This is what `DESIGN.md` §4 already requires, and the "remote optional" decision (D-9) means the same contract is safe for a day-one user with no remote. It satisfies the user's earlier "remote optional" answer without weakening ADR-0014.
- **Affects:** `IMPLEMENTATION.md` vault/git section.

**D-26 — Browser and OS support for the first extension release.**

- **Answer:** **Windows + Chromium first.** Chrome and Edge share MV3 mechanics and one adapter covers both. Firefox gets an isolated adapter at stage 2 or 3, when it is cheap. Native messaging (D-1) works in all three, so the discovery path does not need rework.
- **Why:** Fastest path to a working Focus stage. The "every browser" product statement is a destination, not a stage-1 requirement. Isolating browser-specific code behind an adapter now means Firefox does not block the core Service and UI later.
- **Affects:** `IMPLEMENTATION.md`. `DESIGN.md` §2 may need a footnote.

**D-27 — What exactly counts as a usable stage-1 release?**

- **Answer:** **Option A.** Vault bootstrap, Core and Realms, Notes, daily note, Task Pool, Yesterday's Review widget, Welcome tab, SQLite rebuild, local git status. That is the minimum usable product.
- **Why:** It is the thing the user would use daily. Option B adds Focus and doubles the first release across two architectural pieces. Option C adds the Steward and makes the first release depend on the flakiest component. Option D validates nothing.
- **Acceptance bar:** *The user can use it as their daily driver for a week without opening `ascend-v3`.*
- **Affects:** §6 below. `DESIGN.md` §15 (build order — confirm alignment).

---

### 3.6 Implementation holes resolved

These were surfaced in a third source document ("Implementation holes and suggested directions"). Each is resolved below.

**H-1 — Build system and dev flow.** Bun workspaces at `packages/`. `bun install` at root. `bun run dev` starts the Service and a Vite dev server for the app in parallel; the extension builds to `dist/extension/`. `bun test` runs unit and integration tests. Use Vite for the app (mature React DX, HMR) and Vite with `@crxjs/vite-plugin` for the extension (or esbuild if the CRX plugin proves awkward). Development: Service on a random port, Vite dev server on a fixed port proxying to it. Production: Service serves the built app directly.

**H-2 — Protocol.** Versioned envelope: `{ v: 1, id: string, kind: 'command'|'response'|'event'|'error', type: string, payload: unknown }`. Commands and events are named (`note.read`, `task.commit`, `dungeon.start`, `dungeon.tick`, `block.rules.updated`). Errors are typed: `{ code, message, details }`. Reconnection: the client sends `hello { since }` and the Service replays events since `since` or sends a full state snapshot. Idempotency: every command carries a client-generated `id`; the Service deduplicates on it for 60 seconds.

**H-3 — Localhost security formalised.** Native messaging for discovery (D-1). All HTTP and WebSocket routes pass through the same auth middleware. The token is one-time-use for the initial tab handshake, then exchanged for a `HttpOnly`, `SameSite=Strict` session cookie (D-2). Extension IDs are allowlisted by Origin; when the extension is reinstalled and the ID changes, the CLI updates the host manifest. Plugin execution runs in a separate process with working directory set to the vault, no network by default, and output read-only. Markdown rendering sanitises HTML; relative links resolve against the note path; absolute file links and `file://` are stripped. Git subprocess arguments are always passed as an array, never interpolated.

**H-4 — Vault and git operations.** Atomic write = temp file in same directory + `fsync` + `rename`. Paths are normalised to forward slashes in the index and native on disk. Line endings are preserved as-found; the Service does not touch them. Git credentials are handled by the system credential helper, never stored. Startup pull only if a remote is configured and the last fetch was more than 5 minutes ago. Pull-rebase is a no-op if the remote has not moved. Push failure retries with exponential backoff (30 s, 2 m, 10 m), then notifies via the extension and shows a state indicator in the tab. `.ascend/` is gitignored and backed up only if the user opts in. External edits (in Obsidian) are picked up by rescan on tab focus, plus a **30-second background poll of the vault root's `lastModified`** for plugin and long-open-tab cases. A crash mid-write leaves a `.tmp` file that is cleaned on next startup.

**H-5 — Task grammar.** Reminder syntax: leading `HH:MM` at line start (`- [ ] 09:30 Call mom`). No time, no notification; unparseable time is treated as text. Block IDs: `^` + 6 base-36 chars (D-13). `- [>]` is parsed as deferred, distinct from `- [ ]` and `- [x]`. Completion is transactional: one SQLite write, both files written, both reverted on failure. Daily-note boundary is local midnight (configurable later). Carry count is the inline marker (D-12).

**H-6 — Documentation reconciliation.** Known stale or contradictory text to fix:
- ADR-0005 and ADR-0006 still use "tray" language even though ADR-0017 removes the tray.
- `DESIGN.md` §2 says the extension does exactly three things; `CLAUDE.md` lists four by including Reminder notifications. Correct to four.
- `DESIGN.md` §3 says "six widgets ship initially" but §5's universal list includes Notes, Task Pool, Garden, Dungeon launcher, Chat, Streaks, and Analytics summary. Rewrite §3's line to describe the catalogue, and let stage 5's deliverable be the six that ship first.
- `PORTING.md` says `NoteEditor.tsx` must gain inline image rendering; the ported file reportedly already contains an `ImageWidget`. Verify, then correct the line.
- The "no filesystem change notifications" claim needs a companion note: focus-rescan + 30-second poll is the strategy. Add to `DESIGN.md` §4.

**H-7 — Old UI source extraction.** Extract only these from `ported/`: `Heatmap365`, `Heatmap90`, `FocusHeatmap`, `AreaChart` + `smoothPath`, `BarRow`, `QualityRing`, `ChartToggle`, `ImageWidget` if present, `FrontmatterService`, `MetadataIndexer` (rewritten for SQLite), `DailyNoteService` (retargeted to `/Core/Daily/`), `NoteEditor` (verified against current CodeMirror 6). Everything else is built new.

**H-8 — Testing.** Start with pure-function tests on day one: frontmatter parsing, task line parsing, block ID generation and matching, carry logic, session aggregation, Garden and streak mathematics. Then Service integration tests: SQLite schema, migrations, rebuild, git operations against a local bare repo, WebSocket auth (browser Origin path, token path, hostile origin rejected). Then extension tests: rule generation, message serialisation. Then one Playwright happy path per stage, not more.

**H-9 — Plugin trust posture.** Local plugins are trusted (the user wrote them). Registry plugins are unsigned at v1 and run at the user's own risk, with three safety rails: (1) declared output directory only, (2) output validated against the data contract before any widget reads it, (3) never any UI code executed — data only. State this in `DESIGN.md` §12 now so the registry has a posture to build toward.

---

## 4. Stage plan

All eight stages, in plain terms.

**Stage 1 — Spine.** The user can open the app, create Realms, write notes, plan the day, commit tasks, and carry yesterday's unfinished work forward. Replaces what they open `ascend-v3` for every day. No blocking, no AI, no captures.

**Stage 2 — Focus.** The user can start a Dungeon, sites get blocked across every browser with the extension, the side panel shows a countdown, quick-capture works, Reminders fire. Replaces the specific reason `ascend-v3` was abandoned.

**Stage 3 — Capture.** Right-click any page, save text or image to a Realm.

**Stage 4 — Repo status.** The Coding Realm reports on bound repos: branch, ahead/behind, uncommitted count, last commit. GitHub PRs later within the stage.

**Stage 5 — Garden and analytics.** Heatmaps, streaks, focus-minute analytics. Built after there is data worth charting.

**Stage 6 — Steward.** Anchored chat, Core knowledge base, morning brief, evening review, onboarding, FTS search, BYO key.

**Stage 7 — Partner feed and plugins.** The daily summary the user copies and sends, the plugin system, the registry.

**Stage 8 — Paid infrastructure.** Account, managed Steward proxy, hosted sync. Gated on a number, not a feeling.

---

## 5. Stage 1 — concrete spec

**What ships:**

1. **Repo skeleton.** Bun workspace: `packages/service`, `packages/app`, `packages/extension` (stub), `packages/shared`. `bun install && bun run dev` works on day one.
2. **Service.** Bun, `Bun.serve()`, `bun:sqlite`, loopback bind + random port + token. WebSocket with `hello` / `state` / `command` / `response` / `event`. Native messaging host manifest generated by the CLI on first run.
3. **Vault bootstrap.** `ascend --vault <path>` on first run writes a config next to the SQLite database. If the vault is empty, seed `Core/`, `Core/Daily/`, `Core/Sessions/`, `Core/Presets.md`, and three Realm folders (`Coding/`, `Studying/`, `Writing/`), each containing `.realm.md`, `Tasks.md`, and `Inbox.md`.
4. **Indexer.** Scans the vault on startup, on tab focus, and every 30 seconds in the background. Indexes frontmatter, tags, backlinks, checklist lines, and `.realm.md` config. Path exclusions: `Core/Daily/`, `Core/Sessions/`, dotfile notes. Frontmatter override: `tasks: false`.
5. **Git layer.** Local commits on a 15-minute timer and on quit. Push only if a remote is configured. Pull-rebase before push, halt on conflict, notify.
6. **App UI.** See §6.
7. **Welcome tab.** Standalone. Explains Realms, the daily note, and the pool. Lets the user create a Realm and a note by hand. Says the Steward is coming.
8. **Notes route.** Tabs, file tree, CodeMirror editor with inline image rendering, decorations for checkboxes and tags, block-ID support.
9. **Daily note.** One per day, in `Core/Daily/`, pinned by default.
10. **Task pool widget.** Reads the index, 2–3 columns, click to commit, `x` to remove, an input that adds to `Tasks.md`.
11. **Yesterday's Review widget.** Lists yesterday's unchecked lines with three buttons per line (carry / defer / complete) plus `x`. Writes `- [>]`, carry markers, and daily-note copies as needed (D-15).

**What does not ship at stage 1:** Presets, Dungeon, extension blocking, side panel, captures, Steward, Garden, analytics, repo status, plugins, account.

**Acceptance bar:** usable as the user's daily driver for a week without opening `ascend-v3`.

---

## 6. Stage 1 UI frame

Provisional; the user is still researching the fine details (see §12). This is the shell so the app can be built.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Core   Coding   Studying   Writing   +                              │  ← Realm tabs
├──────────┬───────────────────────────────────────────┬───────────────┤
│          │  Note1  Note2  ×                          │               │
│  files   ├───────────────────────────────────────────┤   icons       │
│  and     │                                           │   vertical    │
│  folders │           Notes widget (editor)           │               │
│          │                                           │  chat         │
│  ────    │                                           │  dungeon      │
│  settings│                                           │  ...          │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Task Pool (accordion, collapsed)       │               │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Yesterday's Review (accordion)         │               │
│          ├───────────────────────────────────────────┤               │
│          │  ▸ Garden (accordion, stubbed at s1)      │               │
└──────────┴───────────────────────────────────────────┴───────────────┘
```

- **Realm tabs** at top, Core first, `+` for new.
- **Left sidebar**: file and folder tree for the current Realm. Settings gear at the bottom.
- **Main area**: Notes widget, occupying the most space. Accordion widgets below for Task Pool, Yesterday's Review, Garden (stub at stage 1). Order and default open/closed state declared in `.realm.md`.
- **Right rail**: thin vertical icon strip. Each icon opens a side panel. At stage 1 only Settings and (stub) Chat. Dungeon joins at stage 2, Chat at stage 6.
- **Per-Realm theming**: background, typography, colour applied via CSS custom properties loaded from `.realm.md`. Stage 1 needs the mechanism to exist even if only three presets ship.

The user's stated UI intent, captured for the record:
- Realm tabs at the very top.
- Notes as the default focus and largest space-taker per Realm.
- Accordion-style widgets (fixed + expanded or collapsed).
- Left sidebar for files/folders, clickable to open in the notes widget. Settings at the bottom.
- Thin right rail of icons, each popping a side panel (AI chat, preset + dungeon, etc.).
- Other widgets can lay on the page above or below the notes widget.

---

## 7. Plain-language explainers

### 7.1 Plugin, Widget, Data Contract, API

Four things, one analogy — a spreadsheet.

- **Plugin** — a script the user writes that produces data. In spreadsheet terms, a formula that pulls numbers from somewhere. Example: a script that fetches unread email count and writes it to a file.
- **Widget** — a panel in the UI that shows something. The rectangle on the screen. Example: a chart panel.
- **Data Contract** — the agreed shape of the data the plugin writes and the widget reads. The rule that says "the file must have a date column and a value column." Without it, plugin and widget cannot talk.
- **API** — the thing the plugin calls to get external data (GitHub's API, Gmail's API, the Service's own API). The plugin's problem, not the widget's.

The design's rule: **plugins ship data, widgets read it, neither ships UI code to the other.** A plugin never contains a rectangle. A widget never fetches anything. They meet at the data contract. This is why a Business Realm and a Graphics Realm can use the same Chart widget with different plugins behind it.

### 7.2 Block IDs

Obsidian has a convention: put `^abc123` at the end of any line and that line gets a permanent address. Another note can link to it (`[[MyNote#^abc123]]`), and the link survives the note being renamed, moved, or edited around that line — because the ID travels with the line, not the position.

Ascend uses this for tasks. When the user commits a task from `Projects/Launch.md` into today's daily note:

```
Projects/Launch.md             - [ ] Write the launch email ^t7f3a2
Core/Daily/2026-09-18.md       - [ ] Write the launch email ^t7f3a2
```

Two lines, one ID. Tick either, the Service flips both. The project note keeps *what* was done; the daily note records *when*. If `Launch.md` is renamed to `Product Launch.md`, the link still works.

Without block IDs, matching would be by text, which breaks the moment a typo is fixed.

---

## 8. Glossary additions

Additions or amendments to `CONTEXT.md`.

- **Tasks.md** — the Note in each Realm that the Task Pool's quick-add input writes to. Distinct from `Inbox.md`, which is the destination for web Captures. *(New entry.)*
- **Preset** — amend the current entry. Presets are user-level, live in `Core/Presets.md`, and are not owned by a Realm. A Realm's `.realm.md` names which Presets it surfaces and which is the default. *(Amendment.)*
- **Interruption** — time within a Session where the browser tab was hidden for more than 5 seconds. *(Amendment, adds the operational definition.)*
- **Yesterday's Review** — a widget that lists yesterday's unchecked Tasks with actions to complete, defer, carry, or remove them. Operates without the Steward. *(New entry.)*
- **Deferred** — a Task line marked `- [>]`, indicating it was explicitly postponed rather than abandoned. Distinct from uncompleted. *(New entry.)*
- **Carry count** — the number of times a Task has been carried forward, stored inline in the task line as `%%carried:N%%`. *(New entry.)*

---

## 9. Documents to produce

The coding agent must produce or amend the following.

### 9.1 New ADRs

**ADR-0018 — Presets are user-level, not Realm-owned.**
Body: the problem (only allowlist is Realm-specific), the decision (Presets in `Core/Presets.md`, Realm carries allowlist in `.realm.md`), the resolution order at Dungeon start (D-6), the rejected alternative (Realm-owned with duplication), and the consequences (a single Preset means the same thing everywhere; the Dungeon launcher must show the effective allowlist).

**ADR-0019 — Native messaging for Service discovery.**
Body: the problem (extension needs a random port and a token; neither can be discovered safely from a browser context), the decision (OS-mediated native host returns `{ port, token }`), the rejected alternatives (fixed port, file read, port scan), and the consequences (host manifest installed by the CLI; extension ID changes require manifest update).

### 9.2 Amendments to existing ADRs

- **ADR-0005 and ADR-0006** — remove all tray-related language.
- **ADR-0011** — amend to include D-18 (data format by authorship: user-authored stays Markdown; machine-generated may be JSON/YAML in a `data/` subfolder; default remains Markdown).
- **ADR-0014** — clarify that with no remote, pull-rebase is a no-op and push is skipped; local commits continue regardless. Remote is a setting the user turns on.

### 9.3 Amendments to `DESIGN.md`

- **§2** — the extension does four things, not three (add Reminder notifications).
- **§3** — rewrite the "six widgets ship initially" line so it describes the widget catalogue, with the six as "what ships first at stage 5."
- **§4** — vault path from `ascend --vault <path>`, persisted to config next to SQLite, changeable in settings. Remote optional from stage 1. Add the rescan-plus-30-second-poll strategy as a companion to "no filesystem change notifications."
- **§5** — `Tasks.md` as the pool's home note; quick-add writes there. `Inbox.md` remains for web Captures. Add the Yesterday's Review widget at stage 1 (D-16). Add task grammar details: reminder syntax, block-ID generation and collision handling, deferred marker parsing, carry marker, completion transactionality, midnight boundary, repeating-task duplicate IDs.
- **§5 widget section** — add D-17 (interactivity only as CodeMirror decorations over standard Markdown) and D-18 (widget data formats).
- **§6** — Preset resolution order at Dungeon start (D-6). Presets are a first-class page.
- **§6** — Interruption definition (D-3).
- **§8** — rewrite the "two consequences of the free default" paragraph to remove the stale index-plus-fetch reference (D-21). Add D-19 (chat history rekeying) and D-20 (summary-into-note flow).
- **§12** — add the plugin trust posture (H-9).
- **§15** — confirm the build order still aligns with stage 1 being "spine only" (D-27).

### 9.4 Amendments to `CONTEXT.md`

All entries listed in §8 above.

### 9.5 New document — `IMPLEMENTATION.md`

A single reference collecting the operational decisions that `DESIGN.md` deliberately does not contain. Sections:

1. **Repo and build** — Bun workspace layout, dev flow, build targets, test commands (H-1).
2. **Protocol** — envelope, command and event naming, error shapes, reconnection, idempotency (H-2).
3. **Security** — native messaging discovery, token handshake, session cookie, Origin allowlist, plugin isolation, Markdown sanitisation, subprocess argument safety (H-3, D-1, D-2).
4. **Vault and git** — atomic writes, path normalisation, line endings, credential handling, startup pull, push failure backoff, `.ascend/` policy, external-edit handling (H-4, D-8, D-9, D-25).
5. **Task grammar** — reminder syntax, block IDs, deferred markers, completion transactions, daily-note boundary, carry markers, repeating tasks (H-5, D-12, D-13, D-14, D-15).
6. **Indexer** — which notes contribute to the pool, path exclusions, frontmatter override, rescan strategy (D-10, H-4).
7. **Testing** — test matrix by tier, starting with pure-function tests on day one (H-8).
8. **Browser support** — Chromium first, adapter pattern for Firefox (D-26).

### 9.6 Amendments to `PORTING.md`

- Verify and correct the `NoteEditor.tsx` inline image rendering claim.
- Confirm the extraction list in H-7 is what ports and everything else is dropped.

### 9.7 Amendments to `README.md`

- Add the workspace layout once the repo skeleton exists.

---

## 10. Items awaiting user decision

These are the only four items still open. Everything else is decided.

1. **Widget rendering vs. peculiar Markdown rendering.** The user is researching whether widgets should be separate from notes, or whether Ascend should render some Markdown in richer ways (Notion-style functional objects within a page). Until this is decided, the widget system uses the standard Markdown-plus-frontmatter data source specified in D-18. **[user]**

2. **Notes as the largest surface — detailed interface.** The user is researching. The stage-1 UI frame in §6 is provisional and buildable, but the fine details of tab behaviour, widget accordion behaviour, and per-Realm theming are open. **[user]**

3. **Stage-1 acceptance bar.** Confirm or amend: *"usable as the user's daily driver for a week without opening `ascend-v3`."* If this is wrong, the stage-1 scope is wrong. **[user]**

4. **Confirm the UI frame in §6.** Not the details — just the shape. Tabs on top, files left, notes centre, icons right, widgets accordion below. If the shape is wrong, say so before the shell is built. **[user]**

---

## 11. Cross-reference — every question raised this session

For completeness, every question and its resolution status.

| # | Question | Decision | Status |
|---|---|---|---|
| Q1 | How does the extension learn the Service's port? | D-1 | Decided |
| Q2 | How does the app tab receive the token? | D-2 | Decided |
| Q3 | How are DNR rules kept in sync? | D-5 | Decided |
| Q4 | What counts as an Interruption? | D-3 | Decided |
| Q5 | Where do Preset files live? | D-6 | Decided |
| Q6 | Where does the carry count live? | D-12 | Decided |
| Q7 | How are block IDs generated and what is their lifetime? | D-13 | Decided |
| Q8 | What happens on a repeat commit of a repeating task? | D-14 | Decided |
| Q9 | Does the app write `- [>]` automatically? | D-15 | Decided |
| Q10 | Should the stale tool-calling text be reconciled? | D-21, D-22 | Decided |
| Q11 | What happens to chat on rename/move? | D-19 | Decided |
| Q12 | How does the Steward write a summary? | D-20 | Decided |
| Q13 | How much Welcome tab ships at stage 1? | D-16, §5 | Decided |
| Q14 | Realm creation flow? | Deferred (part of UI research) | Open |
| Q15 | Hotkey handling for Realm switching? | Deferred to later stage | Deferred |
| Q16 | Plugin vs. widget vs. data contract vs. API? | §7.1 | Explained |
| Q17 | Hosted-sync obligations (encryption, deletion, export)? | Deferred to stage 8 | Deferred |
| Q18 | Managed Steward rate limiting? | Deferred to stage 8 with a seam left now | Deferred |
| Q-I1 | Repo boundary? | D-23 | Decided |
| Q-I2 | Which contracts to freeze? | D-24 | Decided |
| Q-I3 | Vault/git writer contract? | D-25 | Decided |
| Q-I4 | Browser support for first extension release? | D-26 | Decided |
| Q-I5 | Definition of a usable stage-1 release? | D-27 | Decided |
| Q22 | Carry-over surface at stage 1? | D-16 | Decided |
| Q23 | Which notes feed the Task Pool? | D-10 | Decided |
| Q24 | How does the Service learn the vault path? Is remote required? | D-8, D-9 | Decided |
| Q25 | How far into note interactivity? | D-17 | Decided |
| Q26 | Should widget data ever be YAML/JSON? | D-18 | Decided |
| — | Should there be a living Tasks/Pool document? | D-11 | Decided (yes) |

**End of document.**

## 13. Reconciliation note — final Stage 1 pass (2026-09-19)

This brief records the 2026-09-18 session. Its D-11 wording describes the earlier hand-typed
task destination. The later Stage 1 review (R-1) and ADR-0022 resolve the destination model as
Reading B: the Task Widget is the sole capture surface, writes exactly one destination, and the
Task Pool has no input. The Pool quick-input is a separate Stage 1 fallback that always writes to
the current Realm's `Tasks.md`; it is not dual-write and is not deferred. `Inbox.md` remains the
web-Capture destination. This note supersedes any implication that the Pool itself writes.