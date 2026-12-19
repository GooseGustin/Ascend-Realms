-- Version marker for `cards.ref_line` (ADR-0034, amendment: Q/A Cards live in
-- the footnotes area). The column itself is declared in 009_cards.sql; this
-- file exists so the schema version changes, which makes the Service drop the
-- rebuildable `cards` table and refill it from the notes with the new column.
--
-- Nothing to run: the statement below only keeps the file non-empty.
SELECT 1;
