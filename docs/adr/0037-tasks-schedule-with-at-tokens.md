# Tasks are scheduled with `@` tokens, and the old repeat tags are migrated

A Task line carries its schedule in a run of `@` tokens at the end of its text: a Planned day (`@2026-03-02`), a Recurrence rule (`@daily`, `@mon @wed`, `@every2weeks`) and an end (`@until2026-12-31`). A leading `@0930+45m` or `09:30+45m` is a Schedule block. One parser in `packages/shared/src/recurrence.ts` reads all of it. This supersedes [ADR-0028](0028-repeating-tasks-carry-their-weekdays-inline.md), and a one-time migration rewrites the old `#daily` and `#weekly %%days:...%%` lines.

## Why

The calendar (spec #145) needs three things from a Task line: the day it is planned for, a rule that can repeat on more than weekdays, and a time with a length. ADR-0028 gave only weekdays, and spelled them with a tag plus a hidden comment. A tag shows up as a pill and in Obsidian's tag pane, so `#daily` made a scheduling fact look like a topic. Planned day, repetition and time of day are one family and should read as one: every token starts with `@`, and the line stays plain Markdown that Obsidian and Claude Code can read.

## Decision

**Grammar.** Tokens are case-insensitive whole words.

- `@mon` ... `@sun` (several allowed), `@daily`, `@weekly`, `@monthly`, `@every<N>days|weeks|months`: the Recurrence rule.
- `@YYYY-MM-DD`: the Planned day of a one-off Task, or the Anchor of a repeat.
- `@until<YYYY-MM-DD>`: the last day a repeat occurs, inclusive.
- A leading `@HHMM` or `HH:MM`, optionally `+45m`, `+1h` or `+1h30m`: the Schedule block.

The recurrence, date and `@until` tokens form a run at the end of the text, in any order. A word that is not a token (`@bob`) ends the run and stays text. Render order is time, body, recurrence, `@date`, `@until`, then `%%carried:N%%`, then `^id`. Writes go through parse, change, render, so the order never drifts.

**A Task date is a plan.** `@YYYY-MM-DD` on a one-off Task means "I mean to do this on that day". It is not a deadline and it does not commit the Task. Committing to a Daily Note is the day it actually happens, so the Daily copy drops the planned `@date` and keeps the recurrence and `@until` tokens.

**The Anchor.** A repeat counts from its own `@YYYY-MM-DD`, or, when it has none, from the date of the first Daily Note it was committed to. `@weekly`, `@monthly` and `@every...` need an Anchor; `@daily` and weekday rules do not.

**Why `#daily` was dropped.** It is a tag, so it competes with real topics in Obsidian's tag pane and in the app's tag pills. It cannot say "every other week", and `%%days:...%%` was a second marker needed to say "Monday and Wednesday". The `@` form says each of these in one word.

**Unchanged from ADR-0028.** The rule belongs to the Task line, not to the note, the Realm or a SQLite table. "Committed today" is derived from a copy of the block id in today's Daily Note, so it resets at local midnight with no stored state. The Task Pool never hides a repeating Task. Yesterday's Review excludes repeating lines.

**What ADR-0028 described that never shipped.** The `PATCH /api/tasks/repeat` route, the hover and focus weekday picker, and the `repeat_kind` and `repeat_days` columns (schema migration 002) are not in the codebase. There is nothing to remove for them. Weekday editing arrives with the calendar, writing through `renderTaskText`.

## Migration

At the first start after upgrade, once per cache, before the first index, the Service converts every open and done checklist line in every Markdown note:

- `#daily` becomes `@daily`.
- `#weekly %%days:mon,wed%%` becomes `@mon @wed`.
- `#weekly` with no marker becomes `@daily`, because ADR-0028 defined a missing marker as every day.

`%%carried:N%%` and `^id` are kept, and the line is rebuilt through the shared renderer, so it comes out canonical (a mid-line tag moves to the end). Prose that merely mentions `#daily`, deferred `[>]` lines and fenced code are not rewritten. Private notes are converted like any other note, since they are the user's own files; `.ascend/`, other hidden folders and the trash are never touched. Files are written atomically under the per-file lock and CRLF files keep their line endings.

The Service records `repeat_rules_migrated` in the `meta` table after the walk, so a user who later types `#daily` on purpose is not rewritten behind their back. A second run is a no-op even without the flag, because converted lines no longer match. The rewrite lands as its own commit, `ascend: migrate repeat rules`, through the existing commit path, whatever the commit-frequency setting is, and only when git is on (a repository with consent granted). When git is off, or refuses, the files stay modified and the next ordinary commit carries them. The commit stages everything dirty in the vault, as every Ascend commit does, so unrelated uncommitted edits ride along.

## Considered Options

**Keep both forms** (`#daily` and `@daily`): rejected. Two spellings of one rule double the parser, the editor highlighting and the docs, and the old one keeps the tag-pill problem.

**Migrate lazily** (rewrite a line when the user next edits it): rejected. Until a line is touched it would mean nothing, and the reader would need the old grammar forever. A visible repeating Task would silently stop repeating after upgrade.

**Keep `%%days:...%%`** and add only dates and times: rejected. It cannot express `@every2weeks` or `@monthly`, and it stays hidden from Obsidian's reading view while `@mon @wed` is plain text.

## Consequences

`#daily` and `#weekly` mean nothing after the migration. A user who types one afterwards gets an ordinary tag. A synced second machine that still runs the old version will not understand `@` tokens, which is acceptable because v1 is single-machine.
