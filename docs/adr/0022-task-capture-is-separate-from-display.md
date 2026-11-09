# Task capture is separate from task display

## Status

Accepted. Session 2 initially left the project destination ambiguous; the Stage 1 review resolved it as Reading B below.

## Decision

The Task Pool is read-and-act only. It has no input and never creates a task. The Task Widget is the primary capture surface, and it writes to exactly one destination:

1. the current Realm's `Tasks.md` (default);
2. another Realm's `Tasks.md`; or
3. a project index at `<Realm>/Projects/<Name>/index.md` under `## Tasks`.

It never writes both a Realm task row and a project mirror row. This is the simpler Reading B model. The Pool already indexes every unchecked task line in every ordinary Realm note, so a project task is visible without a mirror copy.

A deliberately small Pool quick-input is included at Stage 1 as a fallback. It always writes to the current Realm's `Tasks.md`, has no destination picker, and is the only other task-capture surface.

## Task Widget behavior

- Universal widget, present in every Realm by default.
- Name field, destination picker and submit action.
- No completion, removal or editing controls.
- Remembers the last destination for the current session.
- Globally reachable through a Ctrl/Cmd+K-style overlay with the name field focused.
- Writes a top-level task line with a generated block ID when the destination is a note.

## Display and action behavior

The Task Pool indexes unchecked task lines from ordinary Realm notes, excluding Daily Notes, Sessions and dotfile notes. It groups by note or project, expands nested lines, and offers:

- **Commit** — copy the task into today's Daily Note using the same block ID.
- **Complete** — flip the task and its daily counterpart.
- **Remove** — delete the source line permanently.

A parent task with unchecked children cannot be committed. Its children are committed or the parent is completed first. The pool shows top-level lines by default and offers a flat nested-line view.

## Why

Separating capture from review keeps the Pool a clean inventory of available work. Writing to one destination avoids mirror-line deduplication, orphaned copies and a second source of truth. The quick-input fallback preserves the two-keystroke habit for the common current-Realm case without reintroducing a second destination model.

## Consequences

- `Tasks.md` is the Realm task home note, not the web-Capture destination.
- `Inbox.md` remains the destination for browser Captures.
- Project tasks are found by their containing folder and remain visible in the Pool.
- A future chronological capture-log widget can query task metadata or file modification time; it does not need a second physical write.
- ADR-0008's block-ID copy remains the mechanism between a source task and its Daily Note copy.
