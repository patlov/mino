import type { HealthResponse, StackRow } from '../../shared/ipc.js';
import type { MailDatabase } from './index.js';

export function getHealth(db: MailDatabase): HealthResponse {
  const versionRow = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations')
    .get() as { version: number };
  const stackRow = db.prepare('SELECT COUNT(*) AS count FROM stacks').get() as { count: number };
  const sqliteRow = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };

  return {
    ok: true,
    schemaVersion: versionRow.version,
    stackCount: stackRow.count,
    sqliteVersion: sqliteRow.version,
  };
}

export function listStacks(db: MailDatabase): StackRow[] {
  return db
    .prepare('SELECT key, title, sort_order AS sortOrder, icon FROM stacks ORDER BY sort_order ASC')
    .all() as StackRow[];
}
