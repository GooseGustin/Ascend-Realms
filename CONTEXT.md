# Ascend

Ascend is a local-first workspace for focused work, organised around Realms, served to a browser tab by a background Service. Markdown files the user owns are the only source of truth. This file fixes the language of that model. It is a glossary and nothing else — no specs, no implementation notes.

The full design is in [`DESIGN.md`](./DESIGN.md).

## Language

### Structure

**Realm**:
An area of the user's work or life — Coding, Studying, Writing, Prayer, or any other long-lived area. Owns a vault folder, a view, a widget set, and bound sources. Switching Realm changes the whole interface.
_Avoid_: Domain (means a website hostname), area, field, track, space, mode

**Core**:
The scope above every Realm, holding notes about the user rather than about a subject — Daily Notes, long-term plans, a self-profile, a CV, Sessions, Presets, and the Steward's knowledge base. Has a tab of its own, first in the bar, but is not a Realm.
_Avoid_: Global, root, personal, home, shared

**Note**:
A single Markdown file in the Vault, belonging to exactly one Realm or to Core. It has a stable `id:` UUID in frontmatter in addition to its path.
_Avoid_: Page, document, entry

**Project**:
A direct child folder of `<Realm>/Projects/`. The folder name is the project name; `<Realm>/Projects/<Project Name>/index.md` is the project note. The path is authoritative. Nested folders are never subprojects, even if they contain their own `index.md`.
_Avoid_: Quest, epic, initiative, project note

**Daily Note**:
The Note for one calendar day, held in `Core/Daily/YYYY-MM-DD.md`. It is the user's plan for that day.
_Avoid_: Journal, log, daily plan

**Task Widget**:
The universal capture surface for Tasks. It has a name field, destination picker and submit action, but no completion, removal or editing controls.
_Avoid_: Quick-add, composer, task input

**Task Pool**:
The read-and-act view of unchecked Tasks across the current Realm's ordinary Notes, excluding Daily Notes, Sessions, dotfile notes and notes with `tasks: false`. It has commit, complete, remove and nesting controls, but no input of its own.
_Avoid_: Backlog, inbox, queue

**Inbox**:
The single Note, `Core/Inbox.md`, that every Capture and side-panel quick-capture is appended to, pending triage. There is one Inbox for the whole Vault, never one per Realm. It is distinct from `Tasks.md`.
_Avoid_: Scratchpad, drafts, unsorted

**Tasks.md**:
The Realm task home Note. The Task Widget's default destination and the Pool quick-input fallback write here. It is not the web-Capture destination.
_Avoid_: Task Pool, Inbox

**Realm Tab**:
One Realm's entry in the tab bar that switches between them. Selecting it shows that Realm's Notes.
_Avoid_: Board, workspace switcher, section

**Widget**:
One panel a Realm can display, chosen from the universal, specialised or generic taxonomy. A Realm's widget order, grouping and colours are declared in its `.realm.md`.
_Avoid_: Component, card, module, tool

**Universal Widget**:
A Widget available in every Realm; order and visibility are configurable. Stage 1 implements Notes, Task Widget, Task Pool, Projects, Yesterday's Review and the Garden stub.
_Avoid_: Universal panel

**Specialised Widget**:
A purpose-built presentation for a media type or workflow that generic configuration cannot express well, such as Flashcards, Repo Status, Word Count or Video Spot.
_Avoid_: Special widget

**Generic Widget**:
A Chart, Gallery, Query List or Embed that reads a versioned data contract and gains character through configuration rather than new UI code.
_Avoid_: Generic panel

**Data Contract**:
The versioned shape a generic Widget expects from the source it is pointed at. Plugins write it, Widgets read it, and neither ships UI code to the other.
_Avoid_: Schema, format, API, spec

**Pin**:
A Note kept open across every Realm switch. Global, never per-Realm; at most three.
_Avoid_: Favourite, bookmark, starred

**Note Lock**:
A per-Note switch that makes the editor read-only, so a finished Note is not changed by a stray keystroke. It is the editor's guard only: the Service and other Widgets (Task Pool, Capture, Yesterday's Review, Card Review) still write to a locked Note, and the editor reloads what they write. It is kept in the view state, never in the Note's frontmatter, so the vault carries no app state. Not the Lock Passphrase.
_Avoid_: Freeze, protect, read-only mode

One Realm's entry in the tab bar that switches between them. Selecting it shows that Realm's Notes.
_Avoid_: Board, workspace switcher, section


### Work

**Task**:
A top-level unchecked checklist line in a Note. Available work when it sits in an ordinary Note; committed work once it is in a Daily Note. A Task is not a Subtask.
_Avoid_: Todo, item, quest

**Subtask**:
A nested checklist line inside a Task line. It has its own block ID, participates in parent completion, and is flattened at the third nesting level.
_Avoid_: Child task, child item

**Repeating Task**:
A Task whose line carries a Recurrence rule (`@daily`, `@mon`, `@every2weeks`, ...), which stays in the Task Pool after being committed. It is still linked to its Daily Note copy and can be completed. Supersedes the `#daily`/`#weekly` tags of ADR-0028; see ADR-0037.
_Avoid_: Recurring task, habit, routine

**Planned day**:
The local date a one-off Task is meant to happen on, written as an `@YYYY-MM-DD` token in its line. It is a plan, not a deadline and not a commitment: committing the Task to a Daily Note is the day it actually happens, and the Daily copy drops the token. A Task with no Planned day is unscheduled.
_Avoid_: Due date, deadline, scheduled date

**Recurrence rule**:
The `@` tokens at the end of a Task line that make it repeat: `@daily`, `@weekly`, `@monthly`, `@mon`..`@sun` (several allowed), `@every<N>days|weeks|months`, with an optional `@until<YYYY-MM-DD>`. The shared parser in `packages/shared/src/recurrence.ts` is the only reader of it. Replaces the `#daily`/`#weekly %%days:...%%` tags of ADR-0028.
_Avoid_: Repeat tag, schedule, cron

**Anchor**:
The date a Recurrence rule counts from. It is the rule's own `@YYYY-MM-DD` token, or, when the line has none, the date of the first Daily Note the Task was committed to. `@weekly`, `@monthly` and `@every...` mean nothing without one; `@daily` and weekday rules do not need one.
_Avoid_: Start date, base date

**Schedule block**:
A time of day with an optional length on a Task line (`@0930+45m`, `09:30+1h30m`), which places the Task on the calendar day grid as a block. Without a time a Task is an all-day item.
_Avoid_: Event, appointment, time slot

**Carry-over**:
Yesterday's uncompleted Tasks offered in Yesterday's Review for re-commitment. Never automatic.
_Avoid_: Rollover, backlog, inherited

**Reminder**:
A notification scheduled by a 24-hour local time at the start of a Task line in today's Daily Note, written `14:30` or `@1430`. It fires once; if the Service was down at that time, it fires late the same day, marked as missed. A completed Task never fires.
_Avoid_: Alarm, notification, alert

**Notice**:
What the Service tells the user unasked: a Reminder firing, or a Dungeon ending on its own. It shows as a toast in every open app tab and as a browser notification in exactly one browser, the one used most recently. While the user is looking at an app tab, the toast alone is enough.
_Avoid_: Alert, push, message

**Capture**:
Text or an image saved from any browser tab into the Inbox. Text becomes an Inbox entry; an image is saved to `Core/attachments/` and embedded in an Inbox entry with its page title and URL. Triage moves the entry, and any image, into a Realm. Capture is Stage 3, not Stage 1 task capture.
_Avoid_: Clip, snip, save

**Quick-capture**:
A line of text typed into the extension's side panel and appended to the Inbox. It is the side panel's only free-text input; it is not Capture, which starts from content on a page.
_Avoid_: Quick-add, jot, Capture

**Attachment**:
An image stored in a Realm's `attachments/` folder, recompressed and named by the hash of its contents.
_Avoid_: Asset, media, upload, file

### Study

**Card**:
A line in an ordinary Note written as `front :: back`, `front ::: back` (both directions) or with one or more `{{c1::answer}}` clozes, which the Flashcards widget asks back. One line can make several Cards, one per direction or cloze number. A Q/A Card made with the editor's Card button is stored as a footnote definition, `[^c1]: question :: answer`, in the note's footnotes area, with a `[^c1]` marker in the text it came from; the marker's line is where "open in note" lands. Cards are Realm-scoped. See ADR-0034 and its amendment.

A Card's front and back show `$inline$` and `$$display$$` math with KaTeX, and chemistry through its mhchem extension: `$\ce{H2O}$`, `$\ce{2H2 + O2 -> 2H2O}$`, `$\ce{Fe^{3+}}$`, `$\ce{CO2 + H2O <=> H2CO3}$`. Chemistry is only ever inside math delimiters; the same syntax renders in the editor and in tables.
_Avoid_: Flashcard (the widget's name), note card, deck item, question

**Review**:
One answer to one Card, graded again, hard, good or easy. Its grade and time are appended to the Review Log.
_Avoid_: Rep, attempt, study

**Review Log**:
The dated Note `Core/Reviews/YYYY-MM-DD.md`, one line per Review with a wiki link to the Card's line. It is the only durable record of Reviews; every Card's schedule is rebuilt from it.
_Avoid_: History, review history, revlog (Anki's table, read only on import)

**Layout**:
A Realm's widgets in order, with each one's span, default open state and options, held in the `widgets:` block of its `.realm.md` and edited in Settings → Realms. Whether a widget is collapsed right now is view state, not Layout.
_Avoid_: Dashboard, arrangement, workspace

### Focus

**Preset**:
A named, reusable blocking configuration owned by the user in `Core/Presets.md`, not by a Realm. A Realm surfaces and selects Presets. It contains allowlist, blocklist, hard/soft classification, confirmation phrase and a suggested duration; the Dungeon owns the actual duration.
_Avoid_: Profile, mode, config

**Always-Blocked List**:
The user's sites and categories that are blocked at all times, in or out of a Dungeon, held in `Core/Blocklist.md`. No Preset or Realm allowlist can reopen them. Adding takes effect at once; removing needs the Lock Passphrase and waits 24 hours as a Pending Removal.
_Avoid_: Global blocklist, default blocklist, blacklist

**Lock Passphrase**:
The secret that authorises a Pending Removal from the Always-Blocked List, set by the user or by a person they trust. Distinct from a Preset's phrase, which the user types to Override during a Dungeon.
_Avoid_: Password, PIN, phrase

**Pending Removal**:
A site or category taken off the Always-Blocked List that is still enforced until its 24-hour delay ends. It can be cancelled.
_Avoid_: Unblock, cooldown

**Protection Gap**:
A period the Service could detect when blocking was not in force, such as no extension heartbeat while the Service ran, or Incognito without extension access.
_Avoid_: Downtime, bypass, outage

**Dungeon**:
A focus run of a chosen duration, with an optional Preset, belonging to one Realm chosen before it starts. Switching Realm Tab during the run does not change its Realm or its rules. Blocking is enforced by the extension when a Preset is active.
_Avoid_: Focus mode, deep work mode, lockdown

**Session**:
A delimited Markdown record of one Dungeon run in `Core/Sessions/YYYY-MM-DD.md`: start, end, focus minutes, Realm, Preset, interruption count and override count. Aggregates only; the Tab Log is not part of it.
_Avoid_: Sitting, block, work period

**Interruption**:
Time within a Session that the user declares they were not working, by pausing the run. Distinct from a scheduled break.
_Avoid_: Distraction, break

**Override**:
A deliberate bypass during a Session: passing a Soft Block, or ending the Dungeon early. Each requires typing the Preset's phrase and is counted in the Session.
_Avoid_: Unblock, skip, bypass

**Hard Block**:
A site that cannot load during a Session. It has no Override; the only way to it is ending the Dungeon early.
_Avoid_: Blacklist, ban

**Soft Block**:
A site that interrupts with a challenge the user can pass, by typing the Preset's phrase, to continue. A pass opens that site for 10 minutes and counts as one Override.
_Avoid_: Warning, greylist

**Tab Log**:
The record of sites visited during one Session, kept in SQLite, never in the Vault, and never committed.
_Avoid_: History, browsing log

### Progress

**Garden**:
A Realm's heatmap grid, one cell per day, filled by Tasks completed or by focus minutes when toggled.
_Avoid_: Forest, grid, contribution graph, heatmap

**Streak**:
Consecutive days of qualifying activity in one Realm. Streaks are always per Realm, never global.
_Avoid_: Chain, run

**Analytics**:
Focus minutes as the time spine, with session counts, interruptions, blocked attempts and completed tasks as texture.
_Avoid_: Score, quality score, metrics dashboard

**Yesterday's Review**:
A Stage 1, Steward-free widget that lists yesterday's unchecked lines with complete, defer, carry and remove actions. It excludes repeating lines (any Recurrence rule).
_Avoid_: Morning brief, review summary

**Repeating Task**:
A task whose source line carries a Recurrence rule in the `@` grammar (ADR-0037): `@daily`, `@mon @wed`, `@weekly`, `@monthly`, `@every2weeks`. The rule travels with the line. "Committed today" is derived (a copy with this block id exists in today's local Daily Note), so it resets at local midnight with no stored state. The pool never hides a repeating task: non-due ones are dimmed with "next: Wed".
_Avoid_: Recurring task, scheduled task

**Trash**:
A machine-local holding area in the cache directory (`<cache>/trash/<yyyymmddThhmmss>-<slug>/`) where deleted notes, folders, and inbox blocks go before being sent to the OS trash after 15 days (configurable). Each entry has a `manifest.json` with `originalPath`, `deletedAt`, `kind`, and `noteId`. Restore returns to `originalPath` or a unique name. The Service never silently hard-deletes; failed OS-trash attempts are retried.
_Avoid_: Recycle bin, deleted items

**Reviewed (Inbox)**:
An inbox item that has been marked with `%%reviewed:YYYY-MM-DDTHH:mm%%` (local time) via the Keep action. Reviewed items drop out of the inbox after 24 hours (to the trash, kind inbox-block) and are not counted in the explorer badge. The sweep runs on startup, on the 30s poll, and on `GET /api/inbox`.
_Avoid_: Processed, archived, done

**Nested vault**:
A vault whose directory sits inside another Git repository. Detected by comparing `git rev-parse --show-toplevel` to the realpath'd vault path. Reported as `nestedIn` with the parent's toplevel; the parent is never touched. The nested vault needs its own `git init` (with explicit consent) and its own private remote.
_Avoid_: Submodule, repo in repo

### People and agents

**Steward**:
The AI persona that reads the user's Notes, goals and repositories, briefs each morning, reviews each evening and pushes toward goals. It is an assistant with app-driven retrieval, not an agent. Always aware of the current Realm.
_Avoid_: GM, AI, assistant, coach, agent, bot, Operations Partner, Warden

**Accountability Partner**:
A person who receives a daily summary of the user's Realms worked, focus minutes and completion percentage. A human, never the AI.
_Avoid_: Watcher, buddy, friend

**Check-in**:
The daily summary the app generates for an Accountability Partner, which the user copies and sends themselves. Distinct from the Steward's evening **review**, which is for the user alone.
_Avoid_: Report, standup, update, digest

**Account**:
Optional sign-in, buying exactly three things — billing identity, hosted storage, and a managed inference quota. The app is fully usable without one, forever.
_Avoid_: Login, profile (means `Core/Profile.md`), user, subscription

**Bound Repo**:
A code repository a Realm reports on, identified by a remote URL and a local path. Ascend reads its state; the user codes elsewhere.
_Avoid_: Project, linked repo

**Plugin**:
A user-authored script the app runs on a trigger, declared in `plugins.json`. It produces Markdown or other data a Widget reads — never interface code the app executes.
_Avoid_: Extension (means the browser limb), integration, script

**Bound Source**:
Anything outside the Vault that a Realm reports on — a Bound Repo, a Plugin's output, or a feed. Work shared with other people enters this way; Ascend is single-user and the Vault has one writer.
_Avoid_: Integration, connection, sync

**Video Spot**:
A specialised Stage 5 Widget showing one YouTube video at a time from a fixed URL, channel or playlist, advancing on a configured frequency. The Service writes `<Realm>/data/video-spot.md`; the data contract is `spot-v1`.
_Avoid_: Video feed, video list
