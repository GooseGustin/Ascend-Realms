-- The Always-Blocked List as last enforced (issue #15, ADR-0032).
--
-- NOT REBUILDABLE, and deliberately so. `Core/Blocklist.md` is a request,
-- not a command: an addition there applies at once, but a line deleted from
-- it must not unblock the site. This table is how the Service remembers what
-- it enforced, so the file can be compared against it on every rescan. It is
-- not listed in REBUILDABLE_TABLES, so a schema bump keeps it. If the whole
-- database is lost, the list is rebuilt from the file; ADR-0032 records that
-- as an accepted hole.
--
-- One row per entry. `kind` is 'site' for a hostname and 'category' for a
-- bundled category such as `adult` (ADR-0033); only sites are written so far.
-- `added_at` is when the Service began enforcing the entry, epoch milliseconds.

CREATE TABLE IF NOT EXISTS always_blocked (
  kind     TEXT NOT NULL CHECK (kind IN ('site', 'category')),
  entry    TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (kind, entry)
);
