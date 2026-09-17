# Ascend

Ascend is a local-first workspace for focused work, organised around Realms, served to a browser tab by a background Service. Markdown files
the user owns are the only source of truth. This file fixes the language of that model. It is
a glossary and nothing else — no specs, no implementation notes.

The full design is in [`DESIGN.md`](./DESIGN.md).

## Language

### Structure

**Realm**:
An area of the user's work — Coding, Studying, Writing. Owns a vault folder, a view,
a widget set, a set of Presets, and bound sources. Switching Realm changes the whole interface.
_Avoid_: Domain (means a website hostname), area, field, track, space, mode

**Core**:
The scope above every Realm, holding notes about the user rather than about a subject —
long-term plans, a self-profile, a CV, the Daily Notes, and the Steward's knowledge base. Has a
tab of its own, first in the bar, but is not a Realm.
_Avoid_: Global, root, personal, home, shared

**Chat**:
A conversation with the Steward, belonging to the Note it was opened in. Its context is that
Note and its Realm; it does not follow the user between tabs, and the Note's tab is marked while
one is anchored.
_Avoid_: Thread, session, conversation panel

**Flashcard**:
A `Question :: Answer` line in a Note, reviewable as a deck.
_Avoid_: Card, quiz item, prompt

**Service**:
The background program that owns the Vault, the git repo, SQLite, plugins, reminders and the
WebSocket, and serves the app to a browser tab. It starts at login and the user never looks at
it. It has no tray icon; its state shows in the app tab.
_Avoid_: Server, daemon, backend, core process, tray app

**Side Panel**:
The browser panel hosting the Dungeon countdown beside the user's work.
_Avoid_: Sidebar, popup, widget

**Vault**:
The directory of the user's Markdown files, kept as a git repository pushed to a private remote.
_Avoid_: Notebook, workspace, library

**Note**:
A single Markdown file in the Vault, belonging to exactly one Realm or to Core.
_Avoid_: Page, document, entry

**Daily Note**:
The Note for one calendar day, held in Core. It is the user's plan for that day.
_Avoid_: Journal, log, daily plan

**Widget**:
One panel a Realm can display, chosen from a catalogue. Some are fixed in behaviour, such as the
Task Pool; the generic ones — Chart, Gallery, Query List, Embed — are pointed at a source and
render whatever a Data Contract describes. A Realm's widget order, grouping and colours are
declared in its `.realm.md`.
_Avoid_: Component, card, module, tool

**Data Contract**:
The versioned shape a generic Widget expects from the source it is pointed at. Plugins write it,
Widgets read it, and neither ships UI code to the other.
_Avoid_: Schema, format, API, spec

**Pin**:
A Note kept open across every Realm switch. Global, never per-Realm; at most three.
_Avoid_: Favourite, bookmark, starred

**Inbox**:
The Note in each Realm that Captures are appended to, pending triage.
_Avoid_: Scratchpad, drafts, unsorted

**Realm Tab**:
One Realm's entry in the tab bar that switches between them. Selecting it shows that Realm's
Notes.
_Avoid_: Board, workspace switcher, section

### Work

**Task**:
An unchecked checklist line in a Note. Available work when it sits in an ordinary Note,
committed work once it is in a Daily Note.
_Avoid_: Todo, item, subtask, quest

**Project**:
A Note tagged `#project`. Not a file type and not a table — projects are notes, like everything
else.
_Avoid_: Quest, epic, initiative

**Repeating Task**:
A Task tagged `#daily` or `#weekly` in its own line, which stays in the Task Pool after being
committed.
_Avoid_: Recurring task, habit, routine

**Carry-over**:
Yesterday's uncompleted Tasks, offered in the morning brief for re-commitment. Never automatic.
_Avoid_: Rollover, backlog, inherited

**Task Pool**:
The unchecked Tasks across the current Realm's Notes, excluding Daily Notes — the work
available to commit to today.
_Avoid_: Backlog, inbox, queue

**Reminder**:
A desktop notification scheduled by a time written at the start of a Task line.
_Avoid_: Alarm, notification, alert

**Capture**:
Text or an image saved into a Realm from any browser tab.
_Avoid_: Clip, snip, save

**Attachment**:
An image stored in a Realm's `attachments/` folder, re-encoded and named by the hash of its
contents.
_Avoid_: Asset, media, upload, file

### Focus

**Preset**:
A named, reusable blocking configuration owned by a Realm — allowlist, blocklist, and the
phrase required to leave early. It may suggest a duration but does not own one.
_Avoid_: Profile, mode, config

**Dungeon**:
A focus run of a chosen duration, with an optional Preset. With a Preset, its blocking is
enforced across every browser; without one, only the global default blocklist applies.
_Avoid_: Focus mode, deep work mode, lockdown

**Session**:
The record of one Dungeon run — start, end, focus minutes, Realm, Preset, Interruption and
Override counts — appended to a dated note in `Core/Sessions/`. Aggregates only; the Tab Log is
not part of it.
_Avoid_: Sitting, block, work period

**Interruption**:
Time within a Session where the user was not working. Distinct from a scheduled break.
_Avoid_: Distraction, break

**Override**:
A deliberate bypass of a block during a Session, requiring friction to complete.
_Avoid_: Unblock, skip, bypass

**Hard Block**:
A site that cannot load during a Session.
_Avoid_: Blacklist, ban

**Soft Block**:
A site that interrupts with a challenge the user can pass to continue.
_Avoid_: Warning, greylist

**Tab Log**:
The record of sites visited during one Session, kept with that Session and no longer. It lives in
SQLite, never in the Vault, and is never committed.
_Avoid_: History, browsing log

### Progress

**Garden**:
A Realm's heatmap grid, one cell per day, filled by Tasks completed — or by focus minutes when
toggled.
_Avoid_: Forest, grid, contribution graph, heatmap

**Streak**:
Consecutive days of qualifying activity in one Realm. Streaks are always per Realm, never
global.
_Avoid_: Chain, run

### People and agents

**Steward**:
The AI persona that reads the user's Notes, goals and repositories, briefs them each morning,
reviews each evening, and pushes them toward their goals. Always aware of the current Realm.
_Avoid_: GM, AI, assistant, coach, agent, bot, Operations Partner, Warden

**Accountability Partner**:
A person who receives a daily summary of the user's Realms worked, focus minutes and completion
percentage. A human, never the AI.
_Avoid_: Watcher, buddy, friend

**Check-in**:
The daily summary the app generates for an Accountability Partner, which the user copies and
sends themselves. Distinct from the Steward's evening **review**, which is for the user alone.
_Avoid_: Report, standup, update, digest

**Account**:
Optional sign-in, buying exactly three things — billing identity, hosted storage, and a managed
inference quota. The app is fully usable without one, forever.
_Avoid_: Login, profile (means `Core/Profile.md`), user, subscription

**Bound Repo**:
A code repository a Realm reports on, identified by a remote URL and a local path. Ascend reads
its state; the user codes elsewhere.
_Avoid_: Project, linked repo

**Plugin**:
A user-authored script the app runs on a trigger, declared in `plugins.json`. It produces data a
Widget reads — never interface code the app executes.
_Avoid_: Extension (means the browser limb), integration, script

**Bound Source**:
Anything outside the Vault that a Realm reports on — a Bound Repo, a Plugin's output, a feed.
Work shared with other people enters this way; Ascend is single-user and the Vault has one writer.
_Avoid_: Integration, connection, sync
