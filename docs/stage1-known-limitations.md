# Stage 1 known limitations

What Stage 1 ships without, or ships with a known rough edge. Each entry says what, why, and what
would close it. Anything the dogfood checklist cannot tick belongs here too.

Everything in HANDOFF §9 (Dungeon, extension, blocking, Reminders, capture, signature widgets, the
Steward, plugins, accounts) is out of Stage 1 by design and is not repeated here.

## Not verified in a real browser

The T4, T6, T7 and T8 work was built and unit-tested under happy-dom only. Until the dogfood pass
runs, treat these as unproven:

- The live-preview rebuild. T7 found that the view plugin returned decorations from `update()`,
  which CodeMirror ignores, so checkboxes, hidden marks and link widgets were not drawn at all. It
  now uses a `StateField`. The checkbox-ticks-and-saves path (HANDOFF trap 13) must be re-checked.
- The frontmatter strip's click-through into raw YAML.
- Focus-ring contrast on chrome and on paper.
- The layout below 1180px. An inline `gridTemplateColumns` in `App.tsx` overrides the narrow
  media queries.

## Behaviour decisions awaiting the owner

- **Repeating Daily copies do not write back.** Completing a `#daily`/`#weekly` task's Daily copy
  ticks every copy with that id in that Daily Note, but not the source. Writing back would retire
  the source after one day. This departs from ADR-0008's "completion still writes back", and needs
  an ADR amendment or a reversal.
- **Two property surfaces.** The `<Properties>` panel with tag editing sits above the editor, and
  the in-editor frontmatter strip (T8) duplicates it. One of them should go.
- **`Mod+1..9` may never reach the page.** Browsers keep `Ctrl+1..9` for switching tabs. If so,
  pick another chord in `packages/app/src/shortcuts.ts`.
- **HANDOFF §7, "Still open after T12":** the acceptance bar, the dead Settings gear (R-9), and the
  UI-design §7 questions (hiding empty `Sessions/`, persisting the sidebar state, Realm renumbering).

## Inbox and triage

- Restoring a dropped inbox item from the trash creates a new note next to the inbox (for example
  `Core/Inbox (1).md`). It does not put the line back into `Inbox.md`.
- Triaging while `Core/Inbox.md` is open with unsaved edits can resurrect triaged items when the
  editor saves. Only the focus rescan guards against this, as with any outside edit.
- ADR-0025's one-key-per-item triage flow is not built. Filing takes a click to open the picker
  and Enter to confirm.

## Protocol and auth

- The app still talks HTTP. The WebSocket (`/api/ws`, T9) is built, tested and proxied in dev, but
  no app code opens it yet. The extension in Stage 2 is its first real client.
- `native-host.ts` still hands the extension the long-lived CLI token. In Stage 2 it should mint a
  one-time token through `POST /api/handshake/token` instead.
- Git commits made through `/api/git/*` do not push `git.state.changed` at once. The event arrives
  on the next 30-second poll.
- Auth is stricter than before T10. A request carrying an `Origin` that is not on the allowlist is
  refused on every route, even with a valid token or cookie.
- Errors from shared operations now carry a `code`. The open-subtasks 409 changed from `error` to
  `open_subtasks`.

## Vault and Service

- `frontmatter.ts` is a YAML subset. It has no anchors and no multi-line scalars.
- A hard kill leaves `service.lock` behind. The next start detects the dead pid and recovers.
- Git sync assumes one machine (ADR-0014). On conflict it halts and asks; it never resolves on
  its own.
