-- Cards: lines in Realm notes written as `front :: back`, `front ::: back` or
-- with `{{cN::…}}` clozes (ADR-0034). The grammar is packages/shared/src/cards.ts.
--
-- REBUILDABLE. Every row is derived by re-reading the notes, so the table is
-- listed in REBUILDABLE_TABLES and a schema bump simply drops and refills it.
-- Scheduling state, when it arrives, is rebuilt from the Review Log notes, not
-- kept here.
--
-- One row per Card, so a `:::` line holds two rows and a cloze line one per
-- cloze number. A Card's identity is (note_path, block_id, side); a Card that
-- has not been reviewed yet has no block id — the indexer never writes one —
-- and is identified by (note_path, line_text, side) instead, which is why the
-- raw line is kept. line_no is where the Card is now, not who it is.
--
-- headings_json is the trail of headings above the line, outermost first, so a
-- failed Card can say where in its lecture note it came from.
--
-- ref_line is set only for a Card stored as a footnote definition at the end
-- of the note: the line of its `[^cN]` marker, the passage it came from. Added
-- in place, since the table is rebuildable and 011 bumps the schema version.

CREATE TABLE IF NOT EXISTS cards (
  note_path     TEXT NOT NULL,
  line_no       INTEGER NOT NULL,
  side          TEXT NOT NULL,
  block_id      TEXT,
  line_text     TEXT NOT NULL,
  front         TEXT NOT NULL,
  back          TEXT NOT NULL,
  headings_json TEXT NOT NULL,
  ref_line      INTEGER,
  PRIMARY KEY (note_path, line_no, side)
);

CREATE INDEX IF NOT EXISTS cards_by_block ON cards(note_path, block_id, side);
CREATE INDEX IF NOT EXISTS cards_by_line_text ON cards(note_path, line_text, side);
