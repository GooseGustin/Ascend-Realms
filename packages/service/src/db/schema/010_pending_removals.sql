-- Pending Removals and the Lock Passphrase's bookkeeping (issue #16, ADR-0032).
--
-- NOT REBUILDABLE, like `always_blocked`: neither table is listed in
-- REBUILDABLE_TABLES, so a schema bump keeps both. Losing the database loses
-- them too, and the enforced list is then rebuilt from the file; ADR-0032
-- records that as an accepted hole.
--
-- `pending_removals`: one row per enforced entry on its way off the
-- Always-Blocked List. The entry stays in `always_blocked`, and so stays
-- blocked, until `effective_at` passes. `effective_at` is NULL while the
-- removal awaits the Lock Passphrase, which is how a line deleted from
-- Core/Blocklist.md by hand waits. `kind` matches `always_blocked.kind`, so a
-- bundled category (ADR-0033) needs no change here. Times are epoch ms.
--
-- `lock_passphrase`: at most one row. The passphrase itself, hashed, lives
-- only in the OS credential store (ADR-0016) and never here. This row holds
-- what is safe to keep beside the cache: who holds the passphrase, for Focus
-- settings to say so, and when a recovery started, so the 7-day wait survives
-- a restart.

CREATE TABLE IF NOT EXISTS pending_removals (
  kind         TEXT NOT NULL CHECK (kind IN ('site', 'category')),
  entry        TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  effective_at INTEGER,
  PRIMARY KEY (kind, entry)
);

CREATE TABLE IF NOT EXISTS lock_passphrase (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  holder              TEXT CHECK (holder IN ('self', 'trusted')),
  recovery_started_at INTEGER
);
