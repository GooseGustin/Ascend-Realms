import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Database } from "bun:sqlite";

export async function migrateDatabase(database: Database, schemaDirectory: string): Promise<void> {
  const files = (await readdir(schemaDirectory))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const contents = await Promise.all(files.map((file) => readFile(path.join(schemaDirectory, file), "utf8")));

  database.transaction(() => {
    for (const sql of contents) {
      database.run(sql);
    }
    database.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", ["schema_version", files.at(-1) ?? "1"]);
  })();
}
