-- Block ids, the Obsidian `^abc123` at the end of a line.
--
-- REBUILDABLE. Every row here is derived by re-reading the notes, so this table
-- belongs above the NOT REBUILDABLE line in 001_initial.sql's terms and is
-- listed in REBUILDABLE_TABLES.
--
-- Why a table rather than reusing `tasks.block_id`: a block id attaches to any
-- line — a paragraph, a list item, a heading, a quote — and only some of those
-- are tasks. Resolving [[note#^id]] through the task index would find a third
-- of them and silently fail on the rest.
--
-- `block_id` is not unique on its own. Obsidian scopes an id to its note, so
-- two notes may each hold `^intro`; the pair (note_path, block_id) is what
-- identifies a block. A bare id is still resolvable when exactly one note
-- holds it, which is the common case and what a link without a path means.

CREATE TABLE IF NOT EXISTS blocks (
  note_path TEXT NOT NULL,
  block_id  TEXT NOT NULL,
  line_no   INTEGER NOT NULL,
  text      TEXT NOT NULL,
  PRIMARY KEY (note_path, block_id)
);

CREATE INDEX IF NOT EXISTS blocks_by_id ON blocks(block_id);
CREATE INDEX IF NOT EXISTS blocks_by_note ON blocks(note_path);
