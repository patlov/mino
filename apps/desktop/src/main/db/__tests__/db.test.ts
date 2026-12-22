import { describe, expect, it } from 'vitest';
import { openDatabase, runMigrations } from '../index.js';
import { MIGRATIONS } from '../migrations/index.js';
import { getHealth, listStacks } from '../queries.js';

describe('SQLite database and migrations', () => {
  it('applies initial schema idempotently and seeds default stacks', () => {
    const db = openDatabase(':memory:');
    try {
      expect(runMigrations(db)).toBe(8);

      const health = getHealth(db);
      expect(health.ok).toBe(true);
      expect(health.schemaVersion).toBe(8);
      expect(health.stackCount).toBe(6);

      const stacks = listStacks(db);
      expect(stacks.map((s) => s.key)).toEqual([
        'newsletters',
        'notifications',
        'receipts',
        'marketing',
        'social',
        'other',
      ]);
    } finally {
      db.close();
    }
  });

  it('rejects non-forward migrations behind the current schema version', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db, [
        { version: 1, name: '0001_initial_schema', sql: '' },
        { version: 2, name: '0002_thread_bucket_reasons', sql: '' },
        { version: 3, name: '0003_fts_include_snippet', sql: '' },
        { version: 4, name: '0004_settings_allowlist_and_llm_cache', sql: '' },
        { version: 99, name: '0099_later', sql: 'CREATE TABLE temp_m99 (id INTEGER PRIMARY KEY);' },
      ]);
      expect(() =>
        runMigrations(db, [
          { version: 98, name: '0098_out_of_order', sql: 'CREATE TABLE temp_m98 (id INTEGER);' },
        ]),
      ).toThrow(/Non-forward migration 98/);
    } finally {
      db.close();
    }
  });

  it('enforces foreign keys and keeps FTS5 index synced across insert, update, and delete', () => {
    const db = openDatabase(':memory:');
    try {
      db.prepare(
        "INSERT INTO accounts (id, kind, email, created_at) VALUES ('acc-1', 'imap', 'user@example.com', 1000)",
      ).run();

      const insertMsg = db.prepare(`
        INSERT INTO messages (
          account_id, remote_id, from_addr, from_name, to_text, subject, body_text, date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const info = insertMsg.run(
        'acc-1',
        '1:42',
        'alice@example.com',
        'Alice Example',
        'user@example.com',
        'Quarterly budget review',
        'Attached are the updated projections for Q4.',
        2000,
      );
      const messageId = Number(info.lastInsertRowid);

      const search = (query: string) =>
        db
          .prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?')
          .all(query) as Array<{ rowid: number }>;

      expect(search('projections')).toEqual([{ rowid: messageId }]);

      db.prepare('UPDATE messages SET body_text = ? WHERE id = ?').run(
        'Revised forecast numbers for Q1.',
        messageId,
      );
      expect(search('projections')).toEqual([]);
      expect(search('forecast')).toEqual([{ rowid: messageId }]);

      // Deleting the account cascades to messages and removes the FTS row.
      db.prepare("DELETE FROM accounts WHERE id = 'acc-1'").run();
      expect(search('forecast')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('migrates from schema v6 to v7 without losing existing accounts or messages and allows microsoft accounts', () => {
    const upToV6 = MIGRATIONS.filter((m) => m.version <= 6);
    const db = openDatabase(':memory:', upToV6);
    try {
      db.prepare(
        "INSERT INTO accounts (id, kind, email, created_at) VALUES ('acc-old', 'imap', 'old@example.com', 1000)",
      ).run();
      db.prepare(
        "INSERT INTO messages (account_id, remote_id, from_addr, from_name, to_text, subject, date) VALUES ('acc-old', 'INBOX:1', 'a@b.com', 'A', 'old@example.com', 'Keep me', 2000)",
      ).run();

      expect(runMigrations(db, MIGRATIONS)).toBe(8);

      const preserved = db
        .prepare("SELECT subject FROM messages WHERE account_id = 'acc-old'")
        .get() as { subject: string } | undefined;
      expect(preserved?.subject).toBe('Keep me');

      db.prepare(
        "INSERT INTO accounts (id, kind, email, created_at) VALUES ('acc-ms', 'microsoft', 'pat@outlook.com', 3000)",
      ).run();
      const msRow = db.prepare("SELECT kind, email FROM accounts WHERE id = 'acc-ms'").get() as {
        kind: string;
        email: string;
      };
      expect(msRow).toEqual({ kind: 'microsoft', email: 'pat@outlook.com' });
    } finally {
      db.close();
    }
  });
});
