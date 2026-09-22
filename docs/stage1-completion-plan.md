# Stage 1 completion plan

**Date:** 21 September 2026
**Status:** working plan, revised as items land

This does not replace the substage plan in
[`stage1-product-requirements-document.md`](./stage1-product-requirements-document.md) §6. That
document defines *what* Stage 1 is and still governs scope and exit criteria. This one records
*where the code actually is* against it, and the order the remaining work should be done in. The
PRD was written before any code existed, which is why all thirty-five of its progress checkboxes
are still unticked while a fair amount of Substage 1.1 and 1.2 is in fact built.

Everything described here is uncommitted working-tree state as of the date above.

---

## 1. What exists

Four-package Bun workspace, roughly 2,000 lines.

| Package | Lines | State |
|---|---|---|
| `service` | ~1,250 | CLI, config, lock file, SQLite + migrations, logger, native host, HTTP API, vault operations |
| `app` | 629 | React shell — notes, tasks, daily, projects, search, settings views |
| `shared` | 92 | Types |
| `extension` | 0 | `package.json` only; `src/` is empty |

`packages/service/src/vault.ts` is the furthest along: bootstrap, Realm and Project creation,
task parsing with block IDs and carry counts, commit-to-daily, backlinks, filesystem search.

---

## 2. Substage status

Verified by reading the source and running `bun run typecheck`, not by inspection of intent.

| Substage | Verdict | What is actually true |
|---|---|---|
| **1.1** Repo, runtime, bootstrap | **Most of the way** | Workspace, config dir, dev/prod split, lock file, random port, logger and CLI all exist. `bun run dev` is broken — it points at `scripts/dev.ts`, and `scripts/` is empty. |
| **1.2** Vault, files, data model | **Half** | Bootstrap and seeding work and match `IMPLEMENTATION.md`. Atomic write exists but is bypassed by a bug. **No indexer** — SQLite tables are created and never written to; every task read walks the filesystem. No rescan, no polling. Note UUIDs are written only on a code path that cannot be reached. |
| **1.3** Notes, navigation, linking | **Shell only** | File tree, Realm list and view tabs render. The editor is a `<textarea>`, not CodeMirror. No note tabs, no pinning, no per-Realm theming. Search and backlinks exist server-side as filesystem scans. |
| **1.4** Tasks, subtasks, daily | **Partial, with corruption** | Pool, add, commit and complete are wired end to end. Task toggling corrupts the Markdown line (§4). No subtask parent/child rules, no Yesterday's Review, no repeating-task handling. |
| **1.5** Projects | **Mostly** | Folder-with-`index.md` creation and enumeration work per ADR-0021, and task counts roll up. Untested; nested-folder exclusion unverified. |
| **1.6** Search, linking, polish | **Not started** | Empty states exist. No keyboard navigation, no accessibility pass, and `styles.css` is missing entirely. |
| **1.7** Verification | **Not started** | `packages/service/tests/` is empty. `bun test` passes vacuously. |

Two Stage-1 scope items from PRD §5 have no code at all: **local git integration**
(`/api/status` returns a hardcoded `gitState: "unavailable"`) and the **WebSocket protocol** of
`IMPLEMENTATION.md` §2 (the server has a stub that echoes `{ok:true}`; the app is HTTP-only).

---

## 3. Phase 0 — make it build — **done, 21 September 2026**

Nothing else could be verified until these five were done. None was deep work.

Verified afterwards: `bun run typecheck` and `bun run build` pass; `bun run dev` starts the
Service on a random port and Vite on 5173 with its proxy pointed at it; the Service bootstraps a
vault and answers `/api/status`, `/api/realms` and `/api/tasks`; `/api/stop` shuts it down and
clears the lock.

1. **`packages/app/src/App.tsx` is truncated** at line 513, mid-JSX, with three unclosed elements. The `projects`, `search` and `settings` views are named in the view tabs and never rendered.
2. **`packages/app/src/styles.css` does not exist** and `main.tsx` imports it. Every `className` in `App.tsx` currently resolves to nothing.
3. **`scripts/dev.ts` does not exist.** Root `bun run dev` fails.
4. **`Task.indent` is required in `packages/shared/src/index.ts`** and never set in `vault.ts`. The Service fails typecheck.
5. **`packages/extension/build.ts` and `src/background.ts` do not exist**, so root `bun run build` fails at the last step. Stage 1 does not need the extension — either stub the build or drop it from the root script and record why.

Two further type errors surfaced once the file parsed — `setLogs` and `setTasks` were being
handed response envelopes rather than their contents — and `/api/daily` was returning a Note
without its `id`. Both fixed. The app's `tsconfig.json` was also missing `jsx`, so it had never
compiled.

---

## 4. Phase 1 — correctness, before a real vault is attached — **done, 21 September 2026**

Ahead of any feature work, because two of these damaged notes and one gave away the vault.
Covered by 27 tests in `packages/service/tests/`, which is where the repo's test suite starts.

**1. `saveNote` discards the edit.** `packages/service/src/vault.ts:50` — when the file exists,
`finalContent` is computed from `existing` and the incoming `content` is dropped. Saving an
existing note rewrites the old text. `content` is only reachable when the file is new.

**2. `updateTask` corrupts the line.** Same file — `parsed.indent` is a number
(`match[1].length`) interpolated as leading whitespace, so ticking a top-level task rewrites it
as `0- [x] …`. Every toggle mangles the Markdown. Needs `" ".repeat(parsed.indent)`.

**3. `/api/handshake` hands the token to anyone who asks.** `packages/service/src/api.ts` — the
route sits above the authorisation check and returns `token` in its body, while `corsHeaders`
echoes any `Origin` with `access-control-allow-credentials: true`. Any page can `fetch` it on a
guessed port, read the token, and use `x-ascend-token` for full vault access. `IMPLEMENTATION.md`
§3 specifies the opposite: a one-time-use token, an `Origin` allowlist, hostile origins rejected.

Smaller, same phase:

- `ascend` with no `--vault` always throws, even when config holds one — `runCli` guards before reaching `foreground()`, which handles that case correctly.
- Background start spawns the child with `--environment <value>` and `--no-bootstrap`; `parseArgs` understands neither, so the child re-bootstraps under the wrong environment.
- `config set` writes the original values back over the mutation, so nothing persists.
- `installNativeHostIntoDirectory` copies each file onto itself, so no executable reaches a browser directory. ADR-0019's discovery path does not work.
- `uniquePath` tests existence with `readdir` on a file path, which throws `ENOTDIR` rather than returning false when the file exists.
- `DEFAULT_EXTENSION_ID` is not a valid Chrome extension ID.

Two more surfaced while writing the tests, both worse than anything on the original list:

**`parseTaskLine` rejected every task at column zero.** Its guard was `!match[1]` on the indent
capture, which is `""` — falsy — for an unindented line. Only *subtasks* ever parsed, so the
Task Pool was structurally empty and `/api/tasks` returned `[]` no matter what the vault held.
This, not the bootstrap seeding, was the real reason the pool looked empty at the end of Phase 0.

**The parser and `IMPLEMENTATION.md` disagreed on task grammar.** §5 documents
`- [ ] Write the launch email %%carried:3%% ^t7f3a2` — carry count, then block id. The pattern
required the reverse, so any line written the documented way failed to parse at all. The parser
now lifts both off the tail in either order, and `renderTaskLine` emits the documented one.

Three further fixes came out of exercising the CLI:

- `ascend start` spawned `cli-commands.ts`, which has no `import.meta.main` block, so the child exited immediately and `waitForLock` always timed out. It spawns `cli.ts` now. The command had never worked.
- `start` then held the shell open, because the detached child was still ref'd. It is unref'd.
- `ascend stop` printed a socket error on every run: `/api/stop` tore the server down before its own response was flushed, so the CLI fell through to killing the process. The response is flushed first and shutdown is graceful.

**Verified:** `bun run typecheck`, `bun test` (27 passing) and `bun run build` all pass;
`ascend start` → `status` → `stop` runs clean with no stale lock; `ascend` with no `--vault`
falls back to the configured vault; a hostile origin gets a 401 from `/api/handshake` with no
CORS headers and no token in the body.

**Still open from IMPLEMENTATION.md §3:** the handshake token is long-lived rather than
one-time-use. Making it single-use means giving the CLI its own credential, since `status` and
`stop` reuse the lock token on every call. That is a Phase 2 change, not a Phase 1 one.

---

## 5. Phase 2 — finish the substages

Ordered so each step is usable when it lands, consistent with `DESIGN.md` §15.

**2.1 — The indexer (Substage 1.2). — done, 22 September 2026**

The v1 schema from [`stage1-review-and-recommendations.md`](./stage1-review-and-recommendations.md)
§4.2 is now `db/schema/001_initial.sql`, with its REBUILDABLE / NOT REBUILDABLE split written into
the file so the property is visible where someone would add a table. `indexer.ts` fills it;
`/api/tasks`, `/api/search`, `/api/backlinks`, `/api/projects` and `/api/realms` are queries
against it, and every route that writes reindexes the note it touched.

- **Rescan** runs on tab focus (the app reloads only when something actually moved) and on a 30-second Service poll, per `IMPLEMENTATION.md` §5.
- **Exclusions** are by path: `Core/Sessions/` never yields tasks, `Core/Daily/` is indexed as `role = 'daily-copy'` so completion can find both sides but stays out of the pool, dotfile notes are configuration rather than notes, and `tasks: false` in frontmatter opts a note out.
- **Search** is FTS5 over title and body (ADR-0015), and backlinks resolve `[[wiki links]]` by path or basename, keeping broken links with a null target rather than dropping them.
- **A schema change drops the rebuildable tables and rebuilds from the vault**, which is the cheap correct move for a cache and exercises the rebuild path on every version bump.

Three things came out of this that were not on the list:

- **The vault root was being seeded as a Realm** — `.realm.md`, `Tasks.md`, `Inbox.md` and `Projects/` at the top level — but `listRealms` only ever returns subdirectories, so anything written there was invisible. Core now gets those three, and a new Realm gets an `Inbox.md` it was previously promised and not given.
- **Core's own `.realm.md` was never read.** `listRealms` hardcoded `config: {}` for Core, so its widget list and theme were unreachable.
- `listProjects`, `searchNotes` and `getBacklinks` are deleted from `vault.ts`. The index answers all three, and leaving a second implementation of a query is how the two drift apart.

**Verified:** 47 tests pass, including twenty covering the indexer. Against a real vault: the Task
Pool returns its tasks for the first time, a task committed to the Daily Note stays out of the
pool while remaining findable by block id, an externally created note is picked up by `/api/rescan`
(`changed: 1`), FTS finds it by body text, and a `[[Goals]]` link resolves to `Core/Goals.md`.

**Note for 2.4:** completing a source task does not yet tick its Daily copy. That write-back is
ADR-0008's, and it belongs with the rest of the task work.

**2.2 — Note identity (Substage 1.2). — done, 22 September 2026**

Every Note now gets a UUID at creation and keeps it. `seedNote` carries identity into the
bootstrap seeds, a new Realm's `Tasks.md` and `Inbox.md`, a project's `index.md`, and a file
created by writing the first task into it. `.realm.md` stays without one, being configuration
rather than a Note, and Daily Notes stay without frontmatter by design.

`ensureVaultIdentity` is the one-time, git-visible migration `IMPLEMENTATION.md` §5 asks for: it
prepends `id:` and `created:` to notes that lack them, leaves every other key alone, leaves a note
that already has an id byte-for-byte untouched, and is guarded by a `note_identity` flag in
`meta` so it runs once. It writes through the same temp-file-and-rename path as any other note
write.

The indexer tolerates a duplicate id — two notes can share one if a file was copied on disk, and
`notes.id` is UNIQUE — by indexing the copy without an id rather than failing the scan. Path
stays authoritative, so nothing downstream depends on the difference.

**One thing found on the way, worse than the item itself.** `writeIfMissing` did not do what its
name says: `writeFile` defaults to flag `w`, so it overwrote, and its `EEXIST` catch was dead
code. Since `bootstrapVault` runs on every Service start, **every restart reset `Goals.md`,
`Profile.md`, `Schedule.md`, `Presets.md` and every `Tasks.md` and `Inbox.md` to their seed
content.** It now opens with `wx`. This was the single most destructive bug in the codebase and
nothing about note identity would have mattered while it stood.

**Verified:** 60 tests pass. Against a real vault carrying notes written before ids existed, the
migration added an id to 11 notes, kept a draft's `status: draft`, left the Daily Note alone,
logged once, and changed nothing on the next start.

**2.3 — The editor (Substage 1.3). — base layer done, 22 September 2026**

The `<textarea>` is gone. `packages/app/src/NoteEditor.tsx` is CodeMirror 6 with Markdown and GFM,
syntax highlighting, history and search, themed from the same CSS variables as the rest of the
app. Its props match the ported component's exactly, and `decorations` is the seam the ported
live-preview layer plugs into.

- **Note tabs** are per Realm, because switching Realm is meant to change the whole interface rather than carry the last Realm's notes across.
- **Pins are global and capped at three**, stored in SQLite via `/api/pins` — they are app state, and the browser is not somewhere the Service can reach.
- **Per-Realm theming** reads the `view:` block from `.realm.md`. Only `--bg`, `--accent` and the font are set; surfaces, lines and text are derived with `color-mix`, so one override restyles the workspace coherently. A new Realm gets a palette picked from its name, because DESIGN.md §3 wants Realms to look drastically different and an identical-looking Realm is the failure being designed out.

**The frontmatter parser had to be replaced to get there.** `.realm.md`'s documented `view:` map
and `widgets:` list of maps could not be read at all: both the parser in `vault.ts` and the ported
`FrontmatterService` are flat, one key-value pair per line, so `view` parsed as an empty list.
`frontmatter.ts` is a small YAML subset — nested maps, sequences, sequences of maps, inline flow
arrays, quoted scalars, typed scalars — covering `.realm.md` and `Core/Presets.md` as documented.
It is deliberately not YAML; when the vault needs anchors or multi-line scalars, that is the moment
to take a real parser as a dependency.

**Two bugs found by running the app in a browser rather than trusting the build:**

- **The app could not authenticate to its own Service.** A same-origin fetch sends no `Origin` header, and the app never called `/api/handshake`, so every request was a 401 — which Phase 1's tightening turned from "worked by accident" into a hard failure. Serving the app's document now sets the `HttpOnly`, `SameSite=Strict` session cookie, which is what `IMPLEMENTATION.md` §3 describes; in development Vite serves the document, so its proxy presents the dev origin instead.
- The Realm template wrote `kind: workspace`, which is not one of the two values the schema's CHECK constraint or `IMPLEMENTATION.md` allow.

**Verified in Chrome**, not just by typecheck: the editor renders with Markdown highlighting, a
pinned note survives a Realm switch while unpinned tabs do not, and creating a Realm repaints the
workspace from its own `.realm.md`.

**Known gaps, both for the decoration pass:** frontmatter renders as a setext heading in the
editor, because `---` is a valid Markdown rule and the base layer has no YAML awareness; and
`scripts/dev.ts` does not always kill Vite when the Service stops, leaving port 5173 held.

**2.3 — the decoration layer. — done, 22 September 2026**

`decorations.ts` is live preview on Obsidian's model, not Notion's: the file stays plain
Markdown, and ranges are replaced with widgets only while the cursor is elsewhere. One surface,
no mode to be in the wrong one of. Off-cursor it renders a checkbox for `- [ ]`, hides syntax
marks, hides `^blockid`, turns `%%carried:N%%` into a ×N badge, and draws `#tags` as pills; put
the cursor on the line and the raw text comes back.

**Three task states, because Ascend has three.** `[ ]` a square, `[x]` filled with the line struck
through, `[>]` a distinct round glyph. Clicking toggles done and not-done only — deferred is
carry-over's decision, never a click's.

**Why the predecessor's checkboxes never respond.** Its decoration is gated on the cursor not
being on the line, and its toggle is a view-level `click` handler matching
`event.target.closest('[data-task]')`. CodeMirror moves the selection on mousedown, the line
becomes on-cursor, the widget is removed from the DOM, and only then does `click` fire against a
detached target. The box vanishes, the cursor lands in raw text, nothing toggles. Here the
handler is bound to the widget's own element on `mousedown`, with `ignoreEvent` keeping
CodeMirror's mouse handling away from it.

**Ticking a box saves immediately.** It is a discrete act, not typing, so it does not wait for
the explicit Save that text editing uses — a checkbox that silently discards its own change is
the predecessor's complaint in a new form. Text editing is unchanged.

**On ADR-0008's two copies.** The editor only ever writes the file it is editing. Propagating a
completion to the other copy of a committed task is the Service's job, since the index knows both
from the shared block id. That keeps the rule intact — nothing in the editor writes a second file
— and the write-back itself is 2.4.

**Two bugs found while verifying, both in the rescan path:**

- `loadWorkspace` always re-picked the first file in the Realm, so the focus rescan threw the user out of whatever note they had open. It keeps the current note when the file still exists.
- The focus handler closed over a stale `selectedPath`, so even after that fix it reloaded with an old path. `selectedPath` is now a dependency of the effect.

**Verified in Chrome with real pointer events**, since a synthetic click would not exercise the
selection-then-click ordering that is the whole bug: clicking an unchecked box writes `- [x]` to
disk and `done` to the index; clicking again writes `- [ ]` and `open`; the block id and carry
count survive both.

**Gap:** `packages/app` has no test harness, so everything app-side is verified by driving the
browser rather than by tests. Worth fixing before the app grows much further.

**2.4 — Tasks completed (Substage 1.4). — done, 22 September 2026**

`tasks.ts` holds the rules completion actually has, which are more than a line edit.

- **Subtasks cascade.** Ticking a parent ticks every child; ticking the last child ticks the parent; un-ticking one child reopens it. Three levels, flattened below that.
- **A parent with unfinished children cannot be committed** to a Daily Note — `/api/daily/commit` refuses with a 409 and says to commit the leaves or finish them.
- **Completion reaches both copies.** ADR-0008 says ticking either copy ticks the other; the twin is found by shared block id through the index. Either both files land or neither does: the first file is restored if the second write fails, because a half-applied completion is the one outcome the vault must never show.
- **Yesterday's Review has its four actions** — done, carry, defer, drop. Carry marks yesterday `- [>]`, copies the line into today's Plan with its carry count raised, and **drops the leading time**, because re-arming it would fire a notification at an hour that already failed once.
- **Repeating work is excluded from the Review.** A `#daily` line is unfinished every morning by design; offering it back as carry-over would bury the real leftovers.

**One thing this exposed:** ticking a checkbox *in the editor* bypassed all of it. The editor
saved raw content while the Pool went through the completion route, so a subtask ticked in the
note cascaded to nothing and never reached the Daily copy. The editor now reports which line it
toggled, and the completion goes through the same route as everything else — one path, not two.

**Verified in Chrome as well as by 25 tests:** carrying a line wrote `- [>]` to yesterday and
`%%carried:3%%` to today with the block id intact and the `09:30` dropped; ticking a parent in the
editor ticked both children on disk; un-ticking one child reopened the parent.

**2.5 — Local git (PRD §5).** Commit on a timer and on quit, pull-rebase before push, halt and
notify on conflict per ADR-0014 — which at v1 can only fire on an external edit, since there is
one machine. Replace the hardcoded `gitState`.

**2.6 — WebSocket protocol (`IMPLEMENTATION.md` §2).** The versioned envelope, named commands,
`hello { since }` replay, and 60-second command deduplication. Stage 1 runs on HTTP alone, so
this comes last — but it is Stage 1 scope and Stage 2 assumes it.

---

## 6. Phase 3 — open items to close

Unresolved recommendations from
[`stage1-review-and-recommendations.md`](./stage1-review-and-recommendations.md) §5 that touch
Stage 1 code: **R-5** (minimal Realm-creation flow, no template picker), **R-6** (Yesterday's
Review excludes `#daily` and `#weekly` lines), **R-7** (filename sanitisation and collision rule
— partly present in `sanitizeName` and `uniquePath`), **R-8** (Daily Note template — implemented,
needs verifying), **R-9** (config-editing UI writes through the same file path as a hand edit).
R-3, R-4, R-11 and R-12 are Stage 2 or later.

Three decisions block work below them. All three are recorded as open in
`session-decisions-and-implementation-brief2.md` §5:

1. **How far interactivity goes into the note.** Recommended: CodeMirror decorations over standard Markdown — clickable checkboxes, rendered tags — with anything that writes a second file living in a widget instead. Blocks 2.3 and 2.4.
2. **The detailed Notes interface** — tab behaviour, accordion behaviour, per-Realm theming. Blocks 2.3.
3. **The Stage 1 acceptance bar** — confirm or amend *"usable as the daily driver for a week without opening `ascend-v3`."*

---

## 7. Phase 4 — verification (Substage 1.7)

`packages/service/tests/` is empty. Minimum before Stage 1 is called done:

- Unit tests for the task-line parser, the frontmatter parser, path resolution and filename collision
- Integration tests for bootstrap, atomic write, index rebuild from disk, and Service restart
- Authorisation tests covering the Phase 1 handshake fix and the `Origin` allowlist
- One end-to-end pass: create Realm → create note → add task → commit to Daily → complete → verify both files
- The PRD §9 acceptance list, run by hand against a real vault

---

## 8. Not in Stage 1

Unchanged from PRD §3 and §5: no Focus, Captures, Steward, plugins, hosted sync or account
system. The extension is Stage 2 — the empty `packages/extension` is a placeholder, not debt.
