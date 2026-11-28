-- The Dungeon's live state.
--
-- NOT REBUILDABLE, and deliberately so. A run in progress exists nowhere in
-- the vault: the Session is written to `Core/Sessions/` only when the run
-- ends, so git never commits a half-written record (Stage 2 spec, story 57).
-- This table is what lets a run survive the app tab closing and the Service
-- restarting. It is not listed in REBUILDABLE_TABLES, so a schema bump keeps
-- it.
--
-- Two rows at most: `run`, the run in progress (or one that ended and whose
-- Session is still being written), and `last`, the finished run the panel's
-- ended summary shows until the user starts another or dismisses it. Both are
-- JSON because nothing queries inside them; the module reads the whole row.

CREATE TABLE IF NOT EXISTS dungeon (
  slot       TEXT PRIMARY KEY CHECK (slot IN ('run', 'last')),
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
