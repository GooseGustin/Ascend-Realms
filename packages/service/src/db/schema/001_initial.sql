-- Ascend Realms — SQLite v1.
--
-- This file is one of the four frozen cross-process contracts named in
-- IMPLEMENTATION.md section 1. The shape below is the draft from
-- docs/stage1-review-and-recommendations.md section 4.2.
--
-- Everything under REBUILDABLE can be thrown away and reconstructed from the
-- vault; that is what makes DESIGN.md section 4's "all of it is a cache" true.
-- Anything added below the NOT REBUILDABLE header breaks that property, so add
-- there only when the alternative has been considered and written down.

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------- REBUILDABLE

-- Mirrors each .realm.md. The note is truth; this is the queryable copy.
CREATE TABLE IF NOT EXISTS realms (
  id          TEXT PRIMARY KEY,               -- slug, e.g. "coding"
  path        TEXT NOT NULL UNIQUE,           -- vault-relative, forward slashes
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('realm', 'core')),
  config_json TEXT NOT NULL,                  -- parsed .realm.md frontmatter
  updated_at  INTEGER NOT NULL
);

-- One row per Markdown file, excluding dotfile notes such as .realm.md.
CREATE TABLE IF NOT EXISTS notes (
  path             TEXT PRIMARY KEY,          -- vault-relative, forward slashes
  id               TEXT UNIQUE,               -- frontmatter UUID; null until a note gains one
  realm_id         TEXT REFERENCES realms(id),
  title            TEXT,
  frontmatter_json TEXT,
  tasks_enabled    INTEGER NOT NULL DEFAULT 1,-- 0 when frontmatter says `tasks: false`
  mtime            INTEGER NOT NULL,          -- ms, for the rescan comparison
  size             INTEGER NOT NULL DEFAULT 0,-- bytes; mtime alone is too coarse
  hash             TEXT NOT NULL,             -- content hash, compared when mtime is ambiguous
  indexed_at       INTEGER NOT NULL DEFAULT 0 -- ms when the indexed copy was read; see 008
);
CREATE INDEX IF NOT EXISTS idx_notes_realm ON notes(realm_id);

-- Checklist lines. Daily Note copies are indexed too, under role 'daily-copy',
-- so completion can write back to both sides of a committed task.
CREATE TABLE IF NOT EXISTS tasks (
  rowid           INTEGER PRIMARY KEY,
  block_id        TEXT,                       -- deliberately NOT unique: a daily copy shares its source's id
  note_path       TEXT NOT NULL REFERENCES notes(path) ON DELETE CASCADE,
  parent_block_id TEXT,
  level           INTEGER NOT NULL DEFAULT 0, -- 0..2, deeper nesting is flattened
  role            TEXT NOT NULL CHECK (role IN ('source', 'daily-copy')),
  text            TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open', 'done', 'deferred')),
  reminder_time   TEXT,                       -- HH:MM start time of the leading `@HHMM` / `HH:MM`
  carried_count   INTEGER NOT NULL DEFAULT 0,
  line_no         INTEGER NOT NULL,
  -- The `@` grammar (issue #146), parsed once at index time by @ascend/shared.
  duration_min    INTEGER,                    -- `+45m` after the time, minutes
  planned_date    TEXT,                       -- `@YYYY-MM-DD` on a one-off Task
  repeat_kind     TEXT CHECK (repeat_kind IN ('daily', 'weekdays', 'weekly', 'monthly', 'interval')),
  repeat_weekdays TEXT,                       -- 'mon,wed' for kind 'weekdays'
  repeat_interval INTEGER,                    -- N of `@everyN<unit>`; 1 for the other kinds
  repeat_unit     TEXT CHECK (repeat_unit IN ('days', 'weeks', 'months')),
  repeat_anchor   TEXT,                       -- `@YYYY-MM-DD` on a repeating Task
  repeat_until    TEXT                        -- `@until<date>`, inclusive
);
CREATE INDEX IF NOT EXISTS idx_tasks_block ON tasks(block_id);
CREATE INDEX IF NOT EXISTS idx_tasks_note ON tasks(note_path);
CREATE INDEX IF NOT EXISTS idx_tasks_role ON tasks(role);

CREATE TABLE IF NOT EXISTS backlinks (
  source_path TEXT NOT NULL,
  target_path TEXT,                           -- resolved; null when the link is broken
  target_id   TEXT,
  raw_target  TEXT NOT NULL                   -- as written, for broken-link display
);
CREATE INDEX IF NOT EXISTS idx_backlinks_target ON backlinks(target_path);
CREATE INDEX IF NOT EXISTS idx_backlinks_source ON backlinks(source_path);

-- Full-text over note bodies. ADR-0015 chose FTS5 over embeddings.
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(path UNINDEXED, title, body);

-- ------------------------------------------------------------ NOT REBUILDABLE
-- These two do not exist in the vault. ADR-0013 moved Sessions and Presets out
-- to files precisely so this section would stay this short.

CREATE TABLE IF NOT EXISTS chats (
  id         TEXT PRIMARY KEY,
  note_path  TEXT NOT NULL,
  note_id    TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  chat_id TEXT NOT NULL REFERENCES chats(id),
  role    TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  ts      INTEGER NOT NULL
);

-- Per Session, never committed, discarded with the Session (ADR-0013).
CREATE TABLE IF NOT EXISTS tab_log (
  session_id TEXT NOT NULL,
  url        TEXT NOT NULL,
  title      TEXT,
  entered_at INTEGER NOT NULL,
  left_at    INTEGER
);
