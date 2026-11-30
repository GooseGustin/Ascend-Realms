import path from "node:path";
import { Database } from "bun:sqlite";
import { ensureDirectory } from "./config.js";

export class ServiceDatabase {
  readonly database: Database;

  constructor(databasePath: string) {
    const databaseDirectory = path.dirname(databasePath);
    if (!databaseDirectory) throw new Error("database directory is required");
    ensureDirectory(databaseDirectory);
    this.database = new Database(databasePath);
    // WAL lets the app read while the indexer writes, and a commit costs one
    // append rather than a journal round trip. NORMAL is safe under WAL: a power
    // cut can lose the last commits, never corrupt the file, and the index is a
    // cache that the next scan rebuilds anyway (issue #47).
    this.database.run("PRAGMA journal_mode = WAL");
    this.database.run("PRAGMA synchronous = NORMAL");
    this.database.run(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1');
    `);
  }

  getIndexCount(): number {
    try {
      const row = this.database.query("SELECT COUNT(*) AS count FROM tasks").get() as {
        count?: number;
      } | null;
      return row?.count ?? 0;
    } catch {
      return 0;
    }
  }

  close(): void {
    this.database.close();
  }
}
