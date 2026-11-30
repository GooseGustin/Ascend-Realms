-- notes.indexed_at, for the rescan (issue #47).
--
-- As with 003, the column is declared in 001_initial.sql rather than added here
-- with an ALTER, and 003's covering index gained it there too. `notes` is
-- rebuildable, so this file's only job is to move the schema version: that
-- makes migrate.ts drop the cache tables and rebuild them with the new column.
--
-- Why the column: mtime plus size misses a same-length edit made in the same
-- timestamp tick as the read that indexed the note. scanVault now trusts mtime
-- and size only for a note whose mtime is comfortably older than indexed_at,
-- and reads it and compares `hash` otherwise. Every other unchanged note is
-- skipped without being opened.
--
-- migrate.ts runs every file on every start, and a file with no statement is
-- an error, so this one carries a statement that does nothing.

SELECT 1;
