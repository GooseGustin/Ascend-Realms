-- Protection Gaps (issue #22): periods the Service could detect when blocking
-- was not in force.
--
-- NOT REBUILDABLE, and deliberately so. A gap is something the Service
-- observed while it ran; nothing in the vault records it, and the Stage 2 spec
-- keeps gaps out of the vault. It is not listed in REBUILDABLE_TABLES, so a
-- schema bump keeps the history.
--
-- One row per gap. `ended_at` is NULL while the gap is open. `last_seen_at` is
-- the last moment the Service confirmed the gap was still open: a crash leaves
-- open rows behind, and the next start closes each one there, because that is
-- the last thing the Service knew. `browser` and `code` are '' rather than NULL
-- so the open-gap lookup can compare them with `=`.

CREATE TABLE IF NOT EXISTS protection_gaps (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL CHECK (kind IN ('no-extension', 'incognito', 'fault')),
  browser      TEXT NOT NULL DEFAULT '',
  code         TEXT NOT NULL DEFAULT '',
  detail       TEXT NOT NULL DEFAULT '',
  started_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ended_at     INTEGER
);

CREATE INDEX IF NOT EXISTS protection_gaps_open ON protection_gaps(ended_at);
CREATE INDEX IF NOT EXISTS protection_gaps_started ON protection_gaps(started_at);
