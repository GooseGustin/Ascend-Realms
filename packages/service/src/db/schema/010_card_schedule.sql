-- Card reviews and FSRS scheduling (ADR-0034, issue #83).
--
-- REBUILDABLE, all three tables. The only durable record of a review is its
-- line in a Review Log note, `Core/Reviews/YYYY-MM-DD.md`; every row here is
-- derived from those notes, so the tables are listed in REBUILDABLE_TABLES and
-- a schema bump drops and refills them like the rest of the index.
--
-- review_log is the indexer's reading of the Review Log notes, one row per
-- well-formed entry, in file order (seq). It is filled by the same pass that
-- indexes every other note, so the Review Log is queryable without any route
-- parsing Markdown.
--
-- card_schedule is FSRS state per Card, keyed by the Card's identity
-- (note_path, block_id, side). It is rebuilt by replaying review_log in date
-- order and then updated one review at a time. Rows for Cards whose line has
-- since been deleted stay, and are ignored because nothing joins them to a
-- row in `cards`; the log entries they came from stay in the vault.
--
-- card_replay holds the signature of the Review Log the schedule was replayed
-- from: the path and content hash of every Review Log note. When the index's
-- signature differs (a log edited in Obsidian, a rename rewriting its links, a
-- fresh cache) the schedule is replayed before it is read.

CREATE TABLE IF NOT EXISTS review_log (
  log_path  TEXT NOT NULL,
  seq       INTEGER NOT NULL,
  at        INTEGER NOT NULL,   -- local time of the review, epoch milliseconds
  grade     TEXT NOT NULL,
  side      TEXT NOT NULL,
  note_path TEXT NOT NULL,
  block_id  TEXT NOT NULL,
  PRIMARY KEY (log_path, seq)
);

CREATE TABLE IF NOT EXISTS card_schedule (
  note_path      TEXT NOT NULL,
  block_id       TEXT NOT NULL,
  side           TEXT NOT NULL,
  due            INTEGER NOT NULL,
  stability      REAL NOT NULL,
  difficulty     REAL NOT NULL,
  elapsed_days   INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  learning_steps INTEGER NOT NULL,
  reps           INTEGER NOT NULL,
  lapses         INTEGER NOT NULL,
  state          INTEGER NOT NULL,
  last_review    INTEGER NOT NULL,
  first_day      TEXT NOT NULL,     -- local YYYY-MM-DD of the first review, for the new-Card cap
  PRIMARY KEY (note_path, block_id, side)
);

CREATE TABLE IF NOT EXISTS card_replay (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  signature TEXT NOT NULL
);
