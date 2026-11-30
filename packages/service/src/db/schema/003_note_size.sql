-- notes.size, for the rescan.
--
-- The column itself is declared in 001_initial.sql rather than added here with
-- an ALTER. `notes` sits under that file's REBUILDABLE header, and migrate.ts
-- drops every rebuildable table whenever the schema version moves, so the
-- CREATE in 001 is what runs — an ALTER would fail on the second migration
-- because SQLite has no ADD COLUMN IF NOT EXISTS.
--
-- Why size at all: scanVault compared mtime and nothing else, and two writes
-- inside one filesystem mtime tick are indistinguishable — so an edit could be
-- missed entirely and the index left stale with no way to notice. There are no
-- filesystem change notifications (CLAUDE.md), so this scan is the only thing
-- standing between a note and a stale index. mtime plus size catches every edit
-- that changes the note's length, which is very nearly all of them.
--
-- The index below is what the scan reads on every tab focus: all three columns
-- it compares, so it never has to touch the table itself.

-- 008 widened it with hash and indexed_at, which the scan now reads as well.
CREATE INDEX IF NOT EXISTS idx_notes_scan ON notes(path, mtime, size, hash, indexed_at);
