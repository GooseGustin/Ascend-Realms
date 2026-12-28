# Ascend Realms user guide

This guide takes you from a fresh install to your first Dungeon. It describes what the app does
today. Anything that is planned but not built is marked **Not yet built** so you do not go looking
for it. The words used here (Realm, Dungeon, Preset, Task, Steward) are the ones in
[`CONTEXT.md`](../CONTEXT.md). "Domain" in this guide only ever means a website hostname.

If you have not installed Ascend Realms yet, start with [`install.md`](./install.md).

## What Ascend Realms is

Ascend Realms is a local-first workspace for focused work. Your notes are plain Markdown files in a
folder you own, called the vault. A background program called the Service reads that folder and
serves the app to a browser tab. Nothing needs an account, and the files stay readable in Obsidian or
any other editor.

The work is organised into **Realms**. A Realm is an area of work, such as Coding, Studying or
Writing. Each Realm has its own folder in the vault, its own look, its own widgets and its own
Presets. Switching Realm changes the whole interface on purpose, so that the screen helps you step
into that kind of work.

## First run

### Install and choose a vault

Run the one-line installer for your system from [`install.md`](./install.md). It runs
`ascend install`, which chooses the vault in this order:

1. the path you gave with `ascend install --vault <path>`;
2. otherwise the vault already saved in your configuration;
3. otherwise it asks "Where should your vault live?" in the terminal, and pressing Enter accepts
   the default, `Documents/Ascend` inside your home folder.

The Service creates the vault folder if it does not exist. Installing never moves or deletes
anything already in a folder you point it at.

When the install finishes it starts the Service and opens the app in your browser.

### The first thing you see

The first start fills a new vault with a `Core` folder. Core is the scope above every Realm. It is
not a Realm itself, but it has a tab of its own, first in the bar. It holds notes about you rather
than about a subject. The first start creates these notes in it:

- `Welcome.md`, a short tour that also explains how to write a Task, including repeats and times.
- `Tasks.md`, `Inbox.md`, `Goals.md`, `Profile.md` and `Schedule.md`.
- `Presets.md`, which holds your Presets.
- `Daily/` and `Sessions/` folders, where Daily Notes and Dungeon records go.

Open `Welcome.md` and tick the checkbox in it to see a Task being completed.

### Opening the app later

The app's address changes every time the Service starts, and a page without a credential is
refused, so there is nothing to bookmark. Run:

```sh
ascend open
```

It asks the running Service for a one-time way in and opens your browser with it. If the Service is
not running it says so, and you run `ascend start` first. Once the tab is open you can pin it in
your browser.

## Realms

### The tab bar

The Realm Tabs run along the top. Core is first, then your Realms in order. Each tab shows the
Realm's name and its number. Press Ctrl+1 to Ctrl+9 (Cmd on macOS) to jump to the Realm with that
number. Some browsers keep those chords for their own tabs, in which case click the tab instead.

### Creating a Realm

1. Click the **+** at the end of the tab bar. A dialog titled "A new Realm" opens.
2. Type a **Name**, for example Coding, Studying or Writing.
3. Optionally fill in **What is it for?** with one line. The Steward is meant to read this first,
   but the Steward is not built yet (see the end of this guide).
4. Click **Create Realm**.

The dialog also has **Copy a folder from this computer**, which imports an existing folder of notes
as a new Realm.

### What a Realm gives you

Each Realm keeps its own view settings and its own widgets in a `.realm.md` file in its folder. The
widgets that exist today are Notes, the Task Widget, the Task Pool, Projects, Yesterday's Review
and a Garden stub. The Garden (a heatmap of progress) is **Not yet built** beyond that stub; it is
planned for Stage 5.

The palette button in the top bar lets you change the current Realm's background and accent colour.

## Notes and Tasks

### Notes

A Note is one Markdown file belonging to one Realm, or to Core. The file explorer on the left shows
the tree. You can create, rename and delete notes there, and open several at once as tabs.

The editor shows Markdown as you type: formatting marks and checkboxes are drawn when your cursor
is elsewhere, and the file on disk stays plain Markdown. The keyboard shortcuts most worth knowing:

| Keys | What it does |
|------|--------------|
| Ctrl+P (Cmd+P) | Switch note: open tabs and recent notes |
| Ctrl+K (Cmd+K) | Open the search panel |
| Ctrl+S (Cmd+S) | Save the open note now |
| Ctrl+J (Cmd+J) | Open the Dungeon panel, ready to start |
| Escape | Close the right-hand panel |

The app also saves as you type. If you change a file in another program, the app notices when you
return to its tab, and the Service also rescans the vault every 30 seconds.

### Tasks

A **Task** is a top-level unchecked checklist line in a Note:

```md
- [ ] Write the report
```

There is no separate Task list to maintain. The Service reads your notes and builds the list from
them. Ticking the checkbox in the editor completes the Task.

You can add details to the end of the line with `@` words. `Welcome.md` explains these in full. In
short:

- `@2026-12-28` is the **planned day**, the day you mean to do it. It is a plan, not a deadline.
- `09:30+45m` or `@0930+45m` gives a time and a length, which places the Task on the calendar.
- `@daily`, `@mon @wed @fri`, `@weekly`, `@monthly` and `@every2weeks` make a Repeating Task. The
  weekly, monthly and every-N rules need a start date as well.
- `@until2026-12-31` ends a repeat.
- A time written as `14:30` at the start of a Task line in today's Daily Note is a **Reminder**.
  It fires once as a Notice.

### The Task Widget and the Task Pool

Two widgets work on Tasks:

- The **Task Widget** is where you capture a Task. Type into the field, which reads "Capture a
  task…", and press Enter. Plain words such as `tomorrow` or `every other tuesday` are turned into
  `@` words before the line is saved. New Tasks go to `<Realm>/Tasks.md` by default.
- The **Task Pool** lists the unchecked Tasks across the current Realm's ordinary Notes. It has
  no input of its own. Each row can be completed, deleted, given a repeat or planned day, and
  committed.

### Committing to today

**→ Commit** on a Task in the Pool copies it into today's Daily Note, `Core/Daily/YYYY-MM-DD.md`.
The Pool holds work that is available. A Task in the Daily Note is work you have committed to for
that day. Completing either copy completes the Task.

**Yesterday's Review** lists yesterday's unchecked lines with the actions complete, defer, carry and
remove. Carry-over is never automatic.

### The Inbox

`Core/Inbox.md` is the single Inbox for the whole vault. The Triage panel on the rail (the Inbox
icon) lets you file each entry into a Realm.

## Running a Dungeon

A **Dungeon** is a focus run of a chosen length, belonging to one Realm, with an optional Preset.
The Service keeps the clock, so the countdown stays correct when the tab is in the background.

### Presets

A **Preset** is a named set of blocking rules that you own. Presets live in `Core/Presets.md`, not
inside a Realm, and a Realm chooses which ones to offer. A Preset holds:

- a list of **Hard Blocks**, sites that cannot load during the run;
- a list of **Soft Blocks**, sites that stop you with a challenge you can pass;
- an allowlist of sites that stay open;
- a **phrase** you must type to pass a Soft Block or end the run early;
- a suggested duration.

A new vault starts with one Preset, **Deep**: 50 minutes, with facebook.com, instagram.com and
pinterest.com as Hard Blocks, and reddit.com and x.com as Soft Blocks. Click the gear in the top
bar to open Focus settings, where you create and edit Presets and the Always-Blocked List.

### Starting a Dungeon

1. Click the **Dungeon** button on the rail (the timer icon) or press Ctrl+J (Cmd+J). The panel
   opens with focus on Start.
2. Choose the **Realm** the run belongs to.
3. Choose a **Preset**, or **No Preset** to time the run without blocking.
4. Set the **Duration** in minutes, with the minus and plus buttons moving it five minutes at a
   time.
5. Click **Start**.

Switching Realm Tab during the run does not change its Realm or its rules.

### During the run

The panel shows a countdown, the time the run ends and the focus minutes so far. You can:

- **Pause** and **Resume**. Each pause counts as an Interruption.
- **+5m** to extend the run.
- **−5m** or **End early**. These count as an Override. If the Preset has a phrase you must type it
  in full, and pasting is disabled on purpose.

If you run the Dungeon with the extension connected, site blocking is enforced in that browser (see
below). Without the extension the Dungeon only times the run and records it; the panel says so.

### When it ends

The panel shows a summary with the focus minutes, Interruptions, Overrides and blocked attempts. The
Session is written to `Core/Sessions/YYYY-MM-DD.md` when the run ends. When a Dungeon ends on its
own you also get a Notice: a toast in the app tab and, if the extension is installed, a browser
notification.

## The extension

The browser extension is how blocking reaches your browser. It does four things: enforces site
blocking during a Dungeon, adds right-click Capture to the Inbox, shows Reminders and "Dungeon ended"
notices as browser notifications, and hosts a side panel. It works in Chrome and Edge, needs no
account, and talks only to the Service on your own computer.

### Installing it

The extension is a Stage 2 feature and is still being prepared for a store listing, so for now you
load it by hand:

1. In a checkout of the repository, run `bun run --cwd packages/extension build`. This writes
   `packages/extension/dist`.
2. Run `ascend native-host` to register (or re-register) the native messaging host. The installer
   already did this, and re-running it is safe.
3. Open `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose
   **Load unpacked** and pick `packages/extension/dist`.
4. Check that the extension's ID is `embmnmbijmnpmfnkjoiejfocimebhocn`. The native host only allows
   that ID.

Install it in every browser you use. Blocking applies only in a browser that has the extension, so
a browser without it is a way around a Dungeon.

### The "Extension connected" indicator

The top bar of the app shows a small puzzle icon with a status line. When the extension has reached
the Service it reads "Extension connected: Chrome" (or "Chrome, Edge" when both are connected). When
none has, it reads "No extension connected", and hovering it says to install the extension in Chrome
or Edge. The indicator refreshes every 15 seconds and when you return to the tab.

If it stays on "No extension connected", make sure the Service is running (`ascend status`) and
run `ascend native-host`, then reload the extension.

### Capture and the side panel

Right-click selected text, a link or an image on any page and choose **Send selection to Ascend
Inbox**, **Send link to Ascend Inbox** or **Send image to Ascend Inbox**. The entry lands in
`Core/Inbox.md`.

Click the Ascend Realms icon in the browser toolbar to open the side panel beside any tab. If you
cannot see the icon, pin it from the browser's Extensions menu. The panel shows the Dungeon timer,
today's Tasks with a **+ Add Task** field, a quick-capture box that saves to the Inbox, and a plain
text area for notes.

## What the Service does in the background

The Service is a small program that runs on your computer. It:

- holds all the app's state and serves the app on `127.0.0.1`, your own machine only, on a random
  port, so no other computer can reach it;
- reads your vault into a cache so Tasks, search and links are fast. The cache is in
  `<vault>/.ascend/` and can be deleted and rebuilt, because your notes are the only source of
  truth;
- rescans the vault every 30 seconds for changes made outside the app;
- keeps the Dungeon clock and fires Reminders;
- tells the extension which sites to block;
- keeps your vault under git. Commits are local, and a remote is optional. If it cannot merge
  cleanly it stops and asks you, and never resolves a conflict on its own.

The installer registers it to start at login, so it is running before you open a browser. It has no
tray icon. Its state shows in the app tab (a small dot that is lit when the Service is reachable)
and in extension notifications. Its configuration and logs live in your operating system's
application-data folder under `ascend` (on Windows `%APPDATA%\ascend`), never in the vault.

## Common `ascend` commands

| Command | What it does |
|---------|--------------|
| `ascend open` | Open the app in your browser. Use this every time, since the address changes. |
| `ascend status` | Print whether the Service is running, as JSON. |
| `ascend start` | Start the Service in the background. |
| `ascend stop` | Stop the Service. |
| `ascend --vault <path>` | Use or create a vault and run the Service in the foreground. |
| `ascend install` | Choose a vault, register the native host and start-at-login, start the Service and open the app. Safe to repeat. |
| `ascend uninstall` | Undo install and remove the binary. Your vault is never touched. |
| `ascend update` | Fetch and install the latest release. `ascend update --check` only reports. Nothing runs this for you. |
| `ascend native-host` | Register or re-register the extension's native host. |
| `ascend config get <key>` | Read one configuration value. |
| `ascend config set <key> <value>` | Write one configuration value. |
| `ascend --version` | Print the version. |
| `ascend --help` | Show the command list. |

## Not yet built

These are in the design but are not usable today. Do not expect them in the app.

- **The Steward**, the AI partner. The panel on the rail is labelled "Stage 6" and only explains
  that it arrives later. No Steward is running, and nothing you write is sent to an AI.
- **The Garden, Streaks and Analytics.** Only a Garden stub exists (Stage 5).
- **Repository status** for Coding Realms (Stage 4).
- **Signature widgets** such as Video Spot, and Plugins (Stages 5 and 7).
- **The Accountability Partner Check-in** and accounts (Stages 7 and 8). No account is ever
  required.
- **A store listing for the extension.** Until it is published you load the extension unpacked.
- **The Steward-driven morning brief and evening review.**

For what is deliberately outside the current stage, see [`HANDOFF.md`](../HANDOFF.md) section 9 and
[`stage1-known-limitations.md`](./stage1-known-limitations.md).
