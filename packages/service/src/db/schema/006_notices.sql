-- Notices delivered to a browser (Stage 2, issue #21).
--
-- NOT REBUILDABLE, and deliberately so. A notice is raised once — a Reminder
-- fires once under its watermark, a Dungeon ends once — and nothing in the
-- vault says whether a browser has shown it. This table is that memory: a row
-- with `delivered_at` set is never offered to a browser again, so neither a
-- reconnect nor a Service restart rings twice, and a row still undelivered
-- when the Service stops is offered again on the next start while it is fresh.
-- It is not listed in REBUILDABLE_TABLES, so a schema bump keeps it.
--
-- `delivered_to` records who took it: an extension's browser name, or `app`
-- when the user was looking at an app tab and its toast was enough. Rows older
-- than a day are pruned on start; they only ever answer "was this shown?" for
-- a notice that stopped being fresh after fifteen minutes.

CREATE TABLE IF NOT EXISTS notices (
  id           TEXT PRIMARY KEY,
  notice_json  TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  delivered_at INTEGER,
  delivered_to TEXT
);

CREATE INDEX IF NOT EXISTS idx_notices_pending ON notices(created_at) WHERE delivered_at IS NULL;
