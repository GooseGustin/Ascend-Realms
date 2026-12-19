-- Version marker for the note title rule (issue #89). Titles are rebuilt only
-- when a note is indexed, so notes already cached with a title taken from a
-- frontmatter comment or a code fence would stay wrong. A new schema version
-- makes the Service drop the rebuildable tables and reindex from the notes.
--
-- Nothing to run: the statement below only keeps the file non-empty.
SELECT 1;
