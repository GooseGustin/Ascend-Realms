# Committing a task links its source line and its daily-note copy by block id

Pulling a task from the pool **copies** its line into the daily note and stamps the source line
with an Obsidian block id — `- [ ] Fix the sync bug ^t7f3a2`. The daily-note copy carries the
same id. Ticking either flips both; the indexer keeps them in step.

Without this, the same task exists twice with nothing tying the copies together, and the pool
offers work you already finished.

## Considered Options

**Move the line** — committing removes it from the source note. One line, one place, no sync,
and by far the simplest. Rejected for two reasons. The project note keeps no record of what was
completed, only of what is left, so it shrinks and never shows a finished item. Worse, an
uncompleted task has *left* the source note and lives only in a daily note, so carry-over must
keep carrying it forward indefinitely or it is silently lost.

**Copy without syncing** — the pool hides anything committed today and the source line is never
ticked. Rejected because source notes fill with unchecked items that were actually done, and
the rot is invisible until the pool is useless.

Block ids are standard Obsidian syntax, so the vault stays legible outside Ascend, and a stable
anchor avoids matching tasks by their text — which breaks the moment either copy is edited.

## Consequences

**Notes acquire `^id` suffixes.** They are short and Obsidian-native, but they are visible, and
they appear because Ascend put them there. The stamp happens at commit time, so a reader of the
commit path will find note mutation where they expected a copy.

**Three actions now exist on a pool task**, and they must stay distinct: *commit* (copy to
today), *complete* (tick, flipping both copies), and *remove* (`x`, deleting the source line for
good). Block ids are what make `remove` unambiguous — under a move-based design the line is
already gone; under copy-without-sync the daily note would still reference it.

**Repeating tasks opt out of removal, not out of linking.** A task tagged `#daily` or `#weekly`
in its source line stays in the pool after being committed. It still gets an id, and completion
still writes back — what changes is only whether the pool keeps offering it.
