# The side panel follows the active Realm, and the Service sets its limits

## Status

Accepted, 2026-12-23.

## Decision

**The side panel is a notes companion for one Realm.** It shows the Realm in front in the app, with no
Realm switcher. The Service decides which Realm that is, from the view state it already keeps in
`meta` (`/api/view-state`); the panel never names a Realm, and any Realm a request carries is ignored.
Stuff for other Realms goes to the single `Inbox.md` for triage, or the user switches Realm in the full
app.

- **Layout.** A one-line header holds the Realm label and the Dungeon timer (idle: a Start button that
  opens the Realm's Presets and quick-start; running: the countdown, which expands to Pause, Resume and
  End early). A picker row names the open note and offers search and "+ New note". The editor fills the
  rest. A bottom dock opens two sheets over it: **Today** (the Realm's Tasks, a plain "+N in other
  Realms" line, and "+ Add Task") and **Inbox** (one field).
- **The panel is off on every Ascend app tab**, the Service-port tab and the dev server on `:5173`.
  The app already has its own sidebar, and a panel beside it squeezes the Realm bar.
- **The panel takes the Realm's `--wash`/`--bg`, `--accent` and font** from `panel.context`, derives
  the rest through `color-mix` as the app does, and uses a smaller type scale. Without a Realm or a
  Service it shows a neutral palette.
- **The editor is a plain `<textarea>`.** It shows Markdown source, with no live preview, and autosaves
  about 800 ms after typing stops, always with a `baseVersion`. CodeMirror stays out of the panel because
  it would make Web Store review heavier; that, not the idea of editing, was the reason for the old
  rule "never the editor".
- **The Service enforces the limits, not the panel.** The panel-only commands `panel.note.list`,
  `panel.note.search`, `panel.note.read`, `panel.note.save` and `panel.note.create`, plus `panel.folder.list` (the Realm's folders for "+ New note", empty ones included), answer only the
  extension's socket. Each keeps the path inside the active Realm (after `resolveVaultNote`, so symlinks
  and `..` fail), refuses Private notes (`steward: never`, or the vault's private `.gitignore` block)
  with the same error as a path outside the Realm, and requires a `baseVersion` to save. The app's own
  `note.read` and `note.save` are unchanged. One exception: today's Daily Note, which lives under
  `Core/`, is allowed whichever Realm is in front, so the default note always opens.
- **Editing is safe against a second writer.** A refused save shows "Changed elsewhere: Reload / Keep
  mine", and Keep mine saves through the same version check. An untouched panel refreshes on
  `index.changed` and never overwrites unsaved text. Offline, the text is held in memory and flushed on
  reconnect, with a "Not saved yet" strip while it waits.
- **A Realm change never drops unsaved text.** The panel first flushes a pending save, still through
  `baseVersion`. The Service already limits writes to the new Realm, so a refused, conflicting or
  offline save is rescued instead: the text goes to the Inbox as a text capture that names the note
  (through the outbox, so it survives the Service being away), and a strip says so. If even that fails,
  the editor keeps the text and the strip says to copy it.

## Why

- The user wants the notes to be the main focus beside any tab, and wants the panel to stay within one
  Realm, which is the product's premise: a Realm primes one mental context.
- One source of truth for the active Realm keeps the panel and the app from disagreeing, and keeps the
  extension, which is the least trusted client, from choosing its own scope.
- Enforcing the limits in the Service means a panel bug or a hostile page cannot read or write outside
  the Realm. A check that has to be switched on per caller is easy to forget; a command that only the
  extension can call, and that always applies the limits, is not.

## Considered Options

- **A Realm switcher in the panel** — rejected: it brings back cross-Realm browsing, which the full app
  already does, and it gives the extension a way to choose its scope.
- **CodeMirror in the panel** — rejected: Web Store review weight and bundle size, for an editor the
  user does not need beside a browser tab.
- **Reusing `note.read` and `note.save` with a per-caller switch** — rejected: see above.
- **Panel on the app tab as well** — rejected: the app has its own sidebar, and the panel squeezes the
  Realm bar.
