export interface Migration {
  version: number;
  name: string;
  sql: string;
  disableForeignKeys?: boolean;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: '0001_initial_schema',
    sql: `
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('gmail', 'imap')),
        email TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        imap_host TEXT,
        imap_port INTEGER,
        smtp_host TEXT,
        smtp_port INTEGER,
        tls_mode TEXT,
        sync_state TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        remote_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('inbox', 'sent', 'drafts', 'archive', 'trash', 'spam', 'other')),
        name TEXT NOT NULL,
        uidvalidity INTEGER,
        highestmodseq TEXT,
        last_uid INTEGER,
        UNIQUE (account_id, remote_id)
      );

      CREATE TABLE threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        remote_thread_id TEXT,
        subject TEXT NOT NULL DEFAULT '',
        last_date INTEGER NOT NULL DEFAULT 0,
        unread_count INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        participants_json TEXT NOT NULL DEFAULT '[]',
        bucket TEXT NOT NULL DEFAULT 'personal',
        bucket_source TEXT NOT NULL DEFAULT 'rule' CHECK (bucket_source IN ('rule', 'header', 'llm', 'user')),
        UNIQUE (account_id, remote_thread_id)
      );

      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        remote_id TEXT NOT NULL,
        thread_id INTEGER REFERENCES threads(id) ON DELETE SET NULL,
        rfc_message_id TEXT,
        in_reply_to TEXT,
        references_json TEXT NOT NULL DEFAULT '[]',
        from_addr TEXT NOT NULL DEFAULT '',
        from_name TEXT NOT NULL DEFAULT '',
        to_json TEXT NOT NULL DEFAULT '[]',
        to_text TEXT NOT NULL DEFAULT '',
        cc_json TEXT NOT NULL DEFAULT '[]',
        subject TEXT NOT NULL DEFAULT '',
        snippet TEXT NOT NULL DEFAULT '',
        date INTEGER NOT NULL DEFAULT 0,
        size INTEGER NOT NULL DEFAULT 0,
        flags_json TEXT NOT NULL DEFAULT '[]',
        has_attachments INTEGER NOT NULL DEFAULT 0,
        headers_json TEXT NOT NULL DEFAULT '{}',
        body_text TEXT,
        body_html TEXT,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_starred INTEGER NOT NULL DEFAULT 0,
        in_inbox INTEGER NOT NULL DEFAULT 0,
        is_draft INTEGER NOT NULL DEFAULT 0,
        is_sent INTEGER NOT NULL DEFAULT 0,
        UNIQUE (account_id, remote_id)
      );

      CREATE TABLE message_folders (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
        uid INTEGER NOT NULL,
        PRIMARY KEY (message_id, folder_id)
      );

      CREATE TABLE attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        content_id TEXT,
        part_id TEXT NOT NULL,
        local_path TEXT
      );

      CREATE TABLE senders (
        address TEXT PRIMARY KEY,
        domain TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        user_replied_count INTEGER NOT NULL DEFAULT 0,
        received_count INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE stack_overrides (
        match_kind TEXT NOT NULL CHECK (match_kind IN ('address', 'domain')),
        match_value TEXT NOT NULL,
        bucket TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (match_kind, match_value)
      );

      CREATE TABLE stacks (
        key TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        icon TEXT NOT NULL
      );

      CREATE TABLE outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        op TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE messages_fts USING fts5(
        subject,
        from_name,
        from_addr,
        to_text,
        body_text,
        content='messages',
        content_rowid='id'
      );

      CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, subject, from_name, from_addr, to_text, body_text)
        VALUES (new.id, new.subject, new.from_name, new.from_addr, new.to_text, COALESCE(new.body_text, ''));
      END;

      CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_addr, to_text, body_text)
        VALUES ('delete', old.id, old.subject, old.from_name, old.from_addr, old.to_text, COALESCE(old.body_text, ''));
      END;

      CREATE TRIGGER messages_fts_au AFTER UPDATE OF subject, from_name, from_addr, to_text, body_text ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_addr, to_text, body_text)
        VALUES ('delete', old.id, old.subject, old.from_name, old.from_addr, old.to_text, COALESCE(old.body_text, ''));
        INSERT INTO messages_fts(rowid, subject, from_name, from_addr, to_text, body_text)
        VALUES (new.id, new.subject, new.from_name, new.from_addr, new.to_text, COALESCE(new.body_text, ''));
      END;

      CREATE INDEX idx_folders_account ON folders(account_id);
      CREATE INDEX idx_threads_inbox ON threads(account_id, bucket, last_date DESC);
      CREATE INDEX idx_messages_thread ON messages(thread_id, date ASC);
      CREATE INDEX idx_messages_inbox_date ON messages(in_inbox, date DESC);
      CREATE INDEX idx_attachments_message ON attachments(message_id);
      CREATE INDEX idx_outbox_account_created ON outbox(account_id, created_at ASC);

      INSERT INTO stacks (key, title, sort_order, icon) VALUES
        ('newsletters', 'Newsletters', 1, 'newspaper'),
        ('notifications', 'Notifications', 2, 'bell'),
        ('receipts', 'Receipts', 3, 'receipt'),
        ('marketing', 'Promotions', 4, 'tag'),
        ('social', 'Social', 5, 'users'),
        ('other', 'Other automated', 6, 'inbox');
    `,
  },
  {
    version: 2,
    name: '0002_thread_bucket_reasons',
    sql: `
      ALTER TABLE threads ADD COLUMN bucket_reasons_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 3,
    name: '0003_fts_include_snippet',
    sql: `
      DROP TRIGGER IF EXISTS messages_fts_ai;
      DROP TRIGGER IF EXISTS messages_fts_ad;
      DROP TRIGGER IF EXISTS messages_fts_au;
      DROP TABLE IF EXISTS messages_fts;

      CREATE VIRTUAL TABLE messages_fts USING fts5(
        subject,
        from_name,
        from_addr,
        to_text,
        snippet,
        body_text,
        content='messages',
        content_rowid='id'
      );

      CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, subject, from_name, from_addr, to_text, snippet, body_text)
        VALUES (new.id, new.subject, new.from_name, new.from_addr, new.to_text, new.snippet, COALESCE(new.body_text, ''));
      END;

      CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_addr, to_text, snippet, body_text)
        VALUES ('delete', old.id, old.subject, old.from_name, old.from_addr, old.to_text, old.snippet, COALESCE(old.body_text, ''));
      END;

      CREATE TRIGGER messages_fts_au AFTER UPDATE OF subject, from_name, from_addr, to_text, snippet, body_text ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_addr, to_text, snippet, body_text)
        VALUES ('delete', old.id, old.subject, old.from_name, old.from_addr, old.to_text, old.snippet, COALESCE(old.body_text, ''));
        INSERT INTO messages_fts(rowid, subject, from_name, from_addr, to_text, snippet, body_text)
        VALUES (new.id, new.subject, new.from_name, new.from_addr, new.to_text, new.snippet, COALESCE(new.body_text, ''));
      END;

      INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
    `,
  },
  {
    version: 4,
    name: '0004_settings_allowlist_and_llm_cache',
    sql: `
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE sender_image_allowlist (
        address TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE llm_sender_cache (
        address TEXT PRIMARY KEY,
        bucket TEXT NOT NULL,
        confidence REAL NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 5,
    name: '0005_pino_stack_titles',
    sql: `
      UPDATE stacks SET title = 'Orders & Receipts' WHERE key = 'receipts' AND title = 'Receipts';
      UPDATE stacks SET title = 'Other' WHERE key = 'other' AND title = 'Other automated';
    `,
  },
  {
    version: 6,
    name: '0006_agentic_intelligence',
    sql: `
      CREATE TABLE thread_extractions (
        thread_id INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        code TEXT,
        amount_value REAL,
        amount_currency TEXT,
        due_date TEXT,
        vendor TEXT,
        carrier TEXT,
        tracking_number TEXT,
        tracking_url TEXT,
        status TEXT,
        followup_direction TEXT,
        waiting_days INTEGER,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX idx_thread_extractions_kind ON thread_extractions(kind);

      CREATE TABLE agent_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        conditions_json TEXT NOT NULL,
        action_type TEXT NOT NULL,
        target_bucket TEXT,
        last_run_at INTEGER,
        total_affected INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE agent_rule_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rule_id INTEGER NOT NULL REFERENCES agent_rules(id) ON DELETE CASCADE,
        matched_count INTEGER NOT NULL,
        affected_count INTEGER NOT NULL,
        summary TEXT NOT NULL,
        ran_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 7,
    name: '0007_microsoft_accounts',
    disableForeignKeys: true,
    sql: `
      CREATE TABLE accounts_new (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('gmail', 'imap', 'microsoft')),
        email TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        imap_host TEXT,
        imap_port INTEGER,
        smtp_host TEXT,
        smtp_port INTEGER,
        tls_mode TEXT CHECK (tls_mode IS NULL OR tls_mode IN ('tls', 'starttls', 'proton-bridge')),
        sync_state TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );

      INSERT INTO accounts_new (
        id, kind, email, display_name, imap_host, imap_port, smtp_host, smtp_port, tls_mode, sync_state, created_at
      )
      SELECT
        id, kind, email, display_name, imap_host, imap_port, smtp_host, smtp_port, tls_mode, sync_state, created_at
      FROM accounts;

      DROP TABLE accounts;
      ALTER TABLE accounts_new RENAME TO accounts;
    `,
  },
  {
    version: 8,
    name: '0008_daily_driver_features',
    sql: `
      ALTER TABLE accounts ADD COLUMN signature TEXT NOT NULL DEFAULT '';
      ALTER TABLE messages ADD COLUMN bcc_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE threads ADD COLUMN snoozed_until INTEGER;
      CREATE INDEX idx_threads_snoozed_until ON threads(snoozed_until) WHERE snoozed_until IS NOT NULL;
    `,
  },
  {
    version: 9,
    name: '0009_flag_colors',
    sql: `
      ALTER TABLE messages ADD COLUMN flag_color TEXT;
      UPDATE messages SET flag_color = 'red' WHERE is_starred = 1 AND flag_color IS NULL;
    `,
  },
];
