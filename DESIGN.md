# Ascend — Realms Design

**Status:** agreed in design, not yet built. Supersedes `ascend_v3_feature_list.md` and `ascend_srs_v2.md`.
**Date:** 9 September 2026

---

## 1. What Ascend is now

Ascend is a **local-first workspace for focused work, organised around Realms** — a pinned browser tab, served by a small background program on your machine.

A Realm is an area of your life — Coding, Studying, Writing. Each one owns a folder
of Markdown notes, its own visual identity, its own widgets, its own focus Presets, and its
own bound sources. Switching Realm changes the whole interface, deliberately: the point is to
prime a mental context, not to filter a list.

Everything the app knows lives in Markdown files you own. The app helps you plan a day, hold
focus, see what you've actually done, and talk to an AI partner about it.

**What changed from v3.** Usage of quests, XP and the Pomodoro timer fell to near zero, while
the notes vault and the daily note became the only parts used daily. Rather than deepen
machinery nobody ran, the gamified productivity app is replaced by a notes-centred one. This is
recorded as [ADR-0003](docs/adr/0003-ascend-becomes-a-local-first-desktop-app-around-realms.md).

---

## 2. Platform

The workspace is a **browser tab**, because most of the work happens in the browser and app
switching is the friction being designed out. But a tab cannot run `git`, spawn a plugin, or
write the vault when it is closed. So the heavy lifting moves behind it.

| Part | What it is |
|---|---|
| **Service** | A **Bun** program owning SQLite, the vault and its git repo, plugins, reminders and the WebSocket. Starts at login; you never look at it — there is no tray icon (ADR-0017). Verified against every hard requirement in `spike/bun/spike.ts` - see ADR-0006. |
| **The app** | The React UI, served by the Service at `http://127.0.0.1:<port>` and opened as a **pinned browser tab**. This is the workspace. |
| **Extension** | Minimal MV3, installed in *every* browser. Enforces blocking, forwards Captures, hosts the side-panel Dungeon timer, **fires Reminder notifications**, and can focus or reopen the app tab. |
| **Pill** *(optional, deferred)* | A small always-on-top native window the Service can open, for stretches of work outside the browser. |

**Bun, not Tauri.** Tauri was chosen when the app was a desktop window; once the workspace
became a browser tab the window went unused, and Tauri was being kept for a tray icon, an
installer and a deferred pill — thin justification for a second language and a multi-gigabyte
Rust + MSVC toolchain. Bun gives one language across UI, Service and extension, `Bun.serve()`
with WebSocket built in, and `bun:sqlite` with no native module to compile.

**Notifications belong to the extension.** Reminders were the strongest argument for a native
shell; `chrome.notifications` covers them, and for a browser-based workflow a browser is always
running.

**Why not a plain desktop app.** It was the earlier decision and it was wrong for this user:
the workspace has to be a tab. **Why not a pure extension** (what ascend-v3 is): that takes
back the git-backed vault, the plugin escape hatch, the repo-status widget and Capture-with-no-
tab-open — four things explicitly asked for.

**The Service owns the clock.** Browsers throttle timers in background tabs, so the tab and the
side panel only ever *display* a countdown the Service is keeping. A Dungeon survives the tab
being closed.

### Localhost security

Any page you visit can attempt `fetch("http://127.0.0.1:...")`, so this is not optional:

- Bind to loopback only; never `0.0.0.0`.
- Random port at startup, written to a local file the app tab reads via its own origin.
- Per-session token for the tab.
- **Two auth paths, and both are needed.** Browsers — the app tab and the extension — are identified by `Origin`, which they set and cannot forge, so an allowlist needs no secret. **Non-browser clients send no `Origin` at all**, so a CLI or Claude Code talking to the Service must present the token instead. An Origin-only rule locks those out; a token-only rule is forgeable by any page that can read the token. The spike verifies all three cases, including a hostile origin refused at the socket.
- Native messaging is the more robust alternative (no port, OS-mediated) at the cost of a registry-installed host manifest. Fall back to it if port discovery proves fragile.

### The blocking limb

The extension does exactly three things: **enforce blocking**, **forward Captures**, and
**host the side-panel timer**. All state and all logic live in the Service, so switching from
Chrome to Edge changes nothing — both browsers ask the same process what is blocked.

**Known hole, accepted:** a browser with no extension installed is unblocked. Closing it
properly needs hosts-file or proxy-level intervention — admin rights, Defender friction, HTTPS
complications. Left open; the deterrent is the friction of uninstalling.

### Footprint

Measured on the target machine, not estimated — see ADR-0006.

| | Cost |
|---|---|
| Install (`bun build --compile`) | **112 MB** *(measured)*; the Bun runtime is embedded |
| Service idle, tab closed | **~105–120 MB** |
| App tab open | a browser tab in a browser already running; no second Chromium |
| Extension | 10–30 MB; MV3 unloads the service worker when idle |

**The Service is not cheap at rest.** A Rust service would idle near 10 MB; Bun idles near
110 MB — roughly 5–8% of the headroom typically free on a 7.8 GB machine, paid the whole time
it runs. That gives back part of what choosing Tauri over Electron saved.

Accepted, because the real comparison is not Bun against Rust but Bun against maintaining a
second language: an Electron build would have cost 300–500 MB, and the app tab itself will cost
more than the Service does. **If memory pressure bites in use, rewriting the Service in Rust is
the escape hatch** — the UI, the extension and the protocol are unaffected by it.

---

## 3. The Realm

A Realm is not a folder with a theme. It is a record composed of five things:

1. **A vault folder** — `/Coding/`, `/Studying/`. Notes live in exactly one Realm.
2. **A view** — background, typography, sidebar icons. Must differ *drastically* between Realms; if it looks the same, the context switch doesn't happen.
3. **A widget set** — chosen from a catalogue, not hand-built per Realm.
4. **Bound sources** — repositories, and later other feeds.
5. **An AI scope** — what the Steward sees when you're standing in it.

Realms are **records you create**, not hardcoded types. Adding a fifth Realm is a user action,
not a source edit. Chrome allows only four *suggested* hotkeys, which limits shortcuts, not
Realms.

**Ships with three, developer-first:** Coding, Studying, Writing — plus Core. Business waits
until there's content for it; a Realm you have nothing to put in is an empty room that makes
the app feel unfinished.

**The Steward can create Realms**, writing the folder and its config note. This falls under
"creates new notes directly" in the write policy, and lands at stage 6 with the rest of the
Steward, not earlier.

### Switching Realms

**Core has a tab too**, first in the bar. It is not a fourth Realm — it is the scope above them
all, holding `Daily/`, your plans, and the Steward's knowledge base. On first run, with no last
Realm to restore, you land there on an empty daily note.

Realms are presented as a **tab bar** — the same shape as Pinterest's board tabs, where
selecting a board shows its pins. Selecting a Realm tab shows that Realm's notes. Hotkeys
switch too, for the first four.

### Realm configuration

A Realm's config — widget order, widget groups, background colour, theme — lives in a
**`.realm.md`** note with YAML frontmatter. Human-editable, git-versioned, portable, and
consistent with everything else being a file.

The indexer reads it on change and caches it into SQLite; the UI renders from the cached row.
**Nothing parses Markdown on render.** This is the same note-is-truth / index-is-queryable
pattern used for checklist lines, not a new mechanism.

*(This supersedes the earlier decision to hold Realm configs only in SQLite.)*

### Widget catalogue — first build

Six widgets ship initially:

- Daily note + task pool
- Preset / Dungeon launcher
- Repo status
- AI panel
- Garden
- Analytics summary

Beyond these, a Realm's character comes from **configuring generic widgets**, not from new widget
types — see §5 and [ADR-0011](docs/adr/0011-widgets-are-generic-and-read-a-versioned-data-contract.md).

### What a Realm contains

Ascend requires exactly three things, and creates each on demand:

| File | When |
|---|---|
| `.realm.md` | At Realm creation — widget order, groups, colour, theme |
| `Inbox.md` | On the first text Capture |
| `attachments/` | On the first image Capture |

**Nothing else is imposed.** A new Realm is *seeded* with `Inbox.md` and one index note, both
deletable — a starting point, not a structure. Subfolders below the Realm are free-form.

**A project is a note tagged `#project`.** No special file, no table — the same move as a quest
becoming a note with tags. The project widget is a tag query; the task pool reads every note in
the Realm regardless.

### Notes above Realms

`/Core/` holds notes that outlive any single Realm — long-term plans, monthly plans, a
self-profile, a CV. These are not "notes in two Realms"; they are notes *about you*. `/Core/`
is always in view and always in the Steward's context. Tags handle the rarer genuine overlap
between two Realms.

---

## 4. Storage

### The vault — source of truth

Markdown files on disk, in a **git repository pushed to a private remote**. This replaces
cloud sync for notes entirely.

- **Auto-commit** on a ~15-minute timer and on quit, then push. Pull on launch.
- Rejected: commit-per-save (destroys the one thing git history is good for here — finding the version before you wrecked a note) and manual sync (you'll forget).
- **Single machine at v1**, so no conflict can occur — the remote is backup, not sync. Multi-device is the destination, so the git layer is written as though it may be behind: every auto-push is preceded by a pull-rebase, and **on conflict the Service stops** — it halts auto-commit, leaves both versions, resolves nothing unattended, and notifies. See [ADR-0014](docs/adr/0014-the-vault-is-single-machine-at-v1-and-multi-device-by-destination.md).
- **The Service never fails quietly on anything that stops the vault being saved.** A stalled sync is a Reminder-class notification through the extension, plus a state indicator in the app tab.
- **One writer.** Ascend is single-user; work shared with other people arrives as a bound source rather than as a second contributor to the vault. Recorded as [ADR-0010](docs/adr/0010-ascend-is-single-user-and-shared-work-arrives-as-a-bound-source.md).

**This reverses the v3 rule that note content never leaves the machine.** It's a private repo
you control, and it is now the thing to be careful about.

**Setting up a remote is the wall non-developers hit**, so a hosted vault remote is offered as a
paid service — see [ADR-0012](docs/adr/0012-hosted-vault-sync-and-a-managed-steward-fund-the-app.md).
Pointing Ascend at your own remote stays first class and costs nothing.

### Vault layout

```
/
├── Core/
│   ├── Daily/            ← daily notes live here; they are above Realms
│   ├── Sessions/         ← one note per day of Dungeon runs, aggregates only
│   ├── <long-term plans, monthly plans, self-profile, CV>
├── Coding/
│   ├── attachments/      ← captured images
│   ├── Inbox.md          ← captured text
│   └── <notes>
├── Studying/
└── Writing/
```

Existing root notes move into `/Core/` wholesale. Realm folders start empty and fill as you
touch files. No up-front migration — you'd be classifying notes before knowing how the Realms
feel.

### Local database

**SQLite in the Service**, in a `.ascend/` directory, kept out of the vault's git history.
`bun:sqlite`, so there is no native module to compile — see ADR-0006.

Forced by two earlier decisions: the Service serves the WebSocket that tells every extension
what to block, and it owns the clock that the app tab and the side panel merely display. Both
need current Realm and Dungeon state, and neither can reach into a browser tab's IndexedDB.

Holds: Realm configs, the Garden, the checklist index, the FTS index, chat history and the Tab
Log. All of it is a **cache** — either rebuildable from the notes, or deliberately machine-local
and disposable.

**Sessions and Presets are vault files, not rows** — see
[ADR-0013](docs/adr/0013-sessions-and-presets-are-vault-files-the-tab-log-is-not.md). Nothing in
the vault used to record a Dungeon run, which meant a restore returned every note and silently
dropped all of Analytics. A Session note carries aggregates only; the **Tab Log stays in SQLite**,
per machine, because committing a list of every site you visited would put browsing history in git
history for good.

### The checklist index

A background indexer extracts `- [ ]` lines from notes into queryable rows, the same way
`MetadataIndexer` already extracts tags and backlinks. The task pool is a table query; it never
touches the filesystem at render time.

**Caveat to design around:** there are no filesystem change notifications. If you edit the
vault in Obsidian while Ascend is closed, the index is stale until it rescans. Rescan on window
focus, comparing `lastModified` per file rather than re-reading everything.

---

## 5. Notes, planning and reminders

**Notes is the landing route.** There is no Home page.

**Launching restores the last Realm**, with the **daily note as the first pinned tab**.
Restoring the Realm is what makes the context-switch thesis pay across sessions — landing
somewhere neutral each morning throws away the priming the app is built on — while the pinned
daily note means the plan is still the first thing you see.

### Notes UI

**Tabs, not cards.** A file list plus open note tabs, Obsidian-style. A card board was
considered and cut: cards are for choosing, tabs are for working, and the working half is what
this vault is for. It can return later if browsing ever feels worse than filing.

**Subfolders inside a Realm are free-form.** The Realm is the only structural level Ascend
imposes; below it, file how you think. An app-imposed `projects/` `reference/` `archive/`
scaffold looks tidy on day one and fights you by month three, and the vault has to stay legible
in Obsidian and to Claude Code.

**Pins are global.** A pinned note survives every Realm switch — maximum three, with the daily
note pinned by default. Per-Realm pins are a later addition, if ever.

**One daily note per day**, named by date. A single rolling note would destroy the Garden, the
analytics, carry-over, and any ability to read back what a given Tuesday looked like — and it
would make every git diff churn on the same file.

### Committing a task

Three actions exist on a pool task and stay distinct:

| Action | What happens |
|---|---|
| **Commit** | The line is copied into today's daily note. The source line gains an Obsidian block id (`^t7f3a2`); the copy carries the same id. |
| **Complete** | Ticking either copy flips both. The project note keeps the record of what was done; the daily note records when. |
| **Remove** (`x`) | The source line is deleted for good. The task leaves the pool permanently. |

Recorded as [ADR-0008](docs/adr/0008-committed-tasks-link-source-and-daily-note-by-block-id.md).

**Repeating tasks** carry a `#daily` or `#weekly` tag in the line itself, and stay in the pool
after being committed. The rule lives where you can read it, in plain Markdown, and works in
Obsidian. Repetition opts out of *removal*, not out of linking — a repeating task still gets an
id and still writes back on completion.

### Carry-over

Yesterday's uncompleted tasks are **offered, never inherited**. They appear in the morning
brief's review of yesterday — what was checked, what wasn't — and adding one is a click.
Committing is the ritual the daily note exists for; waking to a plan you never made hollows it
out, and a task you have quietly given up on would otherwise follow you for months.

- **Yesterday's line is marked `- [>]`** — Obsidian's convention for deferred. It separates a task you moved on from one you abandoned, which is the distinction the postponement count depends on, and it stops every past day reading as a failure.
- **A carried task arrives untimed.** Its leading time was a decision about yesterday's shape, and re-arming it silently means a notification at a time that already failed once — which is how people learn to ignore notifications.
- **The strip shows a carry count** — "carried 4×". A task carried four times is telling you it is too big, badly defined, or not actually wanted, and the count surfaces that at the moment you are deciding whether to commit again.

### Widgets

Realms compose from a catalogue. Most of the value is in the universal ones; the rest give a
Realm its character.

**Universal** — available to any Realm, Core included:

| Widget | Shows |
|---|---|
| **Notes** | The tab area. The main region, always present. |
| **Task pool** | Realm-scoped unchecked Tasks, 2–3 columns. Click to commit, `x` to remove, an input to add. |
| **Garden** | That Realm's heatmap. In Core, every Realm's side by side. |
| **Dungeon launcher** | Duration picker plus the Realm's Presets. |
| **Chat** | Opens the anchored Chat. |
| **Streaks** | Current and longest, per Realm. |
| **Analytics summary** | Focus minutes, sessions, interruptions. |

**Core:** *Yesterday's review* (the Steward's assessment, what was checked and what wasn't,
encouragement pointed at the week's goal) · *Goals* (the current week, month and standing goals,
rendered).

**Coding:** *Repo status* — per bound repo, the branch, ahead/behind, uncommitted file count and
last commit with a relative time, all from local `git`; open PR count is the API half and comes
second · *Issues* · *Projects* (notes tagged `#project` with open task counts).

**Studying:** *Flashcards* · *Multiple choice* · *Sources* (notes tagged `#source`, plus the
snapshot gallery).

**Writing:** *Drafts* (notes tagged `#draft` with a status from frontmatter) · *Word count*.

**Generic** — the same four widgets, configured differently, are how a Realm gets its character
without new widget types. Each declares its source in `.realm.md` and reads a **versioned data
contract**; a plugin writes the data, the widget only renders it. Recorded as
[ADR-0011](docs/adr/0011-widgets-are-generic-and-read-a-versioned-data-contract.md).

| Widget | Reads |
|---|---|
| **Chart** | A Markdown table or a frontmatter series in a Note |
| **Gallery** | A folder of images — `attachments/`, or any subfolder |
| **Query list** | A tag or checklist-index query |
| **Embed** | A Note, or an external page |

Charts for a Business Realm and a carousel for a Graphics one are configuration, not code: the
ported `ProgressMain.tsx` charts are already pure SVG and prop-driven, and *Projects* and
*Sources* above are this pattern unacknowledged. Third-party widget *code* is never loaded — the
app tab holds a token to a Service with filesystem and `git` access.

**Quick-add writes to the Realm's `Inbox.md`.** A hand-typed task is untriaged by definition,
which is what the Inbox is for — one bucket to review rather than two.

**Flashcards are a plain deck for now.** Cards live in Markdown as `Question :: Answer`, the
Obsidian spaced-repetition convention, so the Steward and the user write the same thing.
Spaced-repetition scheduling is wanted later: intervals in SQLite, cards staying in the vault.

### Goals

Periodic goals get periodic notes; standing goals get one file:

```
Core/Weekly/2026-W37.md      goals and review for one week
Core/Monthly/2026-09.md      goals and review for one month
Core/Goals.md                long-term ambitions, no period
```

A single file would force a choice between overwriting each week — losing the history — and
accumulating forever, making "what is this week's goal" a parsing problem. Dated notes parallel
`Core/Daily/` exactly.

**On the ritual day the app creates the note from a template and surfaces it, with or without
the Steward.** The Steward, when present, opens a conversation about it instead of handing over
a blank; when absent, the blank is still a prompt. The day is the user's to pick, and it gives
the Steward a legitimate third moment to speak alongside the morning brief and evening review.

---

---

## 6. Focus

**Presets belong to Realms.** Each Realm owns a set — Coding has "Deep" and "Research",
Studying has "Reading" and "Practice". Presets keep their existing design: allowlist,
blocklist, confirmation phrase. A shared global pool remains borrowable. Presets get their own
page and are a first-class feature, not a corner control. **They are vault files**, not rows —
user-authored configuration belongs in a file for the same reason `.realm.md` does (ADR-0013).

**The Dungeon** is entering a Preset. Non-allowlisted sites become inaccessible across every
browser with the extension installed.

**The timer lives in the browser side panel.** A Dungeon countdown in a panel that stays open
beside whatever you are working on — which, since the work is browser-based, is where you are
looking. It is a tiny extension page; the Service keeps the clock, the panel displays it.

**The panel also carries quick-capture and Tasks** — an input that appends to the Realm's
`Inbox.md`, and the Realm's Tasks as tickable lines, both over the WebSocket that is already open.
That covers jotting something down and ticking something off without leaving the tab you are
working in. **The editor stays in the workspace tab**: the panel is an extension page, so putting
`NoteEditor.tsx` in it would push CodeMirror through Chrome Web Store review — the thing ADR-0005
was pleased to avoid — and would put two live editors on one note.

Chrome and Edge use the Side Panel API; Firefox has `sidebarAction`, a different API for the
same idea. **The optional pill** — a small always-on-top native window from the Service —
covers stretches of work outside the browser, and is deferred until the side panel proves
insufficient.

**A Dungeon run creates a Session record** — focus minutes, interruptions, overrides. No XP. It is
appended to `Core/Sessions/YYYY-MM-DD.md` as **aggregates only**; the Tab Log stays in SQLite and
stays disposable, exactly as its definition promises (ADR-0013).

**Leaving early** is deterred two ways: the confirmation phrase (friction at the moment of
impulse) and a visible record (the abandoned session shows on launch and marks a gap in the
Garden). Both are self-administered and therefore weak. If the Dungeon doesn't hold, live
partner presence is the first knob to revisit.

**Default blocklist:** a small curated list of well-known domains, baked in and fully editable.
Domain-level blocking is inherently leaky — real coverage needs DNS-level filtering. What this
buys is friction at the moment of impulse, which is the mechanism that works anyway.

---

## 7. Progress

**No XP. No levels. No grades.** The entire progression economy is deleted.

**The Garden** is a per-Realm heatmap grid. `Heatmap365` already exists in `ProgressMain.tsx`
as a 53×7 GitHub-style grid taking `levels: number[]` — it needs feeding per-Realm data, not
rewriting.

- **Default fill: completed tasks.** Chosen for execution focus over time.
- Toggle to focus minutes via the existing `ChartToggle`.
- *Accepted tradeoff:* a day of real work with sloppy bookkeeping renders as a dead square.

**Streaks are per Realm.** A global streak punishes the behaviour you want — a week of deep
Coding work would break a Studying streak, and the fix would be five token minutes of
Studying. Show current and longest per Realm.

**Analytics** shows both time and output, with **time as the spine**: focus minutes per Realm
per day and week, session counts, interruptions, blocked attempts, plus completed tasks as
texture. Time is captured automatically; task counts depend on your bookkeeping.

**Quality Score is dropped, its inputs kept.** A composite 0–100 was only worth its opacity
while something consumed it mechanically, and that was XP. Show interruption count and override
count directly — "interrupted 6 times, overrode a block twice" tells you what to change;
"quality: 64" doesn't. `QualityRing` renders a completion percentage instead.

---

## 8. The Steward

The AI partner. Named **Steward** because it covers both halves of the job — it *manages* your
plans, notes and schedule, and it *serves*: it is on your side, not above you. Warden made the
Dungeon metaphor too literal; Marshal was all push and no care.

A persona with access to your notes, schedule, goals, plans, repos and difficulties. It asks
questions, understands your circumstances, and pushes you toward success. Its chat is reachable
from anywhere and is always aware of the Realm you're standing in.

**Cadence:** a **morning brief and an end-of-day review**, plus on demand. Not reactive at
first — interruption is what kills these, and you already stopped opening things that demanded
attention. Reactive triggers (a Dungeon abandoned, a task carried four days, a repo untouched
for a week) get added later, one at a time.

**An assistant with app-driven retrieval, not an agent.** One model call per request: the app
assembles the context, the model returns text. There is no tool-calling loop. The brief and review
run on a fixed set — `Profile.md`, `Schedule.md`, `Goals.md`, the week note, the last 14 daily
notes, carry counts. Anchored chat already knows its note. Cross-vault questions go through
**SQLite FTS5** over note bodies; no embeddings. Recorded as
[ADR-0015](docs/adr/0015-the-steward-is-an-assistant-with-app-driven-retrieval.md).

*(This supersedes the earlier index-plus-fetch design. What separates an assistant from an agent
is not whether it reads your notes — it is who decides what to read. Letting the model decide
buys prefix efficiency, not capability, and pays for it in the one thing free endpoints cannot
do: reliable tool calling. The loop returns later as an optimisation for large vaults on capable
models.)*

**General knowledge is in scope, unadvertised.** No chat surface of its own, no model picker. The
token budget does the enforcing.

**Write policy:** creates new notes directly; proposes edits to existing notes as a diff you
accept.

**Suggestions never touch the daily note directly.** The Steward proposes tasks in the morning
brief — drawn from your weekly goals, your schedule, and patterns in past daily notes — and you
click to add them. That keeps the write policy intact without needing a diff UI, and puts
suggestions on the same surface where you are already reviewing yesterday.

**Schedule** comes from two places, neither of which needs an API: patterns inferred from past
daily notes, and a `Core/Schedule.md` you maintain yourself. A real calendar integration is a
plugin later — the same pattern chosen for Gmail.

**Chats anchor to notes.** Opening the chat inside a note starts a conversation whose context is
that note and its Realm; it stays there rather than following you between tabs, and opening the
chat in another note starts a different thread. **The note's tab shows a marker** when a chat is
anchored to it, so an active conversation is findable rather than lost behind a tab.

The chat appears as a **panel beside the note, inside its tab** — not a bottom drawer and not
inline at the end of the document. Both of those push the content you are discussing off-screen,
which is the whole problem. On a narrow window the panel becomes an overlay drawer. History lives in SQLite keyed by note path, and
the Steward offers to write a **summary** into the note when a conversation reaches something
worth keeping — never the transcript, which would destroy the note as a note.

**Its knowledge base is Core, in Markdown you can edit.** `Profile.md`, `Schedule.md`,
`Goals.md` — written during onboarding, extended with use. If the Steward believes something
wrong about you, you open the file and fix it. Inferred patterns may be cached in SQLite, but
anything it *believes* is a file. Recorded as ADR-0009.

**Postponement is tracked.** The Steward keeps the carry count per task and raises it once it
crosses a threshold, rather than letting a task quietly migrate forward forever. A partner that needs permission to write down what you agreed isn't a partner — but an
agent silently rewriting notes you authored is how you lose trust in the vault permanently.

**Provider: OpenRouter free tier by default, and bring-your-own key from day one.** The Steward
talks to any OpenAI-compatible endpoint; the key and base URL are settings. A managed tier is the
paid alternative for people who want neither a key nor the free tier's terms — see
[ADR-0012](docs/adr/0012-hosted-vault-sync-and-a-managed-steward-fund-the-app.md). BYO key is a
field and a switch while the Steward is built at stage 6, and a refactor if left until after.

Two consequences of the free default, accepted deliberately:

- **Free-tier terms generally permit prompts to be used for training.** The Partner reads your goals, difficulties, self-profile and daily notes. This is the sharpest privacy tradeoff in the design, and it has to be stated plainly where the Steward is first enabled rather than buried — accepting it for yourself and imposing it on another user are different acts.
- **Free endpoints are rate-limited and rotate without notice, and tool calling is where small models are least reliable** — which is exactly what the index-plus-fetch design depends on. Expect this to be the flaky part.

Local inference was evaluated and ruled out: Intel UHD integrated graphics, 7.8 GB RAM and an
i3-1125G4 limit you to a ~3B model on CPU at a few tokens per second, which will not do
reliable tool calling or coaching worth reading.

### First run

You land in **Core**, on an empty daily note, with Realm tabs for Coding, Studying and Writing
already present. A second tab, **Welcome**, explains the app and invites you to meet the Steward
by opening the chat.

The Steward then asks for a few minutes: how you work, what you are working on, roughly when
your days have shape. From that it writes `Core/Profile.md`, `Core/Schedule.md` and
`Core/Goals.md`, seeds an index note per Realm, and offers to create Realms you turn out to
need. It keeps learning with use rather than trying to finish the job in one sitting.

**What onboarding may create:** Core notes and Realm seeds, including honest setup tasks —
picking a vault folder, connecting a repo. **Not a pool of invented work.** It has just met you
and cannot know your actual tasks; a pool of guesses on day one teaches you the pool is noise.

**Two fragilities, accepted knowingly.**

The first thing a user experiences depends on the last thing built — onboarding needs the
Steward, which is stage 6 of 7. So **the Welcome tab must work standalone**: it explains the app
and lets you create Realms and notes by hand, with the Steward as an invitation rather than a
gate. Stage 1 ships that; the conversation arrives later.

And onboarding is a multi-turn conversation on the least reliable component in the design. On a
free tier, rate limits and flaky tool-calling are expected, and a first-run interview is where
that failure costs most. **It must be skippable.** A static form collecting the same facts was
rejected — it is a second implementation of onboarding that will drift from the first.

---

---

## 9. Capture

Right-click on any page → **Save to** → a submenu listing Realms, current Realm first. Chrome
nests context menus natively, so this is one right-click with no modal and no mode error — and
you can capture *into* Coding while reading in a browser you never switched Realms in.

- **Text** → appended to the Realm's `Inbox.md` as a blockquote with source URL and timestamp.
- **Images** → `/<Realm>/attachments/`, referenced by standard relative Markdown link, so the vault stays readable in Obsidian and by Claude Code. Images must render inside notes in the editor.

**Captures are recompressed on arrival** (ADR-0007). The Service re-encodes to WebP at ~q80,
caps the longest edge at 1600px, and names the file by the SHA-256 of the encoded bytes:
`attachments/<hash>.webp`.

Git is content-addressed, so an unchanged image is one blob forever — the 15-minute auto-commit
costs nothing for files that did not change. What accumulates is only *new* bytes, permanently,
since deleting an image later leaves it in history. Uncompressed, three captures a day is about
550 MB of image bytes a year and roughly double that on disk. Re-encoding takes a typical
screenshot from 500 KB–2 MB to 60–120 KB, bringing the year to about **200 MB on disk**.
Content-addressed names make a repeated capture free and let the folder deduplicate itself.

Re-encoding is lossy, which is invisible for screenshots of web pages but wrong for a diagram
you will zoom into. The Service keeps an escape hatch to store a capture as lossless PNG.

Captures are raw material and need triage; an inbox is the one place you'll actually look. The
daily note is deliberately not the destination — it's the artefact you plan in.

**Constraint:** capture requires the Service running, since the extension sends captures
over the WebSocket rather than writing files itself. If the app is closed, the extension queues
and flushes on reconnect.

---

## 10. Repositories

You do not code inside Ascend. You code in VS Code with Claude. The Coding Realm *reports* on
repositories.

A bound repo is `{ url, localPath }`:

- **Local path first** — the app shells out to `git status` / `git log`: branch, uncommitted changes, ahead/behind, what you touched today. No token, no network. This is what "the status of repos I'm working on" actually means.
- **GitHub API second** — PRs, issues, CI. Feeds the Partner's "which PR should I tackle".

Storing both on one record from the start avoids restructuring later.

---

## 11. Accountability partner

**A daily summary only.** One record a day: Realms worked, focus minutes, completion
percentage. No task titles, no note titles, no URLs.

**The app generates it; you copy it and send it.** No account, no email, no OAuth, no server, and
nothing for the recipient to install — it pastes into whatever channel you already share with your
partner. A webhook was considered and rejected as developer-only: it needs somewhere to point it.
Routing it through hosted infrastructure was rejected because a free feature would then scale your
costs with non-paying users.

*Accepted weakness:* a summary you send yourself is self-administered, and on a bad day you simply
won't send it. The mechanism selects for good days. This is the same weakness §6 names in the
Dungeon's deterrents, and the honest fallback is the same — a revocable, view-only partner link,
which needs a relay and therefore waits for the account at stage 8.

Live presence was considered and rejected as too much continuous exposure. The cost: leaving a
Dungeon early is invisible to your partner until tomorrow's number is slightly lower.

---

## 12. Plugins

`plugins.json` in the vault root. The Service watches it and spawns commands via `Bun.spawn`.

**Local plus a registry**, with you as the sole author at first. The registry is the remaining
justification for a remote database, and ADR-0011 makes it load-bearing: if generic widgets get
their data from plugins, the registry is how a Realm gains character, and it needs submissions,
versioning and a trust story. It stays free — it is not a revenue line, and it carries data
producers and declarative widget configuration, never third-party UI code.

First customer: **email triage**. Rather than building Gmail OAuth into the app, a script
fetches your top unread and writes `email.md` into the Business Realm; the app only reads the
file. Same pattern as the GitHub status injector. If the feed breaks, it breaks in a script you
can run by hand.

---

## 13. What is deleted

Quests and Tasks as database tables · the XP economy · Quest Level and Ascension Level · Grades
· GM difficulty validation · AntiQuests · Daily Plans and Committed Tasks as tables ·
`taskOrders` · the Supabase write-through sync queue and `conflictResolver` ·
`ascend-backend/` (its only job was hiding an API key from a browser extension; a local Service
doesn't have that problem).

A quest is now a `.md` note with tags. The daily note is the plan.

GitHub issues #1, #2, #4, #5 and #6 were closed as superseded. #3 (delete `taskOrders`) remains
true under any future.

---

## 14. What ports over

| Module | Why it survives |
|---|---|
| `NoteEditor.tsx` | 965 lines of CodeMirror configuration you don't want to write twice |
| `VaultService` | File System Access wrapper — the filesystem work moves into the Service |
| `MetadataIndexer` | Extend it to index checklist lines |
| `FrontmatterService` | Unchanged |
| `DailyNoteService` | Retarget to `/Core/Daily/` |
| `VisibilityTracker` | Interruption tracking for Sessions |
| Preset + `declarativeNetRequest` code | Moves into the extension limb |
| `ProgressMain.tsx` charts | `Heatmap365`, `Heatmap90`, `FocusHeatmap`, `AreaChart` + `smoothPath`, `BarRow`, `QualityRing`, `ChartToggle` — pure SVG, prop-driven, zero data coupling |

**Not ported:** `RechartsBarChart.tsx` (the only chart carrying a dependency — drop `recharts`)
and `src/lib/analytics.ts` (opt-in product telemetry, half its event names reference deleted
concepts).

---

## 15. Build order

Ordered by when each piece becomes usable, not by feature grouping.

1. **Spine** — the Bun Service (SQLite, git-backed vault), the UI served to a pinned tab, the Realm model, Core tab, Notes landing route, daily note, task pool, and a standalone Welcome tab.
   *Replaces what you already open Ascend for every day; usable the moment it exists.*
2. **Focus** — Presets and Dungeon, the extension limb, the WebSocket and its two auth paths, the side panel (timer, quick-capture, Tasks), Reminder notifications.
   *Fixes the specific reason the last version was abandoned.*
3. **Capture** — context menu, inbox, attachments. Depends on the extension limb and the socket existing.
4. **Repo status** — local `git` first, GitHub API second.
5. **Garden and analytics** — after there is data worth charting.
6. **The Steward.** Anchored chat, the Core knowledge base, onboarding, Realm creation, FTS search, and **BYO key** — the one piece of the paid design that must land here, because it is a settings field now and a refactor later.
7. **Partner feed and plugins.** The partner feed is generate-and-copy; it needs no server.
8. **Paid infrastructure** — the account, the managed Steward proxy, then hosted sync. *Gated on a number, not a feeling: sustained daily use by you, plus one person outside this machine asking to pay.*

---

## 16. How it is paid for

Ascend is free, and two hosted services carry the cost — **hosted vault sync** and a **managed
Steward tier**. Neither is obligatory: your own git remote and your own API key are first-class
paths that cost nothing and must keep working. There is no paid licence, no marketplace revenue
share, no ads, and nothing derived from vault content is ever sold. Recorded as
[ADR-0012](docs/adr/0012-hosted-vault-sync-and-a-managed-steward-fund-the-app.md).

**One subscription covers both**, at a flat price with a published monthly token budget shown as a
bar. At the cap the Steward falls back to your own key or the free tier and says so — it never
refuses to answer. The free/paid line is **model quality and volume, never capability**: with
app-driven retrieval (ADR-0015) the free Steward does everything the paid one does, with a weaker
model and a smaller allowance.

An **account** is additive and never required — the app works forever signed out, offline, and
never blocks on a network call at launch. It buys billing identity, hosted storage and quota, and
nothing else ([ADR-0016](docs/adr/0016-an-account-is-additive-and-never-required.md)).

Nothing here gets built before the app does — it is stage 8. It is written down now only because
BYO key at stage 6 and the widget data contract at stage 7 are cheap to design for and expensive
to retrofit.

---

## 17. Accepted risks

| Risk | Status |
|---|---|
| Vault content leaves the machine (private git remote) | Accepted — deliberate reversal of the v3 rule |
| A localhost server is reachable by every page you visit | Mitigated — loopback, random port, token, two auth paths; verified in the spike. Once inference is managed, the token protects spend as well as privacy, so the Service rate-limits inference itself |
| The Bun Service idles near 110 MB, 10x a Rust equivalent | Accepted — escape hatch is a Rust rewrite of the Service alone |
| Captured images accumulate in git history forever | Mitigated — WebP re-encode, 1600px cap, content-addressed names; ~200 MB/yr. Next step is gitignoring `attachments/` |
| Vault content sent to a free AI endpoint with training rights | Accepted — the sharpest tradeoff in the design |
| Free-tier rate limits and unreliable tool calling | Accepted — expect the Partner to be flaky |
| A browser without the extension is unblocked | Accepted — deterrent is uninstall friction |
| Domain-level blocking is leaky | Accepted — the value is friction, not coverage |
| Garden goes dark on unticked days | Accepted — toggle to minutes exists |
| Dungeon deterrents are self-administered | Watch — live presence is the fallback |
| Index goes stale on external vault edits | Mitigated by rescan on focus |
| Hosting other people's vaults raises obligations the local-only design never had | Watch — encryption at rest, a deletion path and a plain-git export are conditions of shipping sync (ADR-0012) |
| A free managed Steward would be unbounded cost | Mitigated — BYO key is first class, managed inference is paid, and a visible budget falls back rather than stopping (ADR-0012) |
| Partner check-ins are user-sent and skew toward good days | Watch — same self-administration weakness as the Dungeon's deterrents; the revocable partner link is the fallback (§11) |
| A sync stall could go unnoticed while the tab is closed | Mitigated — halt-and-notify through the extension, plus a state indicator in the tab (ADR-0014) |
