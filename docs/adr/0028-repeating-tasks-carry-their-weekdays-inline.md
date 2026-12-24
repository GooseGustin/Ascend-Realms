# Repeating tasks carry their weekdays inline

> **Superseded by [ADR-0037](0037-tasks-schedule-with-at-tokens.md).** The `#daily` / `#weekly %%days:...%%` grammar below was replaced by the `@` grammar, and a one-time migration rewrites old lines.

The `#weekly` task grammar includes an inline `%%days:mon,wed%%` marker that names exactly which weekdays the task is due. `#daily` has no marker and means every day. The marker is part of the line so the rule travels with the task — it is visible in Obsidian, survives git diff, and requires no SQLite table.

## Why

Repeating tasks need a rule that belongs to the *task line*, not to the note, the Realm, or a separate table. A note can hold tasks with different schedules; a Realm can hold notes with different schedules; a SQLite table is invisible to Obsidian and lost on rebuild. Frontmatter was rejected because a rule belongs to the task, not the note. Nested tags (`#weekly/mon`) were rejected as verbose and unfamiliar. Inline `%%...%%` comments match the existing `%%carried:N%%` convention.

## Considered Options

**Note frontmatter** — rejected: a rule belongs to the task, not the note. A note can contain both daily and weekly tasks.

**Nested tags** (`#weekly/mon`, `#weekly/tue`) — rejected: verbose, creates many tag pills, unfamiliar to Obsidian users.

**SQLite table** — rejected: invisible to Obsidian, lost on rebuild, requires a second source of truth.

**Inline `%%days:...%%`** — chosen: matches existing `%%carried:N%%`, legible in Obsidian, survives git, travels with the line.

## Consequences

**Grammar**: `- [ ] 09:30 Stand-up #weekly %%days:mon,wed%% %%carried:2%% ^t7f3a2`. Tail tokens (`%%days%%`, `%%carried%%`, `^id`) may appear in any order when READ; RENDER emits days, carried, id in that order.

**Day tokens**: `mon tue wed thu fri sat sun`, lowercase, comma-separated. No marker = every day. `#daily` has no marker (always every day). The days marker is meaningful only with `#weekly`.

**Reset rule**: "committed today" is DERIVED: a copy with this block id exists in today's local Daily Note. It resets at local midnight with no stored state. "Due today" = today's weekday is in the list, or the list is empty. The pool never hides a repeating task: non-due ones are dimmed with "next: Wed". Daily copies are copied verbatim, so they keep `#weekly` and stay out of Yesterday's Review.

**UI**: a weekday picker appears on hover AND keyboard focus of a repeating row (hover-only fails keyboard and touch), writing through one service route (`PATCH /api/tasks/repeat`).

**Migration**: schema migration 002 adds `repeat_kind` ('daily'|'weekly'|NULL) and `repeat_days` (comma text) on the tasks table; a version bump rebuilds from the vault.