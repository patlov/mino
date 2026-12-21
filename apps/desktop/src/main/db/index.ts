import Database from 'better-sqlite3';
import { MIGRATIONS, type Migration } from './migrations/index.js';

export type MailDatabase = Database.Database;

export function openDatabase(
  dbPath: string,
  migrations: readonly Migration[] = MIGRATIONS,
): MailDatabase {
  const db = new Database(dbPath);
  if (dbPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  return db;
}

export function runMigrations(
  db: MailDatabase,
  migrations: readonly Migration[] = MIGRATIONS,
): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const applied = new Set(
    (
      db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as Array<{
        version: number;
      }>
    ).map((row) => row.version),
  );

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  const sorted = [...migrations].sort((a, b) => a.version - b.version);

  let highestApplied = applied.size > 0 ? Math.max(...applied) : 0;

  for (const migration of sorted) {
    if (applied.has(migration.version)) {
      continue;
    }
    if (migration.version <= highestApplied) {
      throw new Error(
        `Non-forward migration ${migration.version} (${migration.name}) is behind applied version ${highestApplied}`,
      );
    }

    if (migration.disableForeignKeys) {
      db.pragma('foreign_keys = OFF');
    }
    try {
      const apply = db.transaction(() => {
        db.exec(migration.sql);
        insertMigration.run(migration.version, migration.name, Date.now());
      });
      apply();
    } finally {
      if (migration.disableForeignKeys) {
        db.pragma('foreign_keys = ON');
      }
    }
    if (migration.disableForeignKeys) {
      const violations = db.pragma('foreign_key_check') as unknown[];
      if (violations.length > 0) {
        throw new Error(
          `Foreign key integrity check failed after migration ${migration.version} (${migration.name})`,
        );
      }
    }
    highestApplied = migration.version;
  }

  return highestApplied;
}
