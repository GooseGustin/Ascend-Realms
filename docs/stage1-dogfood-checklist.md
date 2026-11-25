# Stage 1 dogfood checklist

The PRD §9 acceptance list and the HANDOFF §10 exit gate, as steps a human runs by hand against a
**real** vault, in a real browser. The automated loop (`packages/service/tests/e2e.test.ts`)
proves the Service; this proves the product. Tick each box, or record why not in
`stage1-known-limitations.md`.

Run with `bun run dev`, open http://127.0.0.1:5173, and keep a terminal on the Service output.

## 1. First run reaches a usable workspace

- [ ] Point Ascend at an empty folder (`bun run ascend -- --vault <path>`). The tab opens on Core
      with `Welcome.md`, `Inbox.md`, `Tasks.md`, `Daily/` and no error.
- [ ] Point it at a folder of existing Markdown. Root notes move into `Core/`; nothing is lost or
      overwritten (compare file count and a few contents before and after).
- [ ] Restart the Service. `Goals.md`, `Profile.md`, `Presets.md` and every `Tasks.md` keep your
      edits — bootstrap must not reseed (HANDOFF trap 1).
- [ ] The git consent prompt appears once. Accept it, and `/api/status` reports a real git state.

## 2. Realms and Projects

- [ ] Create a Realm with the New Realm modal. It gets its own colour, number and folder with
      `.realm.md`, `Tasks.md` and `Projects/`.
- [ ] Switch Realm with the tabs and with `Ctrl+1..9`. The wash, accent and widgets change.
- [ ] Create a Project. Its `index.md` exists, and the Projects widget shows its task count.
- [ ] Add a task to the project. The count changes.

## 3. Notes: create, edit, search, link

- [ ] Create a note and a folder from the explorer with no browser dialog.
- [ ] Edit, save with `Ctrl+S`, reload the tab. The edit is there.
- [ ] A note with frontmatter shows a properties strip off-cursor and raw YAML on-cursor.
- [ ] `Ctrl+K` search finds the note by a word in its body.
- [ ] Link two notes with `[[...]]`. Backlinks show on the target.
- [ ] Reference a block with `[[note#^id]]`. It resolves.
- [ ] Rename and move a note. Links to it are rewritten; nothing points nowhere.
- [ ] Delete a note. It goes to trash and can be restored.

## 4. Tasks: add, commit, complete

- [ ] Add a task with the Task Widget into this Realm, another Realm, and a project.
- [ ] Commit a task to today's Daily Note. It appears there with a block id; the source line
      gains the same id.
- [ ] Tick it in the Daily Note editor. The source line ticks too — open both files on disk.
- [ ] Tick a parent: all children tick. Untick one child: the parent reopens.
- [ ] Try to commit a parent with open children. It is refused with a message, not silently.
- [ ] Commit a `#daily` task. It stays in the pool with a badge.
- [ ] Ticking a checkbox saves at once, with no Save press (trap 13).

## 5. Yesterday's Review and the Inbox

- [ ] Leave a committed task open overnight (or edit a past Daily Note). The next day, Yesterday's
      Review offers done, carry, defer and drop, and each does what it says on disk.
- [ ] Carry the same task twice. `%%carried:2%%` shows as a ×2 badge.
- [ ] Add lines to `Core/Inbox.md`. Triage files one into a Realm, keeps one and drops one. The
      inbox count updates, and no line is lost or doubled.

## 6. Offline, restart, and the vault outside Ascend

- [ ] Disconnect the network. Everything above still works; no account is ever asked for.
- [ ] Stop the Service with the tab open (`bun run stop`), start it again. The tab recovers
      without losing the open note or your place (trap 8).
- [ ] Kill the Service hard. The next start recovers the stale lock.
- [ ] Open the vault in Obsidian. Notes, links, frontmatter and tasks read correctly; nothing is
      app-only.
- [ ] `git log` in the vault shows timed commits. A forced conflict halts auto-commit and says so.

## 7. Keyboard and accessibility

- [ ] Reach explorer, widgets and panel with Tab alone; focus is visible on chrome and on paper.
- [ ] `Ctrl+P` switches notes; `Escape` closes the Right Panel; arrow keys move in the tree.
- [ ] A failing request (stop the Service mid-edit) shows an in-app message, not a blank widget.

## 8. The bar

- [ ] Used as the daily driver for a week without opening `ascend-v3`. *(Bar not yet confirmed
      by the owner — see HANDOFF §7, "Still open after T12".)*
