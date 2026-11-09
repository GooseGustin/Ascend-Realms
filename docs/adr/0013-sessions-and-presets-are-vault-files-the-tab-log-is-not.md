# Sessions and Presets are vault files; the Tab Log is not

Presets and Sessions move out of SQLite and into the vault as Markdown. A Session note carries
**aggregates only** — start, end, focus minutes, Realm, Preset, interruption count, override
count — appended to `Core/Sessions/YYYY-MM-DD.md`, parallel to `Core/Daily/`. Presets are
user-level and live in `Core/Presets.md`; each Realm's `.realm.md` names which Presets it
surfaces and which is its default.

**The Tab Log stays in SQLite**, per machine, and stays disposable.

## Why

`DESIGN.md` §4 claimed the database is "purely a cache… all of it rebuildable from the notes,"
and then justified only the index. It was not true of Sessions or Presets: §6 gave Presets no
file at all, and nothing in the vault recorded a Dungeon run. Three consequences followed, all
invisible while there was one machine and one user who knew why.

**The backup does not back up.** A restore from the vault returns every note and silently drops
every Session ever run — which is to say, all of Analytics, whose own §7 calls focus minutes
"the spine" precisely because they are captured automatically rather than depending on
bookkeeping. Selling backup while losing the most trustworthy data in the app is indefensible.

**Multi-device splits the record.** Presets would not follow the user to a second machine, and
Streaks and the Garden would be computed per machine from disjoint halves — both wrong, neither
obviously wrong.

**Presets are user-authored configuration**, which the project already decided belongs in a file.
`Core/Presets.md` holds the user-level rules; `.realm.md` holds only the Realm's surface and
default selection, just as it holds widget order, groups and theme.

The Tab Log is the opposite case. It is a record of every site visited, and `CONTEXT.md` defines
it as "kept with that Session and no longer." Committing it would make that false: browsing
history in git history, pushed to a remote, cloned to every device, unerasable without a
rewrite. It is also the one category of vault content materially worse than notes if a remote is
breached — notes are what the user wrote, browsing history is what they did. Nothing in §7 needs
per-URL data; Analytics only ever counts.

## Considered Options

**Leaving Sessions in SQLite and syncing the database file** was rejected: a binary blob in git
conflicts irreconcilably, and it breaks the rule that the vault stays legible to Obsidian.

**Appending Sessions to the Daily Note** was rejected. The daily note is the user's plan, authored
by them; machine-generated run records accumulating inside it repeat the mistake ADR-0009 avoided
when it refused to append chat transcripts to notes.

**Committing the Tab Log with the Session** was rejected on the privacy grounds above.

## Consequences

**`DESIGN.md` §4 can now say "all of it is a cache" and mean it.** What remains in SQLite is the
checklist index, the FTS index, Realm configs, the Garden, chat history and the Tab Log — every
one either derived from the vault or deliberately machine-local.

**Session notes merge cleanly**, since two machines rarely append to the same day, and a
day-per-file boundary keeps a conflict to one day when they do.

**Chat history stays in SQLite and stays per machine.** ADR-0009 already accepted losing it on a
fresh clone, and transcripts are the last thing that should enter git.

**This ships in v1, before any sync exists** (ADR-0014). Retrofitting it later would mean
migrating existing users' history, and the Garden and Streaks are exactly what they would lose.
