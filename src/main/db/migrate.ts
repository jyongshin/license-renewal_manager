import { readFileSync } from "node:fs";
import { join } from "node:path";

interface MigrationDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): { get(): unknown };
}

const migrations = [
  "001_initial.sql", "002_mail_delivery.sql", "003_mail_switches.sql", "004_renewal_tracking.sql",
  "005_outlook_drafts.sql",
] as const;

export const latestSchemaVersion = migrations.length;

/** True when an existing database (not a brand-new empty file) is about to be migrated. */
export function needsMigrationBackup(database: MigrationDatabase): boolean {
  const { user_version: version } = database.prepare("PRAGMA user_version").get() as { user_version: number };
  return version > 0 && version < latestSchemaVersion;
}

/** Pass the SQLite connection and the directory containing the packaged SQL migrations. */
export function migrateDatabase(database: MigrationDatabase, migrationsDirectory: string): void {
  // Rebuilding a table (004) needs foreign keys off; it cannot be switched inside a transaction.
  database.exec("PRAGMA foreign_keys = OFF");
  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      const { user_version: currentVersion } = database.prepare("PRAGMA user_version").get() as {
        user_version: number;
      };
      if (currentVersion < 0 || currentVersion > migrations.length) {
        throw new Error(`Unsupported SQLite schema version: ${currentVersion}.`);
      }

      for (let index = currentVersion; index < migrations.length; index += 1) {
        const file = join(migrationsDirectory, migrations[index]);
        database.exec(readFileSync(file, "utf8"));
        database.exec(`PRAGMA user_version = ${index + 1}`);
      }

      // Every reference must still point to an existing row before the change is kept.
      const broken = database.prepare("PRAGMA foreign_key_check").get() as { table: string } | undefined;
      if (broken) throw new Error(`Migration left a broken reference in ${broken.table}.`);

      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }
  const foreignKeys = database.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
  if (foreignKeys.foreign_keys !== 1) {
    throw new Error("SQLite foreign keys must be enabled after applying migrations.");
  }
}
