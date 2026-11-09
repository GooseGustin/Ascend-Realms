# Ascend Realms: Ordered File Plan, Revision 2

**Date:** 4 November 2026
**Baseline:** commit `d598e5b`, **144 tests pass across 13 files**, typecheck clean (the handoff said 133 and 12; the repo is right).
**Environment:** Windows, Git Bash, Bun 1.3.13, git 2.50.1, DeepSeek-V4.1-Flash (1M context).
**Replaces:** `ascend-build-file-plan.md`.

This revision folds in your answers, the `grep ^export` evidence, and the PRD, review and ADR text. Each task now has a ready-to-paste DeepSeek prompt, a context-pack command, a short "learn" note and a click-path to verify by hand.

---

## Part 1. What changed from the first plan

| Finding | Effect |
|---|---|
| The Task Pool **already has a quick-input** (`PoolHead` takes `value / onChange / onSubmit`; `App.tsx:353 createTask`). `widgets.tsx` has **no Task Widget** and nothing writes under `## Tasks`. | The Task Widget is real missing work (**T5b**). The pool quick-input is the R-13 fallback and stays. |
| Welcome already exists as a seeded note, `Core/Welcome.md`, with a sparkle icon in the explorer. | No `Welcome.tsx`. The note's text gets updated in T13. |
| The root `bunfig.toml` has the DOM preload **commented out**, and the root script is `bun test packages/service && bun run --cwd packages/app test`. | The canonical commands are `bun run test` and `bun run typecheck`, not bare `bun test`. T1 may already be partly done, so it is "verify, then finish". |
| `vault.ts` is full of **single-line giant functions** (for example, all of `bootstrapVault` on one line). | New step **T0.2** runs Prettier once so you can read the code. You can't become intimate with code you can't read. |
| `createDailyNote` defaults to `new Date().toISOString().slice(0,10)`, which is the **UTC** date. You are in Lagos (UTC+1). | Between 00:00 and 01:00 local, "today" is yesterday. IMPLEMENTATION says the boundary is local midnight. New step **T1b**. |
| Your git remote is the **code repo's** GitHub URL, and `dev-vault/` sits inside that repo. | Two hazards for T2: `git rev-parse` inside `dev-vault` reports the *outer* repo, and an auto-push would send your notes to the code repo's GitHub. T2 treats a vault as a repo **only if its own toplevel equals the vault path**. |
| DeepSeek has a 1M context. | Paste whole files and the whole `HANDOFF.md` every time. Stop worrying about chunking, but keep **one task per conversation**. |
| Rename must rewrite `[[links]]`. Delete goes to a trash, then the OS trash after 15 days. Triage "Keep" expires after 24 hours. Weekly tasks need weekday selection. Git needs explicit consent. | These amend frozen conventions (task grammar, vault layout), so **T0.4 writes four ADRs first**. |
| You chose to include the WebSocket (T9) in Stage 1. | T9 stays. |

---

## Part 2. Decisions

### Settled by you

| Topic | Decision |
|---|---|
| Rename and `[[links]]` | Inbound wiki links are rewritten. |
| Delete | Moves to the cache directory's `trash/`; sent to the OS trash after 15 days. |
| Triage "Keep" | Marks the item reviewed; it drops out of the inbox after 24 hours. |
| Weekly repeating tasks | The user picks the weekdays, through a floating selector that appears on hover. |
| `git init` | Only with explicit user permission. |
| WebSocket | In Stage 1. |
| Realm colour | The modal sets the accent **and** the background wash. |
| Dev entry point | `bun run dev`, then `http://127.0.0.1:5173`. |

### Assumed by me (you left these blank; change any you disagree with)

| Topic | Assumed default | Why |
|---|---|---|
| Acceptance bar | Unchanged: usable as your daily driver for a week without opening `ascend-v3`. | Nothing contradicts it. T12 asks you to confirm. |
| Settings gear | Opens a **read-only Settings panel with maintenance actions** (status, logs, rescan, reset cache, trash with Restore). No config editing. | It uses the four client methods nothing calls yet (`logs`, `resetCache`, `reindex`, `deleteNote`). No editing means R-9 can't be violated. |
| Realm shortcut | `Alt+1..9`, not `Ctrl+1..9`. | Ctrl+digit is the browser's tab switching, and Ascend lives in a pinned tab. It also matches the numbers on the Realm tabs. |
| Search and capture | `Ctrl/Cmd+K` is search. `Alt+T` opens the task-capture overlay. | Resolves the earlier collision. The table is one module, so changing a key is one line. T7 has you test each combo in Chrome and Edge. |
| Git consent | One consent covers both `git init` and auto-commit. An existing repo also needs "Enable". | You asked for explicit permission. This is the stricter reading. |
| Commit messages | `ascend: save 2026-11-04 10:15 (3 files)`; on quit `ascend: save on quit ...`; first snapshot `ascend: initial vault snapshot`. | You gave no format. |
| Triage item | A **blank-line-separated block**, identified by content hash (not line number). | Stage 3 captures are multi-line blockquotes (DESIGN §9). |
| Reviewed marker | `%%reviewed:2026-11-04T10:15%%` appended to the block's last line, local time. Expired items go to the trash, not oblivion. | Same `%%...%%` comment convention as `%%carried:N%%`. |
| Weekday marker | `%%days:mon,wed%%` next to `#weekly`. No marker means every day. `#daily` is always every day. | Plain Markdown, Obsidian-legible, same family as `%%carried%%`. |
| Repeating reset | "Committed today" is *derived* (is there a copy with this id in today's local Daily Note?), so it resets at local midnight by itself. Nothing is stored. | No state to go stale. |
| Link rewrite scope | `[[wiki links]]` only; Markdown `[text](path.md)` links are a recorded limitation. | The backlink index only understands wiki links today. |

---

## Part 3. The working loop

1. **Verify** (Part 5) before the first task.
2. **Per task:** build the context pack with `scripts/pack.sh` → open a fresh DeepSeek chat → paste the **Base Pack** (preamble + `HANDOFF.md` + `CONTEXT.md`) → paste the task's **context pack** → paste the task's **prompt**.
3. **Generate file by file.** Read the explanation DeepSeek gives *before* saving the file.
4. **Run** `bun run test` and `bun run typecheck`. Paste exact errors back until green.
5. **Verify by hand** with the task's click-path. A green test suite doesn't prove a button works.
6. **Commit.** Message suggestions are given per task.

Never ask DeepSeek to modify a file you didn't paste in full.

### `scripts/pack.sh` (create by hand; ten lines)

```bash
#!/usr/bin/env bash
# usage: scripts/pack.sh T3 path1 path2 ...
# Concatenates files into .pack/<name>.txt with headers, for pasting into a chat.
# Written to a file, not the clipboard: clip.exe can mangle characters like — and ×.
set -euo pipefail
name="$1"; shift
mkdir -p .pack
out=".pack/$name.txt"; : > "$out"
for f in "$@"; do
  printf '\n===== %s =====\n' "$f" >> "$out"
  cat "$f" >> "$out"
done
echo "wrote $out ($(wc -c < "$out") bytes)"
```

Then `chmod +x scripts/pack.sh` and add `.pack/` to `.gitignore`.

---

## Part 4. The Base Pack (paste at the start of every session)

Run once: `scripts/pack.sh base HANDOFF.md CONTEXT.md IMPLEMENTATION.md`, then paste `.pack/base.txt` **after** the preamble below.

~~~text
You are helping me build "Ascend Realms": a local-first workspace app (Markdown vault + background
Bun Service + React app in a browser tab). I paste your output into my repo and run
`bun run test` and `bun run typecheck`. Be exact; I cannot ask you to guess at errors.

OUTPUT RULES
- Emit COMPLETE files, never diffs. First line of each file block: the exact repo path.
- A file marked MOD has been pasted to you in full. Change only what the task needs and keep
  everything else as it is.
- Every task ships with tests (bun:test). Service tests: packages/service/tests/<topic>.test.ts.
  App tests: packages/app/tests/. Shared helpers are tested from packages/service/tests.
- After each file, explain in 4-6 sentences what it does and why it is shaped that way.
  I am learning this codebase, not just collecting files.
- If my request conflicts with pasted code or these rules, say so BEFORE writing code.

ENVIRONMENT
Windows + Git Bash, Bun 1.3.13, git 2.50 (Windows). Vault/index paths are vault-relative POSIX
("Coding/Tasks.md"); use node:path for disk paths. Never assume LF: detect each file's line
ending (\r\n or \n) and rewrite with the same one. Tests use temp dirs under os.tmpdir(), never
the real repo or vault. Dates: use localDateString() from @ascend/shared (local time), never
new Date().toISOString().slice(0, 10).

TYPESCRIPT: strict + exactOptionalPropertyTypes + noUncheckedIndexedAccess + noImplicitOverride.
Optional props are typed `foo: T | undefined` and conditionally spread when constructing
(...(x ? { x } : {})). No `any`; use `unknown` and narrow.

VOCABULARY (binding): Realm (never "domain"), Steward, Task (an unchecked checklist line; no task
table), Dungeon, Session, Preset (user-level, Core/Presets.md), Project (a folder with index.md),
Vault.

RULES
- The note is truth; the indexer fills a SQLite cache; the UI reads the index. Nothing parses
  Markdown on render. No app state in localStorage/IndexedDB.
- Routes stay thin: parse, call a module function, send JSON. One implementation per action;
  delete a second code path rather than add a flag.
- Writes: temp file in the same directory, then rename. Subprocesses: Bun.spawn with an ARGUMENT
  ARRAY, never an interpolated string.
- Never use window.alert / confirm / prompt. Comments explain WHY, in full sentences.
- Do not build anything from Stage 2 or later.

TRAPS (do not reintroduce): writeIfMissing opens with flag "wx"; saveNote writes the incoming
content; indent is a number (use " ".repeat(n)); a task at column 0 has indent "" which is falsy
(never guard with !match[1]); CodeMirror widget clicks bind to the widget element on mousedown;
there is ONE task-completion path; a rescan must not move the user off their open note;
uniquePath must not readdir a file path.
~~~

---

## Part 5. Verify before starting (answers change what you ask)

Run in Git Bash from the repo root and keep the output.

```bash
ls packages/app/tests packages/service/tests 2>&1
cat packages/app/package.json
cat .gitignore; ls .prettierrc* prettier.config.* 2>/dev/null
git -C dev-vault rev-parse --show-toplevel 2>&1       # expect the CODE repo path: confirms the nesting hazard
git check-ignore -v dev-vault 2>&1                     # is the vault ignored by the code repo?
git remote -v
grep -rn "toISOString().slice(0, \?10)" packages --include=*.ts --include=*.tsx
grep -rn "deriveDarkHue\|paletteFor\|PALETTE" packages --include=*.ts --include=*.tsx -l
grep -rn "handshake" packages --include=*.ts --include=*.tsx
grep -n "daily/commit\|commitTask\|carryTask" packages/service/src/api.ts
```

| If you see | Do |
|---|---|
| `packages/app/tests/` has `setup.ts` and `layout.test.ts` and `bun run test` runs both suites | T1 is done; tick it. |
| `dev-vault` is not ignored by the code repo | Add `dev-vault/` to the code repo's `.gitignore` **before T2**. |
| The remote shown is `GooseGustin/Ascend-Realms` | Never configure the *vault* with it. The vault needs its own private remote, or none. |
| Any `toISOString().slice(0, 10)` hits | Each one is a T1b edit; paste them. |

---

## Part 6. Execution order

| # | Task | New or changed vs the handoff |
|---|---|---|
| 1 | **T0** Housekeeping: format, pack script, four ADRs | new |
| 2 | **T1** App test harness | verify and finish |
| 3 | **T1b** Local-date helpers | new |
| 4 | **T11** `scripts/dev.ts` | Windows process-tree kill |
| 5 | **T2** Local git with consent | consent, nesting guard |
| 6 | **T3** Trash and delete | new scope |
| 7 | **T3b** Rename, move, wiki-link rewriting | new scope |
| 8 | **T5b** Task Widget and capture overlay | was missing from the handoff |
| 9 | **T4** Triage | reviewed/expiry semantics |
| 10 | **T5** New Realm modal | background wash, shared palettes |
| 11 | **T6** Repeating tasks with weekday picker | grammar amendment |
| 12 | **T7** Keyboard, accessibility, states (a to d) | `Alt+digit` |
| 13 | **T8** Frontmatter in the editor | |
| 14 | **T9** WebSocket protocol (a to c) | |
| 15 | **T10** One-time handshake token | |
| 16 | **T13** Settings panel and Welcome text | new |
| 17 | **T12** End-to-end test, dogfood checklist, limitations | |

---

## T0. Housekeeping

### T0.1 Baseline
Run Part 5, then `bun run test`, `bun run typecheck`, `bun run build`. Write down the test count (144).

### T0.2 Format once (no DeepSeek needed)
Create `.prettierrc.json` and `.prettierignore`:

```json
{ "printWidth": 100, "semi": true, "singleQuote": false, "trailingComma": "all" }
```

```text
ported/
dev-vault/
dist/
node_modules/
.pack/
```

```bash
bunx prettier --write "packages/*/src/**/*.{ts,tsx}" "packages/*/tests/**/*.ts" "scripts/**/*.ts"
bun run test && bun run typecheck
git add -A && git commit -m "style: prettier, so the code can be read"
```
Do this *before* any task so later diffs are small. **Learn:** formatting changes nothing about behaviour, but it turns `vault.ts`'s 2,000-character lines into functions you can read top to bottom. Prettier is an opinionated, deterministic formatter: the same input always yields the same layout.

### T0.3 `scripts/pack.sh`
Create it from Part 3 and add `.pack/` to `.gitignore`.

### T0.4 Four ADRs and the amendments (freeze before code)
Task grammar and vault layout are frozen contracts (D-24), so changing them is a recorded decision.

- `docs/adr/0028-repeating-tasks-carry-their-weekdays-inline.md` (NEW)
- `docs/adr/0029-deleted-notes-go-to-a-trash-in-the-cache-directory.md` (NEW)
- `docs/adr/0030-renaming-or-moving-a-note-rewrites-inbound-wiki-links.md` (NEW)
- `docs/adr/0031-inbox-triage-marks-items-reviewed-then-expires-them.md` (NEW)
- `docs/adr/0014-...` (MOD, append a "Consent" section), `IMPLEMENTATION.md` (MOD §4, §5), `CONTEXT.md` (MOD)

Context pack: `scripts/pack.sh t0 docs/adr/0008-*.md docs/adr/0014-*.md IMPLEMENTATION.md CONTEXT.md DESIGN.md`

~~~text
Write four ADRs in the exact style of the pasted ADR-0008 (H1 stating the decision, short "Why",
"Considered Options", "Consequences"; honest about costs). Then give me full replacement text for
the ADR-0014 addendum, IMPLEMENTATION.md sections 4 and 5, and the CONTEXT.md entries listed
below. Content:

ADR-0028 Repeating tasks carry their weekdays inline.
- Grammar: `- [ ] 09:30 Stand-up #weekly %%days:mon,wed%% %%carried:2%% ^t7f3a2`. Tail tokens
  (%%days%%, %%carried%%, ^id) may appear in any order when READ; RENDER emits days, carried, id.
- Day tokens: mon tue wed thu fri sat sun, lowercase, comma-separated. No marker = every day.
  #daily has no marker (always every day). The days marker is meaningful only with #weekly.
- Rejected: note frontmatter (a rule belongs to the task, not the note), nested tags
  (#weekly/mon: verbose, tag pills), a SQLite table (invisible to Obsidian, lost on rebuild).
- Reset rule: "committed today" is DERIVED: a copy with this block id exists in today's local Daily
  Note. It resets at local midnight with no stored state. "Due today" = today's weekday is in the
  list, or the list is empty. The pool never hides a repeating task: non-due ones are dimmed with
  "next: Wed". Daily copies are copied verbatim, so they keep #weekly and stay out of Yesterday's
  Review.
- UI: a weekday picker appears on hover AND keyboard focus of a repeating row (hover-only fails
  keyboard and touch), writing through one service route.

ADR-0029 Deleted notes go to a trash in the cache directory.
- Location: <cache dir>/trash/<yyyymmddThhmmss>-<slug>/ with manifest.json {originalPath,
  deletedAt, kind: note|folder|inbox-block, noteId?} and the content beside it. The cache dir is
  gitignored, so the trash is machine-local; that is accepted, because an uncommitted deleted note
  is otherwise unrecoverable.
- After 15 days (config key trashRetentionDays, default 15) the entry is sent to the OS trash
  (Windows Recycle Bin via PowerShell with the path in an environment variable, never interpolated;
  macOS osascript; Linux gio trash). If the OS trash fails the entry stays and is retried; the
  Service never silently hard-deletes.
- Purge runs at startup and every 6 hours. Restore is a service function and a Settings action.
- Inbound links to a deleted note are left broken (the backlink index already keeps a null target).
- Triage Drop and expired reviewed inbox blocks use the same trash with kind inbox-block.

ADR-0030 Renaming or moving a note rewrites inbound wiki links.
- Applies to rename and move, and to folders (every note beneath).
- Rewrites only [[links]] that resolved to the moved note, using the SAME resolution function the
  indexer uses. Preserves #heading, #^block and |alias suffixes. A basename link stays a basename
  link while still unambiguous, otherwise becomes path-qualified. Links inside code fences and
  inline code are untouched. Line endings preserved.
- All-or-nothing: compute rewrites in memory, move the entry, write the rewrites; if any write
  fails, revert the writes and move the entry back.
- The app flushes dirty drafts BEFORE the rename and reloads rewritten notes after, so an
  autosave cannot overwrite a rewrite.
- Not covered (recorded limitation): Markdown links [text](path.md). Structural files are not
  renameable: Realm folders, Core, Core/Daily, Core/Sessions, Projects folders, Tasks.md,
  Inbox.md, .realm.md, Presets/Profile/Schedule/Goals. A Project folder IS renameable.

ADR-0031 Inbox triage.
- An inbox item is a blank-line-separated block of Core/Inbox.md. Headings and the seed sentence
  are not items. Identified by content hash, not line number.
- File: write the destination first, then remove the block. Keep: append %%reviewed:YYYY-MM-DDTHH:mm%%
  (local time); reviewed blocks leave the inbox 24 hours later (to the trash, kind inbox-block) and
  are not counted in the explorer badge. Drop: immediate, to the trash.
- The Service rewrites a user-authored file unattended on the expiry sweep. Accepted because the
  user set the policy and it is recoverable for 15 days. Sweep runs on startup, on the 30 s poll,
  and on GET /api/inbox.

ADR-0014 addendum, "Consent": the Service never runs `git init` and never auto-commits without an
explicit user action. A vault counts as a repository only if `git rev-parse --show-toplevel`
equals the vault path; a vault nested in another repository is reported as nested and the parent
is never touched. Commit messages: as listed. The Service pushes only when the vault's OWN repo
has a remote.

CONTEXT.md: amend Repeating Task (days marker), add Trash, Reviewed (Inbox), Nested vault.
~~~

**Learn:** an ADR records *why* so you don't re-argue it in three weeks. Writing these before the code means DeepSeek builds from your decisions, not its own guesses.
**Verify by hand:** read each ADR once. If any sentence says something you didn't decide, fix it now.
**Commit:** `docs: ADR-0028 to 0031 and grammar amendments`

---

## T1. App test harness (verify, then finish)

**Why:** every later task touches `packages/app`, and nothing there is machine-checkable yet.
**Check first:** if `packages/app/tests/setup.ts` and `layout.test.ts` already exist and `bun run test` runs both suites, skip this.

- `packages/app/package.json` MOD: devDeps `happy-dom`, `@happy-dom/global-registrator`, `@testing-library/react`, `@testing-library/dom`; script `"test": "bun test"`.
- `packages/app/bunfig.toml` NEW: `[test] preload = ["./tests/setup.ts"]`.
- `packages/app/tests/setup.ts` NEW: registers happy-dom globals.
- `packages/app/tests/layout.test.ts` NEW: `widgetsFor()` and `isDotfileNote`.
- Root `bunfig.toml`: **leave the preload commented out.** The root `test` script already runs the suites as separate processes, which is the safe design its own comment recommends.

Context pack: `scripts/pack.sh t1 package.json bunfig.toml packages/app/package.json packages/app/src/layout.tsx packages/shared/src/index.ts`

~~~text
Task T1: finish the app test harness. Constraints: root `bun run test` is
`bun test packages/service && bun run --cwd packages/app test`; DO NOT enable a root preload.
Produce: packages/app/package.json (add devDependencies + "test" script), packages/app/bunfig.toml
(preload ./tests/setup.ts), packages/app/tests/setup.ts (GlobalRegistrator from happy-dom),
packages/app/tests/layout.test.ts covering widgetsFor(): default pair when .realm.md declares no
widgets; declared list respected in order; bad entries skipped; span clamped to full|half|third;
`open` defaults; and isDotfileNote(".realm.md") true, ("Core/Notes.md") false, nested dotfile true.
Build Realm fixtures typed as the shared `Realm`. Tell me the exact `bun install` command.
~~~

**Learn:** a test environment needs a fake browser because tests run in Bun, not Chrome. happy-dom provides `window`/`document`; the preload file runs before every test file so they exist.
**Verify by hand:** `bun run test` shows both suites; break `widgetsFor` on purpose, watch a red test, then revert.
**Commit:** `test: app test harness`

---

## T1b. Local-date helpers

**Why:** UTC vs local date bug (Part 1). Also provides weekday math for T6.

- `packages/shared/src/dates.ts` NEW: `WEEKDAYS` (`mon..sun`), `type Weekday`, `localDateString(now = new Date())`, `parseLocalDate(s)`, `shiftDate(s, days)`, `weekdayOf(s | Date)`, `nextDue(days: Weekday[], fromDate)`.
- `packages/shared/src/index.ts` MOD: `export * from "./dates.js"` (match the file's existing export style).
- `packages/service/tests/dates.test.ts` NEW.
- MOD, every hit from your `grep toISOString` (probably `vault.ts` `createDailyNote`/`commitTask`, `api.ts` yesterday logic, the app's daily loader).

Context pack: `scripts/pack.sh t1b packages/shared/src/index.ts packages/shared/package.json packages/shared/tsconfig.json packages/service/src/vault.ts packages/service/src/tasks.ts packages/service/src/api.ts` (add any app file the grep named)

~~~text
Task T1b: replace UTC dates with LOCAL dates everywhere. Create packages/shared/src/dates.ts with
pure functions taking an injectable `now: Date` and using LOCAL getters (getFullYear, getMonth,
getDate, getDay), never toISOString: localDateString, parseLocalDate (validates YYYY-MM-DD),
shiftDate (handles month/year/DST edges by constructing local Date(y, m, d + n)), weekdayOf
(returns "mon".."sun"), nextDue(days, from) returning the next date whose weekday is in `days`
(empty list = every day, so from itself). Export from shared index. Tests in
packages/service/tests/dates.test.ts MUST pin the bug: new Date(2026, 10, 4, 0, 30) (00:30 local)
yields "2026-11-04"; test month/year rollover and shiftDate across 2026-12-31. Then edit each
pasted file that uses `new Date().toISOString().slice(0, 10)` to use localDateString(). Tell me
whether @ascend/shared resolves to src or a built dist for the service and app, and what to run
after editing shared.
~~~

**Learn:** `toISOString()` always converts to UTC. For someone one hour ahead of UTC, 00:30 local is 23:30 UTC the previous day, so the code asks for the wrong day's note. Local getters read the clock the user actually lives by.
**Verify by hand:** `bun run test`; open Core, confirm today's Daily Note filename matches your local date. (The 00:00 to 01:00 window is pinned by the unit test, so you needn't wait for midnight.)
**Commit:** `fix: local dates instead of UTC for daily notes`

---

## T11. `scripts/dev.ts` leaves Vite running

- `scripts/dev.ts` MOD. Context: `scripts/pack.sh t11 scripts/dev.ts package.json packages/app/vite.config.ts`

~~~text
Task T11. When the Service child exits, or the script receives SIGINT/SIGTERM, kill the Vite
child's WHOLE PROCESS TREE and wait for it, then exit. This is Windows: child.kill() does not
kill grandchildren (bun -> node -> vite). On win32 run
Bun.spawn(["taskkill", "/PID", String(pid), "/T", "/F"]); elsewhere kill the process group.
Print both URLs on start (Service port and http://127.0.0.1:5173). Guard against double shutdown.
Keep it under ~80 lines, comment WHY the tree kill is needed.
~~~

**Learn:** a process you start owns children you didn't start. Without tree-kill, Windows leaves the grandchild alive and holding port 5173.
**Verify by hand:** `bun run dev`, Ctrl+C; then `netstat -ano | findstr :5173` returns nothing. Repeat `bun run dev` successfully.
**Commit:** `fix: dev script kills the Vite process tree`

---

## T2. Local git, with consent

**Why:** `/api/status` hardcodes `gitState: "unavailable"`. This is the last piece of "the vault is safe".

- `packages/shared/src/index.ts` MOD: `GitStatus` (contract below).
- `packages/service/src/git.ts` NEW.
- `packages/service/tests/git.test.ts` NEW.
- `packages/service/src/api.ts` MOD: real `gitState` in `/api/status`; `GET /api/git`, `POST /api/git/init`, `POST /api/git/enable`, `POST /api/git/decline`, `POST /api/git/commit`, `POST /api/git/sync`, `POST /api/git/resume`.
- `packages/service/src/server.ts` MOD: commit timer, commit on quit.
- `packages/app/src/api.ts` MOD, `packages/app/src/GitConsent.tsx` NEW, `packages/app/src/layout.tsx` MOD (indicator opens it), `packages/app/src/App.tsx` MOD.

Context pack: `scripts/pack.sh t2 packages/shared/src/index.ts packages/service/src/api.ts packages/service/src/server.ts packages/service/src/config.ts packages/service/src/database.ts packages/service/src/vault.ts packages/app/src/api.ts packages/app/src/layout.tsx packages/app/src/App.tsx docs/adr/0014-*.md`

~~~text
Task T2: local git, consent-gated. Contract:

export interface GitStatus {
  repo: boolean;                 // true ONLY if `git rev-parse --show-toplevel` equals the vault path
  nestedIn: string | undefined;  // toplevel of a PARENT repo if the vault sits inside one
  dirty: number; ahead: number; behind: number;
  conflicted: string[]; remote: string | undefined;
  halted: boolean;               // auto-commit halted by a conflict or failed push
  lastCommitAt: string | undefined;
  consent: "unasked" | "granted" | "declined";   // stored in the SQLite `meta` table
}

HARD RULES
1. NEVER run git init or commit unless consent === "granted". Consent is given by
   POST /api/git/init (init + gitignore + first snapshot, only if no repo) or POST /api/git/enable
   (existing repo). POST /api/git/decline records "declined" and stops asking.
2. Compare toplevel to the realpath'd vault path. git prints forward slashes on Windows
   ("C:/Users/..."); normalise and compare case-insensitively on win32. If the vault is nested in a
   parent repo, report repo:false + nestedIn and never touch the parent.
3. Every git call: Bun.spawn(["git", "-c", "core.autocrlf=false", ...args], { cwd: vault }), so
   line endings are preserved. If user.name/user.email are unset, pass
   `-c user.name=Ascend -c user.email=ascend@localhost` for Ascend's own commits only.
4. One git operation at a time (a mutex): the timer and shutdown must not overlap.
5. status(): parse `git status --porcelain=v2 --branch`; `u ` entries are conflicted.
6. commitAll(vault, message): stage + commit, a no-op when clean. Messages:
   `ascend: save YYYY-MM-DD HH:mm (N files)`, `ascend: save on quit ...`,
   `ascend: initial vault snapshot`. Use localDateString/local time.
7. sync(): if the vault's own repo has NO remote, return immediately (pull-rebase is a no-op, push
   skipped). Otherwise `pull --rebase` then `push`. On conflict: record the conflicted paths,
   `git rebase --abort` so both versions survive, set halted=true, never resolve. Push failure
   retries at 30 s, 2 min, 10 min, then shows as failed. POST /api/git/resume clears `halted`.
8. Startup pull only if a remote exists and the last fetch is >5 minutes ago.
9. .gitignore on init contains `.ascend/` and `.ascend-dev/`.
10. /api/status gitState: "clean" | "<N>" (dirty count as a string) | "conflict" | "unavailable".
11. Timer: AUTO_COMMIT_INTERVAL_MS (15 min) exported and overridable through startService options
    so tests can use a tiny interval. Commit once on graceful shutdown. Timer does nothing when
    consent !== "granted" or halted.
12. Tests (git.test.ts) use temp dirs: non-repo; init + commit => clean; untracked file counts dirty;
    NESTED vault inside a parent repo reports repo:false and leaves the parent untouched; no
    remote => sync no-op; conflict via two clones of a local bare repo halts and keeps both
    versions; consent "unasked" => commit refused.

App: GitConsent.tsx is a small in-app panel (not window.confirm) opened by clicking the git
indicator. It explains in two sentences what will happen, warns when nestedIn is set, offers
Enable/Initialize and "Not now", plus a "Save snapshot now" button (POST /api/git/commit) and a
Resume button when halted. Emit complete files for git.ts, git.test.ts, then the MOD files.
~~~

**Learn:** git is a command-line tool, so the Service drives it as a child process. The two ideas to hold are that a *repo boundary* is a property of the folder, not of "somewhere above it", and that unattended writes need *consent plus a halt switch*.
**Verify by hand:** `bun run dev` → the top-bar git dot shows unavailable → click it → read the warning (dev-vault is nested in the code repo) → Initialize → dot turns clean → edit a note → "Save snapshot now" → in Git Bash: `git -C dev-vault log --oneline` shows `ascend: save ...`. Confirm `git status` in the *code repo* did not change (apart from your own edits).
**Commit:** `feat: local git with consent, nesting guard, halt on conflict`

---

## T3. Trash and delete

**Why:** delete today is `rm -f` with nothing to restore.

- `packages/service/src/trash.ts` NEW.
- `packages/service/tests/trash.test.ts` NEW.
- `packages/service/src/vault.ts` MOD: `deleteNote` routes through the trash.
- `packages/service/src/api.ts` MOD: `DELETE /api/entries`, `GET /api/trash`, `POST /api/trash/restore`.
- `packages/service/src/server.ts` MOD: purge at startup and every 6 hours.
- `packages/app/src/api.ts` MOD, `packages/app/src/explorer/FileExplorer.tsx` MOD (Delete… in the ⋯ menu with in-app confirmation), `packages/app/src/App.tsx` MOD (close tabs for deleted paths).

Context pack: `scripts/pack.sh t3 packages/service/src/vault.ts packages/service/src/api.ts packages/service/src/server.ts packages/service/src/config.ts packages/service/src/relocate.ts packages/service/src/indexer.ts packages/app/src/api.ts packages/app/src/explorer/FileExplorer.tsx packages/app/src/App.tsx docs/adr/0029-*.md`

~~~text
Task T3, implementing ADR-0029 (pasted). trash.ts API (plain functions over an explicit context
{ vault, cacheDirectory }):
- moveToTrash(ctx, relPath, kind, now = new Date()) -> TrashEntry. fs.rename the file/folder into
  <cache>/trash/<yyyymmddThhmmss>-<slug>/content, write manifest.json. The cache dir is inside the
  vault, same volume, so rename works.
- listTrash(ctx), restoreFromTrash(ctx, id): restore to originalPath; if that path now exists,
  restore to a unique name via the existing uniquePath; never overwrite.
- purgeExpired(ctx, { now, retentionDays = 15, sendToOsTrash }): for entries older than
  retentionDays call the injected sendToOsTrash(absPath); only on success remove the entry; on
  failure keep it and log (retry next time).
- sendToOsTrash(absPath) default impl: win32 = Bun.spawn(["powershell", "-NoProfile",
  "-NonInteractive", "-Command", script], { env: {...process.env, ASCEND_TRASH_PATH: absPath} })
  where the script reads $env:ASCEND_TRASH_PATH and uses
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile / DeleteDirectory with
  UIOption OnlyErrorDialogs and RecycleOption SendToRecycleBin. The path is NEVER interpolated
  into the script. darwin = osascript with the path as an argument; linux = ["gio","trash",path].
Routes: DELETE /api/entries { path } -> trashes a note or folder, scans the vault afterwards,
returns { ok, kind, noteCount } (noteCount for folders so the UI can say what goes with it).
Refuse structural targets (Realm folders, Core, Core/Daily, Core/Sessions, seeded files) with 400.
GET /api/trash, POST /api/trash/restore { id }. Server: purge on startup + every 6 h.
Replace vault.deleteNote's body so no code path hard-deletes a note.
Tests with a fake sendToOsTrash and injected time: move+manifest, restore, restore-with-collision,
purge keeps young entries, purge removes old ones only after the fake succeeds, failing fake keeps
the entry, structural path refused.
App: Delete… in the explorer ⋯ menu opens an in-app confirmation that names the file, or for a
folder says "N notes will go to the trash". After success close open tabs for any deleted path.
~~~

**Learn:** a trash is just a move plus a manifest recording where it came from. Keeping the retention check injectable (fake clock, fake OS trash) is what makes a 15-day behaviour testable in milliseconds.
**Verify by hand:** delete a note in the explorer → it vanishes from the tree, its tab closes → `ls dev-vault/.ascend-dev/trash/` shows the entry → edit that entry's `manifest.json` `deletedAt` to 20 days ago → restart the Service → the item appears in the **Windows Recycle Bin** and the entry is gone.
**Commit:** `feat: trash instead of hard delete, OS trash after 15 days`

---

## T3b. Rename, move, and wiki-link rewriting

**Why:** you chose to rewrite inbound `[[links]]`. This is the riskiest write path in the app, so it is all-or-nothing.

- `packages/service/src/links.ts` NEW: pure rewrite helpers.
- `packages/service/src/indexer.ts` MOD: extract the existing link-resolution logic into an exported `resolveWikiTarget(raw, notePaths)`; the indexer and the rewriter must share it.
- `packages/service/src/relocate.ts` MOD: `renameEntry`, and move/rename share one internal path that applies rewrites.
- `packages/service/tests/links.test.ts` NEW, `packages/service/tests/relocate.test.ts` MOD.
- `packages/service/src/api.ts` MOD: `POST /api/rename { source, newName }`; `/api/move` returns `rewritten`.
- `packages/app/src/explorer/InlineNameInput.tsx` NEW (reused in T7a), `FileExplorer.tsx` MOD, `App.tsx` MOD, `api.ts` MOD.

Context pack: `scripts/pack.sh t3b packages/service/src/relocate.ts packages/service/src/indexer.ts packages/service/src/vault.ts packages/service/src/api.ts packages/service/tests/relocate.test.ts packages/app/src/explorer/FileExplorer.tsx packages/app/src/explorer/DestinationPicker.tsx packages/app/src/App.tsx packages/app/src/api.ts docs/adr/0030-*.md`

~~~text
Task T3b, implementing ADR-0030 (pasted).
1. In indexer.ts extract resolveWikiTarget(raw, notePaths): returns the resolved note path or
   undefined, with EXACTLY today's behaviour (path or basename match). Existing indexer tests must
   still pass unchanged.
2. links.ts (pure, no fs): parseWikiLinks(content) yields {start,end,target,fragment,alias} for
   [[target#frag|alias]], skipping fenced code blocks and inline code.
   rewriteLinks(content, { from, to, notePaths }) rewrites links whose target resolves to `from`:
   keep #heading, #^block and |alias; keep basename form if the new basename is unique among
   notePaths, else use the path form without .md. Preserve the file's line endings.
   Tests: basename, path-qualified, alias, heading, block suffix, code fence untouched, inline code
   untouched, CRLF file, link to a different note untouched, ambiguous basenames.
3. relocate.ts: add renameEntry(vault, source, newName). Rename = a move within the same folder
   and MUST call the same internal function as moveEntry (one code path). newName is run through
   sanitizeName; keep the .md extension for notes. A COLLISION IS AN ERROR (409), not an
   auto-suffix: the user typed that name. Refuse structural targets with 400 (Realm folders, Core,
   Core/Daily, Core/Sessions, Projects folders, Tasks.md, Inbox.md, .realm.md, Presets/Profile/
   Schedule/Goals). A project folder under <Realm>/Projects/ IS renameable.
   Flow for rename/move (note or folder): (a) find inbound links from the index
   (queryBacklinkDetail for each affected note; for a folder, every note beneath it);
   (b) compute rewritten contents in memory; (c) move the entry; (d) write each rewritten file via
   temp+rename; (e) if any write fails, restore the already-written files from the saved originals
   and move the entry back, then rethrow; (f) scanVault. Make the writer injectable so a test can
   force a failure. Return { from, to, rewritten: [{ path, count }] }. The note's frontmatter id
   and ^block ids must survive (assert in tests).
4. App: InlineNameInput is an inline editable row (Enter commits, Escape cancels, validates
   non-empty) used for rename now and new-note/new-folder later. Rename… in the ⋯ menu. BEFORE
   calling the API, App must flush every dirty draft (await the pending saves); AFTER, reload any
   open note whose path is in `rewritten`, and retarget the tab of the renamed note. Add a test for
   the pure helper that computes new tab paths after a rename/move.
~~~

**Learn:** rewriting links is a *transaction* across many files. The pattern (compute everything in memory, apply, revert on failure) is the same as task completion's two-file write, just wider. The editor flush matters because an autosave of stale text would silently undo your rewrite.
**Verify by hand:** create `A.md`, and `B.md` containing `[[A]]`, `[[A|alias]]`, `[[A#^abc123]]`, plus the same links inside a code fence. Rename A → C. Open B in Raw view: the three links now say C, the one in the code fence is unchanged. The Backlinks widget on C lists B. If the vault is a repo, `git diff` shows only the link lines changed.
**Commit:** `feat: rename and move rewrite inbound wiki links, all or nothing`

---

## T5b. Task Widget and capture overlay

**Why:** a capture surface with a destination picker is a Stage 1 requirement (PRD §6.4) the handoff list forgot. The Pool's quick-input stays.

- `packages/service/src/vault.ts` MOD: `createTask` gains `{ heading?, isTaken? }`.
- `packages/service/src/api.ts` MOD: `POST /api/tasks` accepts only legal targets.
- `packages/service/tests/vault.test.ts` MOD (or `task-capture.test.ts` NEW).
- `packages/app/src/tasks/TaskWidget.tsx` NEW, `packages/app/src/tasks/CaptureOverlay.tsx` NEW, `packages/app/src/App.tsx` MOD, `packages/app/src/api.ts` MOD.

Context pack: `scripts/pack.sh t5b packages/service/src/vault.ts packages/service/src/api.ts packages/service/src/indexer.ts packages/service/tests/vault.test.ts packages/app/src/App.tsx packages/app/src/api.ts packages/app/src/widgets.tsx packages/app/src/tasks/TaskPool.tsx packages/app/src/explorer/DestinationPicker.tsx packages/app/src/layout.tsx`

~~~text
Task T5b: the Task Widget (capture only) and a global capture overlay. ONE destination per
submission, never a mirror (HANDOFF section 6.3).
Service:
- createTask(vault, path, text, options?: { heading?: string; isTaken?: (id: string) => boolean }).
  With a heading (e.g. "Tasks"): insert the new `- [ ] text ^id` at the END OF THAT SECTION (before
  the next heading of the same or higher level, after the last non-blank line of the section); if
  the heading is missing, append "\n## Tasks\n" then the task at end of file. Preserve line endings.
  Generate the block id in ONE helper (^ + 6 base-36 chars), regenerate while isTaken(id) or the id
  already occurs in the target file. If block-id generation is duplicated elsewhere in the codebase,
  consolidate it and tell me.
- POST /api/tasks must accept only these targets, else 400: "<Realm|Core>/Tasks.md", or
  "<Realm>/Projects/<Name>/index.md" (a DIRECT child project; send heading "Tasks"). The current
  route appends to any path; close that hole. Existing callers (Pool quick-input,
  `${realm}/Tasks.md`) must keep working. isTaken comes from the indexer's block lookup.
- Tests: Realm Tasks.md; another Realm's Tasks.md; project index with heading present; heading
  present but followed by "## Notes" (task lands before Notes); heading missing; CRLF file; nested
  folder index.md rejected; arbitrary path rejected.
App:
- TaskWidget.tsx: name input, destination control listing Realms (current first, default
  <current>/Tasks.md) then the projects of the chosen Realm, submit. Capture only: no tick, no
  remove. The last destination is remembered for the session in App state (not localStorage).
  Register id "task-widget" in App's widget renderer.
- CaptureOverlay.tsx: small modal containing the same form, focus trap, Escape closes, focus
  returns to the opener. It is opened by an `onOpenCapture` prop; do not bind keys here (T7 does).
- App test: submitting calls api.createTask with the chosen path and heading; last destination
  persists across two submissions.
~~~

**Learn:** inserting "under a heading" means treating the file as sections and finding where one ends, which is why the helper works on lines, not on a regex over the whole text. Restricting what paths the route accepts is the difference between "a capture endpoint" and "write anywhere in the vault".
**Verify by hand:** capture to `Coding/Tasks.md`, to another Realm, and to a project. Open the project's `index.md` in Raw view, add a `## Notes` section *below* `## Tasks`, capture again, and confirm the new line landed under Tasks. The Projects widget count goes up, and the Pool shows the task.
**Commit:** `feat: Task Widget with destination picker; constrain task targets`

---

## T4. Triage

**Why:** one inbox in Core (ADR-0025); the rail's triage button currently shows an apology.

- `packages/service/src/inbox.ts` NEW, `packages/service/tests/inbox.test.ts` NEW.
- `packages/service/src/vault.ts` MOD: `countInboxItems` counts unreviewed items only.
- `packages/service/src/api.ts` MOD: `GET /api/inbox`, `POST /api/inbox/file`, `POST /api/inbox/keep`, `DELETE /api/inbox`.
- `packages/service/src/server.ts` MOD: sweep on startup and on the poll.
- `packages/app/src/api.ts` MOD, `packages/app/src/panels/TriagePanel.tsx` NEW, `packages/app/src/panels/RightPanel.tsx` MOD, `packages/app/src/App.tsx` MOD.

Context pack: `scripts/pack.sh t4 packages/service/src/vault.ts packages/service/src/api.ts packages/service/src/server.ts packages/service/src/trash.ts packages/app/src/panels/RightPanel.tsx packages/app/src/panels/PanelFrame.tsx packages/app/src/explorer/DestinationPicker.tsx packages/app/src/api.ts packages/app/src/App.tsx docs/adr/0031-*.md docs/adr/0025-*.md`

~~~text
Task T4, implementing ADR-0031 and ADR-0025 (pasted).
inbox.ts (plain functions over { vault, cacheDirectory }):
- parseInbox(content): items = blank-line-separated blocks of Core/Inbox.md; ignore headings and the
  seed sentence "Captured links and text land here."; each item { hash, text, reviewedAt?: string }
  where hash = sha-256 of the block's trimmed text WITHOUT the reviewed marker; reviewedAt parsed
  from a trailing %%reviewed:YYYY-MM-DDTHH:mm%% (local time).
- keepItem(ctx, hash, now): append the marker to the block's last line (replace an existing marker).
- dropItem(ctx, hash): move the block to the trash (kind "inbox-block"), then rewrite the inbox.
- fileItem(ctx, hash, destination): destination = { kind:"realm-tasks", realm } | { kind:"project",
  realm, project } | { kind:"note", path }. WRITE THE DESTINATION FIRST (task destinations reuse
  createTask with heading for projects; a task is the block's lines joined by one space with leading
  "> " and bullet markers stripped; a note destination gets the block appended verbatim after a blank
  line), THEN remove the block. A failed destination write must leave the inbox byte-identical.
- sweepExpired(ctx, now): reviewed blocks older than 24 h go to the trash and out of the inbox.
- If the hash is not found (the file changed under us) throw a 409 "inbox changed, refresh".
- All rewrites preserve the file's line endings and use temp+rename.
- countInboxItems = unreviewed items only.
Routes call these; GET /api/inbox runs sweepExpired first and returns { items, reviewed } separately.
Server: sweep on startup and on the existing 30 s poll.
Tests: multi-line blockquote parsed as one item; heading/seed ignored; file-to-realm-tasks;
file-to-project; file-to-note; failed destination leaves inbox identical; keep adds the marker and
drops the count; sweep removes 25 h old reviewed and keeps 23 h old; drop writes a trash entry;
CRLF inbox.
App: TriagePanel lists unreviewed items with File (inline destination chooser reusing
DestinationPicker/realm list), Keep, Drop; a collapsed "Reviewed" section shows time remaining.
Refresh the explorer's inbox count after every action. Replace the apology placeholder in
RightPanel.
~~~

**Learn:** identifying an item by *content hash* rather than line number means an edit elsewhere in the file can't make "item 3" point at the wrong thing. "Write the destination, then remove the source" is the safe order for any move between two files: the worst failure leaves a duplicate, never a loss.
**Verify by hand:** put three items in `Core/Inbox.md` (one a two-line `>` quote). Open Triage. File the quote into a Realm → check `Tasks.md` has one task line and the inbox lost it. Keep one → the file gets `%%reviewed:...%%` and the explorer count drops. Edit that timestamp to 25 hours ago, wait up to 30 s → it vanishes and appears under `.ascend-dev/trash/`. Drop one.
**Commit:** `feat: Triage panel with keep/expire/file/drop`

---

## T5. New Realm modal

**Why:** Realm creation is inline state in `App.tsx`. The modal sets accent **and** background wash.

- `packages/shared/src/palettes.ts` NEW: the single palette list, used by service and app.
- `packages/service/src/vault.ts` MOD: `paletteFor` and `createRealm` use it and accept a validated `view`.
- `packages/service/src/api.ts` MOD, `packages/service/tests/` (extend `vault.test.ts`).
- `packages/app/src/NewRealmModal.tsx` NEW, `packages/app/tests/new-realm-modal.test.tsx` NEW, `layout.tsx` MOD, `App.tsx` MOD, `api.ts` MOD.

Context pack: `scripts/pack.sh t5 packages/service/src/vault.ts packages/service/src/api.ts packages/service/tests/vault.test.ts packages/shared/src/index.ts packages/app/src/layout.tsx packages/app/src/App.tsx packages/app/src/api.ts packages/app/src/styles.css` plus every file your `grep deriveDarkHue|paletteFor|PALETTE` named in Part 5.

~~~text
Task T5. (1) Palettes: move the existing twelve palettes (pasted, wherever they live) into ONE module,
packages/shared/src/palettes.ts, exporting `PALETTES: { id, background, accent, typography }[]` and
`paletteForName(name)` (the existing name-hash behaviour). Service paletteFor and the app must both
use it; delete the duplicate. Typography is "mono" | "sans" | "serif".
(2) createRealm(vault, name, purpose, view?): view = { background, accent, typography? }. VALIDATE
strictly: colours must match /^#[0-9a-fA-F]{6}$/ and typography must be in the enum, else throw a
400-style error, because these values are interpolated into YAML. While here, collapse newlines in
`purpose` to spaces and escape backslashes and quotes so it cannot break the frontmatter. Without
`view`, derive from the name as today. The route accepts { name, purpose, view? }; do not write
.realm.md from the app.
(3) NewRealmModal.tsx: name, purpose, a row of the shared palette swatches (selecting one sets
background AND accent), a Shuffle button that picks a random different palette, and an
"Initialize Realm" button. A live preview strip shows the wash with the accent. Focus trap, Escape
closes without submitting, focus returns to the trigger. No template picker. Wire the "+" in
RealmTabs to open it and delete the realmDraft inline state from App.tsx.
Tests: service writes the chosen background+accent into .realm.md; bad colour rejected; purpose with
a newline and a quote still produces parseable frontmatter; app: Shuffle changes the selected
swatch, submit passes view, Escape closes without calling the API.
~~~

**Learn:** anything a user can type that lands inside a generated file is an injection point. Validating colours with a strict pattern stops a stray `"` from corrupting the config the whole Realm depends on.
**Verify by hand:** click `+`, pick a swatch, Shuffle, Initialize. The new Realm's whole window repaints with that wash and accent, `dev-vault/<Name>/.realm.md` shows both colours, and you can hand-edit them and see the change after a rescan.
**Commit:** `feat: New Realm modal with accent and wash`

---

## T6. Repeating tasks with weekday selection

**Why:** PRD §7.3, plus your weekday requirement. Implements ADR-0028.

- `packages/shared/src/index.ts` MOD: `RepeatRule`, and `Task` gains `repeat` and `committedToday` (both typed `| undefined` where optional).
- `packages/service/src/vault.ts` MOD: `parseTaskLine` and `renderTaskLine` move to a tail-token loop (days, carried, id).
- `packages/service/src/db/schema/002_repeating.sql` NEW and `migrate.ts` reviewed.
- `packages/service/src/indexer.ts` MOD: store and read `repeat_kind`, `repeat_days`.
- `packages/service/src/tasks.ts` MOD: `setRepeatDays`; commit keeps repeating tasks in the pool.
- `packages/service/src/api.ts` MOD: `PATCH /api/tasks/repeat`; `GET /api/tasks` adds `committedToday`.
- `packages/service/tests/tasks.test.ts` MOD, `packages/service/tests/repeat.test.ts` NEW.
- `packages/app/src/tasks/TaskPool.tsx` MOD, `packages/app/src/tasks/WeekdayPicker.tsx` NEW, `packages/app/tests/weekday-picker.test.tsx` NEW.

Context pack: `scripts/pack.sh t6 packages/shared/src/index.ts packages/shared/src/dates.ts packages/service/src/vault.ts packages/service/src/tasks.ts packages/service/src/indexer.ts packages/service/src/migrate.ts packages/service/src/db/schema/001_initial.sql packages/service/src/api.ts packages/service/tests/tasks.test.ts packages/app/src/tasks/TaskPool.tsx packages/app/src/App.tsx docs/adr/0028-*.md`

~~~text
Task T6, implementing ADR-0028 (pasted).
Grammar: render order `... #weekly %%days:mon,wed%% %%carried:3%% ^t7f3a2`; when READING, lift the
three tail tokens in ANY order. Preserve `09:30` time and tags. parseTaskLine must remain
backwards-compatible with every existing test.
Schema: add migration 002 storing repeat_kind ('daily'|'weekly'|NULL) and repeat_days (comma text)
on the tasks table; follow however migrate.ts treats rebuildable tables (a version bump rebuilds
from the vault). Show me exactly what migrate.ts does with it.
tasks.ts: setRepeatDays(vault, target, days) rewrites ONLY the days token on the source line (via
block id, falling back to path+line), validates tokens against mon..sun, rejects non-#weekly lines,
removes the marker when `days` is empty, writes atomically, preserves line endings, reindexes.
Daily copies are NOT touched. Commit: a #daily/#weekly line is copied VERBATIM to today's Daily Note
(keeps the tag, so Yesterday's Review keeps excluding it) and is NOT removed from the pool; a second
commit the same day adds a second Daily line with the SAME block id; completing either flips both and
the second tick is a no-op. Check the Daily-copy writer renders the documented tail order (the
legacy commitTask in vault.ts emitted `^id %%carried%%`), and fix it to use renderTaskLine.
GET /api/tasks returns committedToday (a Daily line with this block id exists in today's local
Daily Note) and the repeat rule; due-today = weekday in days or days empty.
App: TaskPool row shows a "committed today" badge for repeating tasks, a "next: Wed" hint when not
due today, and always a short "Mon · Wed" summary. WeekdayPicker.tsx: seven toggle buttons
(aria-pressed, aria-label full day names) shown for #weekly rows on :hover AND :focus-within (use
Tailwind group/group-hover/group-focus-within), plus a small "repeat" button that toggles it for
touch. Toggling calls PATCH /api/tasks/repeat.
Tests: parse/render round trip with tokens in every order; setRepeatDays add/remove/invalid/not
weekly; commit twice shares one id and the task stays in /api/tasks; completion dedupe; due-today
and nextDue; migration/rebuild keeps repeat fields; picker toggles and calls the API.
~~~

**Learn:** the weekday rule lives *in the line*, so Obsidian shows it and git diffs it, and the "committed today" badge is computed from today's Daily Note rather than stored. State you derive can't go stale at midnight.
**Verify by hand:** add `- [ ] Stand-up #weekly` to a Realm's Tasks.md. In the Pool, hover the row: the weekday picker appears; pick Mon and Wed → the Raw note gains `%%days:mon,wed%%`. Commit it twice → two lines in today's Daily Note with one `^id`, still in the Pool with a "committed today" badge. Tab onto the row with the keyboard: the picker is reachable too.
**Commit:** `feat: repeating tasks with weekdays, stay in the pool`

---

## T7. Keyboard, accessibility, states (four sessions)

**Why:** Substage 1.6 and the two `window.prompt` calls in `App.tsx` (lines 278, 289).

### T7a. Inline inputs replace `window.prompt`
`FileExplorer.tsx` MOD, `App.tsx` MOD, `explorer/InlineNameInput.tsx` (from T3b), `tests/explorer.test.tsx` MOD. A new note's name is typed in the tree where it will appear.
Pack: `scripts/pack.sh t7a packages/app/src/explorer/FileExplorer.tsx packages/app/src/explorer/InlineNameInput.tsx packages/app/src/App.tsx packages/app/tests/explorer.test.tsx`

~~~text
Task T7a. Delete both window.prompt calls in App.tsx. New note / New folder insert an
InlineNameInput row in the explorer at the right depth; Enter creates (via the existing create
paths and sanitizeName/uniquePath behaviour), Escape cancels, an empty name cancels. Tests: pressing
the New note action renders an input; Enter calls the create handler with the typed name; Escape
removes the input and calls nothing.
~~~

### T7b. Shortcut table (pure function first)
`packages/app/src/shortcuts.ts` NEW, `packages/app/tests/shortcuts.test.ts` NEW.

~~~text
Task T7b. One module with a table and a pure function `resolveShortcut(event: { key, ctrlKey,
metaKey, altKey, shiftKey }, platform: "mac" | "other"): Action | null`. Actions: switch-note,
open-search, save, close-panel, switch-realm (carrying index 1-9), open-capture. Bindings: Mod+P
switcher; Mod+K search; Mod+S save; Escape close panel; Alt+1..9 switch Realm (NOT Ctrl+digit: that
is the browser's tab switching); Alt+T open capture. "Mod" = Cmd on mac, Ctrl elsewhere. The table
is data, exported, so it can be listed in the UI later. Tests for every binding, for the negative
cases (Ctrl+1 does nothing, plain letters do nothing), and mac vs other.
~~~

### T7c. Wire it: switcher, rail, escape
`notes/NoteSwitcher.tsx` NEW, `App.tsx` MOD, `panels/Rail.tsx` MOD, `tasks/CaptureOverlay.tsx` (opens on `open-capture`), arrow-key navigation inside the tree.
Pack: `scripts/pack.sh t7c packages/app/src/shortcuts.ts packages/app/src/App.tsx packages/app/src/panels/Rail.tsx packages/app/src/explorer/FileExplorer.tsx packages/app/src/tasks/CaptureOverlay.tsx packages/app/src/notes/NoteTabs.tsx`

~~~text
Task T7c. Add a single window keydown listener in App that calls resolveShortcut and dispatches.
Always preventDefault on a matched binding. NoteSwitcher: a small overlay (focus trap, Escape,
type to filter, arrows + Enter) over the open tabs and recent notes. save -> flush the current
note's draft. switch-realm index maps to the Realm's `number`. Arrow Up/Down/Left/Right in the
file tree move focus and expand/collapse. Do not capture keys while an input in a modal is focused,
except Escape.
~~~

### T7d. Accessibility and error states
`ErrorNotice.tsx` NEW, `FileExplorer.tsx` / `RightPanel.tsx` / `NoteTabs.tsx` / `styles.css` MOD.

~~~text
Task T7d. role="tree"/"treeitem" with aria-expanded and aria-selected on the explorer; the right
panel is role="complementary" with aria-label; a visually hidden aria-live="polite" region announces
save state ("Saved", "Saving", "Unsaved changes"); icon-only buttons keep aria-labels; a visible
focus ring that works on BOTH the dark chrome and the pale paper surfaces (use the existing CSS
variables). ErrorNotice: when an ApiError reaches a widget, show what failed and what to try instead
of an empty widget; include the HTTP status and message. Tests for the live region text and
ErrorNotice rendering an ApiError.
~~~

**Learn:** a shortcut table separated from the handler is the whole trick: the table is testable data; the handler is thin glue. Accessibility is mostly *naming things correctly* (roles, labels) rather than adding code.
**Verify by hand (important):** in **both Chrome and Edge**, with focus inside the pinned Ascend tab, press `Ctrl+P`, `Ctrl+K`, `Ctrl+S`, `Alt+1`, `Alt+2` and `Alt+T`. Any combo that triggers a browser feature instead of the app gets changed in `shortcuts.ts` (one line). Then Tab through explorer → widgets → panel using only the keyboard.
**Commit:** one per sub-task (`feat: inline new note`, `feat: shortcut table`, `feat: shortcuts wired`, `feat: accessibility pass`).

---

## T8. Frontmatter in the editor

- `packages/app/src/frontmatter-range.ts` NEW, `packages/app/tests/frontmatter-range.test.ts` NEW, `packages/app/src/decorations.ts` MOD (and `notes/Properties.tsx` consulted).

Context pack: `scripts/pack.sh t8 packages/app/src/decorations.ts packages/app/src/notes/Properties.tsx packages/app/src/NoteEditor.tsx`

~~~text
Task T8. Pure helper findFrontmatter(doc): { from, to } | null: a block counts ONLY if "---" is the
very first line, and ends at the next line that is exactly "---". Handle \r\n. Tests: leading block
found; "---" further down is not frontmatter; unterminated returns null; CRLF; empty frontmatter.
In decorations.ts, off-cursor collapse the block into one compact properties strip widget (reuse
notes/Properties.tsx rendering if possible); when the selection enters the range, show the raw YAML,
like every other decoration. The widget must follow the mousedown binding rule from the traps.
~~~

**Learn:** live preview works by replacing a range with a widget only while the cursor is elsewhere. Frontmatter is just another range; the new part is *detecting* it, since `---` also means a horizontal rule.
**Verify by hand:** open a note with frontmatter: it shows as a tidy strip, not a giant heading. Click into it: raw YAML returns. A `---` lower in a note still renders as a rule.
**Commit:** `feat: frontmatter collapses to a properties strip`

---

## T9. WebSocket protocol (three sessions)

**Why:** in Stage 1 by your decision; Stage 2's extension needs it.

### T9a. Extract operations (no new behaviour)
`packages/service/src/operations.ts` NEW; `api.ts` MOD to call it. **All 144+ tests must pass unchanged**, then commit before T9b.
Pack: `scripts/pack.sh t9a packages/service/src/api.ts packages/service/src/server.ts packages/service/src/vault.ts packages/service/src/tasks.ts packages/service/src/indexer.ts packages/service/src/relocate.ts packages/service/src/trash.ts packages/service/src/inbox.ts packages/service/src/git.ts packages/service/tests/api-auth.test.ts`

~~~text
Task T9a: pure refactor. Move each route body of api.ts into a function in operations.ts with the
signature (context, input) -> result (note.read, note.save, task.create, task.commit, task.complete,
task.remove, task.subtask.toggle, realm.list, realm.create, project.create, logs.tail, plus the
inbox/git/trash/rename operations that exist now). api.ts routes become: parse, call operation,
JSON. Behaviour, status codes and error bodies unchanged. Show me the operations list as a table
(name, input, output).
~~~

### T9b. Envelope, idempotency, event log (pure)
`packages/shared/src/index.ts` MOD (command and event name unions, `HelloPayload`); `service/src/protocol/envelope.ts`, `idempotency.ts`, `event-log.ts` NEW; tests.

~~~text
Task T9b. envelope.ts: validateEnvelope(unknown) -> envelope | ProtocolError with stable codes
(bad_envelope, unsupported_version, unknown_command, command_failed). idempotency.ts:
createIdempotencyCache({ now, ttlMs = 60000 }) keyed by command id; a repeat inside the window
returns the stored response WITHOUT calling the handler; expired entries evict. event-log.ts: a
bounded ring buffer (default 500) of sequenced events; since(n) returns the events after n, or
null when n is older than the buffer. All pure with injected clocks. Shared types: Command names
exactly note.read, note.save, task.create, task.commit, task.complete, task.remove,
task.subtask.toggle, realm.list, realm.create, project.create, logs.tail; events index.changed,
git.changed, inbox.changed, daily.rollover. Thorough unit tests.
~~~

### T9c. Socket and wiring
`protocol/commands.ts`, `protocol/socket.ts` NEW; `server.ts` MOD; `packages/app/vite.config.ts` MOD (`/ws` proxy with `ws: true`); `tests/protocol.test.ts` NEW.

~~~text
Task T9c. commands.ts: a registry mapping each command type to the operations.ts function (ONE
implementation, two transports; no logic in the handler). socket.ts: on upgrade apply the SAME
auth as HTTP (browser by Origin allowlist, non-browser by token; hostile origin refused at the
upgrade). Messages use the v:1 envelope. Client sends {type:"hello", payload:{since}}: reply with
replayed events or, if event-log returns null, a full ServiceState snapshot. Commands go through
the idempotency cache. Publish events from: the 30 s rescan (index.changed when something moved),
git status changes, inbox changes, and local-midnight rollover (daily.rollover using
localDateString). Mount the socket at /ws. Update vite.config.ts so /ws proxies with ws: true.
protocol.test.ts: bad envelope returns a stable code; duplicate id within 60 s acts once; hello
since replays; stale since gets a snapshot; hostile Origin refused; token path works with no Origin.
~~~

**Learn:** a WebSocket is a long-lived connection where either side can speak. The envelope (`v`, `id`, `kind`, `type`, `payload`) is the contract; idempotency by `id` is what lets a client *retry safely* after a dropped connection.
**Verify by hand:** open the app tab's DevTools console and paste:

```js
const ws = new WebSocket(`ws://${location.host}/ws`);
ws.onmessage = (e) => console.log(e.data);
ws.onopen = () => ws.send(JSON.stringify({ v: 1, id: "t1", kind: "command", type: "hello", payload: { since: 0 } }));
```
You should see a snapshot or replay. Send a `note.read` twice with the same `id` and confirm the log shows the service acted once.
**Commit:** one per sub-task.

---

## T10. One-time handshake token

- `packages/service/src/lock.ts` MOD (separate CLI credential), `api.ts` MOD, `cli-commands.ts` MOD, `tests/api-auth.test.ts` MOD.

Context pack: `scripts/pack.sh t10 packages/service/src/lock.ts packages/service/src/api.ts packages/service/src/cli-commands.ts packages/service/src/server.ts packages/service/tests/api-auth.test.ts packages/shared/src/index.ts docs/adr/0019-*.md` plus the output of `grep -rn handshake packages`.

~~~text
Task T10. First tell me who calls /api/handshake today (grep output pasted) and what each caller
does with the token; do NOT break the app's cookie path: the app tab is authenticated by the
session cookie set when the app document is served, and a tab reload must keep working.
Then: give the lock file a SEPARATE long-lived CLI credential used by `status` and `stop`; make the
app-handshake token single-use (a second use is 401 with no CORS headers and no token in the body);
a hostile Origin still gets 401 with no CORS headers and no token. Never log tokens. Update
ServiceInfo in shared if the lock shape changes and handle old lock files from before the change
gracefully (treat as stale, regenerate).
Tests: token works once then 401; CLI credential works repeatedly; hostile origin; stale lock.
~~~

**Learn:** a credential that must work repeatedly (the CLI) and one that must work once (the handshake) can't be the same secret. Splitting them is what makes "one-time" enforceable.
**Verify by hand:** reload the app tab three times (it keeps working); `bun run status` twice, then `bun run stop`.
**Commit:** `feat: one-time handshake token, separate CLI credential`

---

## T13. Settings panel and Welcome text

**Why:** the top-bar gear is dead, and the Welcome note lacks the Realms and Steward paragraphs from S2-18. This uses the four unused client methods.

- `packages/app/src/panels/SettingsPanel.tsx` NEW; `Rail.tsx` (add `"settings"` to `PanelId`), `RightPanel.tsx`, `layout.tsx` (`RealmTabs` gets `onSettings`), `App.tsx` MOD.
- `packages/service/src/vault.ts` MOD: `WELCOME_NOTE` text.
- `packages/app/tests/settings-panel.test.tsx` NEW.

Context pack: `scripts/pack.sh t13 packages/app/src/panels/Rail.tsx packages/app/src/panels/RightPanel.tsx packages/app/src/panels/PanelFrame.tsx packages/app/src/layout.tsx packages/app/src/App.tsx packages/app/src/api.ts packages/service/src/vault.ts`

~~~text
Task T13. SettingsPanel (read-only plus maintenance; NO config editing, so a hand-edited config.json
can never diverge from an app-edited one): vault path, environment, port, version, uptime (from
/api/status and /api/config); git state with the Enable/Initialize/Resume/"Save snapshot now"
actions (reuse GitConsent); "Rescan vault" (api.reindex), "Reset cache" (api.resetCache) with an
in-app confirm; "Show logs" (api.logs, last 200 lines in a scrollable pre); a Trash list with
Restore (api.trash / restore); "Open Welcome note" if Core/Welcome.md exists. Wire the dead gear in
RealmTabs to open it as a right-panel (add "settings" to PanelId; keep the exhaustive mapping
typesafe). Update WELCOME_NOTE to four short sections: what this is; Realms (press + at the top to
create one, no app-only button, so the note stays plain Markdown); the daily note and the pool
(commit, carry, defer); "The Steward is coming" (one paragraph, no call to action). seedNote is
write-if-missing, so existing vaults keep their old note; say that in a comment. Tests: panel renders
status, buttons call the matching client methods, reset-cache needs the confirm.
~~~

**Learn:** a settings panel that only *shows* and *triggers maintenance* can't create a second source of truth. When you later add editing, the rule from R-9 applies: write the same file immediately, never hold local state.
**Verify by hand:** click the gear; read the status; Rescan; Show logs; delete a note and Restore it from the Trash list; Reset cache and confirm the Pool repopulates.
**Commit:** `feat: settings panel with maintenance actions; fuller Welcome note`

---

## T12. Verification and dogfood

- `packages/service/tests/e2e.test.ts` NEW.
- `docs/stage1-dogfood-checklist.md` NEW, `docs/stage1-known-limitations.md` NEW.

Context pack: `scripts/pack.sh t12 docs/stage1-product-requirements-document.md docs/stage1-completion-plan.md packages/service/src/api.ts packages/service/src/server.ts packages/service/tests/api-auth.test.ts packages/service/tests/bootstrap.test.ts`

~~~text
Task T12. (1) e2e.test.ts: start the Service in-process against a temp vault (follow how
api-auth.test.ts starts it) and drive the HTTP API: create Realm (with chosen view) -> create note ->
add task through the Task Widget route -> commit to the Daily Note -> complete -> assert BOTH files
on disk carry [x] and share the block id. Then: subtask cascade; Yesterday's Review carry (time
dropped, [>] written); rename a note and assert an inbound [[link]] was rewritten; delete then
restore from the trash; inbox keep/expire; a #weekly task committed twice stays in the pool;
git init needs consent. (2) The dogfood checklist: the PRD section 9 acceptance list as tickable
steps I run by hand against a real vault, plus one block per feature added in this plan, plus a
"restart the Service mid-session and confirm nothing was lost" step and a "open the vault in
Obsidian" step. (3) known-limitations.md: what Stage 1 ships without, including Markdown-link
rewriting, no config editing, no Playwright, hover-picker on touch, and anything deferred.
~~~

**Verify by hand:** run the checklist yourself. Tick it or record a limitation for every item.
**Done when:** `bun run test`, `bun run typecheck` and `bun run build` are green; the e2e test passes; the checklist is complete; you've confirmed the acceptance bar (use it for a week).

---

## Part 7. Questions still open

1. **Where is the dev vault, and is it ignored by the code repo?** If it isn't, add it to the code repo's `.gitignore` before T2.
2. **Give the vault its own private remote when you want backup.** Don't use the code repo's.
3. **Confirm or change the "assumed" table in Part 2:** shortcut keys, the settings-gear scope, and the commit message format are the ones most likely to differ from what you want.
4. **Re-run Part 5** and send me the output, especially `ls packages/app/tests`, `cat packages/app/package.json` and the `grep toISOString` hits. They decide whether T1 is already done and which files T1b touches.

---

## Part 8. Understanding checklist (answer without looking, after each task)

- **T1b:** Why is 00:30 local not the same calendar day as its `toISOString()` in Lagos?
- **T2:** Why does the Service compare `--show-toplevel` to the vault path, and what would happen without that?
- **T3:** What are the two things that stop a 15-day purge from losing data?
- **T3b:** Why must the app flush drafts *before* a rename?
- **T4:** Why write the destination before removing the inbox block?
- **T6:** Why is "committed today" computed rather than stored?
- **T9:** What lets a client safely retry a command after the socket drops?
- **T10:** Why can't the CLI and the handshake share one secret?

If you can't answer one, ask DeepSeek to walk through that file again before you commit.
