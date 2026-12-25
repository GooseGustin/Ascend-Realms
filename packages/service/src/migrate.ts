import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Database } from "bun:sqlite";

/**
 * Tables the indexer can reconstruct from the vault. Named here because a
 * schema change has to be able to throw them away and rebuild, which is only
 * safe for the cache half of the database — see the REBUILDABLE header in
 * db/schema/001_initial.sql.
 */
export const REBUILDABLE_TABLES = [
  "notes_fts",
  "backlinks",
  "blocks",
  "cards",
  "review_log",
  "card_schedule",
  "card_replay",
  "tasks",
  "notes",
  "realms",
] as const;

function readSchemaVersion(database: Database): string | undefined {
  try {
    const row = database.query("SELECT value FROM meta WHERE key = 'schema_version'").get() as {
      value?: string;
    } | null;
    return row?.value;
  } catch {
    return undefined;
  }
}

function dropRebuildableTables(database: Database): void {
  for (const table of REBUILDABLE_TABLES) {
    database.run(`DROP TABLE IF EXISTS ${table}`);
  }
}

/**
 * Applies every .sql file in `schemaDirectory` in name order.
 *
 * The statements are idempotent, so the common case is a no-op. When the
 * recorded version does not match the latest file, the rebuildable tables are
 * dropped first and the index is rebuilt from the vault afterwards; that is
 * cheaper than writing an ALTER for a cache, and it is the same path the
 * "rebuild from disk" story already depends on.
 *
 * Returns true when the caller needs to trigger a full reindex.
 */
export async function migrateDatabase(
  database: Database,
  schemaDirectory: string,
): Promise<boolean> {
  const files = (await readdir(schemaDirectory)).filter((file) => file.endsWith(".sql")).sort();
  const contents = await Promise.all(
    files.map(async (file) => ({ name: file, sql: await readFile(path.join(schemaDirectory, file), "utf8") })),
  );
  return applySchema(database, contents);
}

/**
 * Applies schema files already in memory. A compiled release has no schema
 * directory on disk, so it passes the files it carries; the logic is the same
 * one implementation as {@link migrateDatabase}, which reads a directory and
 * calls this.
 */
export function applySchema(database: Database, schema: { name: string; sql: string }[]): boolean {
  const sorted = [...schema].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sorted.length === 0) return false;

  const latest = sorted.at(-1)?.name ?? "1";
  const current = readSchemaVersion(database);
  const rebuilt = current !== undefined && current !== latest;
  const contents = sorted.map((file) => file.sql);

  database.transaction(() => {
    if (rebuilt) dropRebuildableTables(database);
    for (const sql of contents) database.run(sql);
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", [
      "schema_version",
      latest,
    ]);
  })();

  return rebuilt || current === undefined;
}
