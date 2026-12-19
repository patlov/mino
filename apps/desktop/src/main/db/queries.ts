import type {
  AccountSummary,
  AttachmentInfo,
  HealthResponse,
  MessageDetail,
  MessageListItem,
  StackRow,
  TlsMode,
} from '../../shared/ipc.js';
import type {
  EmailAddress,
  FolderInfo,
  ParsedBody,
  RawMessage,
  SyncState,
} from '../providers/types.js';
import type { MailDatabase } from './index.js';

export interface StoredAccount extends AccountSummary {
  syncState: SyncState;
}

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

interface AccountDbRow {
  id: string;
  kind: 'gmail' | 'imap';
  email: string;
  display_name: string;
  imap_host: string | null;
  imap_port: number | null;
  smtp_host: string | null;
  smtp_port: number | null;
  tls_mode: TlsMode | null;
  sync_state: string;
  created_at: number;
}

function mapAccountRow(row: AccountDbRow): StoredAccount {
  let syncState: SyncState = {};
  try {
    syncState = JSON.parse(row.sync_state) as SyncState;
  } catch {
    syncState = {};
  }
  return {
    id: row.id,
    kind: row.kind,
    email: row.email,
    displayName: row.display_name,
    imapHost: row.imap_host,
    imapPort: row.imap_port,
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    tlsMode: row.tls_mode,
    createdAt: row.created_at,
    syncState,
  };
}

export function listAccounts(db: MailDatabase): StoredAccount[] {
  const rows = db.prepare('SELECT * FROM accounts ORDER BY created_at ASC').all() as AccountDbRow[];
  return rows.map(mapAccountRow);
}

export function getAccount(db: MailDatabase, accountId: string): StoredAccount | null {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as
    | AccountDbRow
    | undefined;
  return row ? mapAccountRow(row) : null;
}

export function insertAccount(
  db: MailDatabase,
  account: {
    id: string;
    kind: 'gmail' | 'imap';
    email: string;
    displayName: string;
    imapHost?: string | null;
    imapPort?: number | null;
    smtpHost?: string | null;
    smtpPort?: number | null;
    tlsMode?: TlsMode | null;
  },
): StoredAccount {
  const createdAt = Date.now();
  db.prepare(`
    INSERT INTO accounts (
      id, kind, email, display_name, imap_host, imap_port, smtp_host, smtp_port, tls_mode, sync_state, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
  `).run(
    account.id,
    account.kind,
    account.email,
    account.displayName,
    account.imapHost ?? null,
    account.imapPort ?? null,
    account.smtpHost ?? null,
    account.smtpPort ?? null,
    account.tlsMode ?? null,
    createdAt,
  );
  return {
    id: account.id,
    kind: account.kind,
    email: account.email,
    displayName: account.displayName,
    imapHost: account.imapHost ?? null,
    imapPort: account.imapPort ?? null,
    smtpHost: account.smtpHost ?? null,
    smtpPort: account.smtpPort ?? null,
    tlsMode: account.tlsMode ?? null,
    createdAt,
    syncState: {},
  };
}

export function deleteAccount(db: MailDatabase, accountId: string): void {
  db.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);
}

export function updateAccountSyncState(
  db: MailDatabase,
  accountId: string,
  syncState: SyncState,
): void {
  db.prepare('UPDATE accounts SET sync_state = ? WHERE id = ?').run(
    JSON.stringify(syncState),
    accountId,
  );
}

export function upsertFolders(
  db: MailDatabase,
  accountId: string,
  folders: FolderInfo[],
): Map<string, number> {
  const upsert = db.prepare(`
    INSERT INTO folders (account_id, remote_id, role, name, uidvalidity, highestmodseq, last_uid)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (account_id, remote_id) DO UPDATE SET
      role = excluded.role,
      name = excluded.name,
      uidvalidity = COALESCE(excluded.uidvalidity, folders.uidvalidity),
      highestmodseq = COALESCE(excluded.highestmodseq, folders.highestmodseq),
      last_uid = COALESCE(excluded.last_uid, folders.last_uid)
  `);
  const selectId = db.prepare('SELECT id FROM folders WHERE account_id = ? AND remote_id = ?');

  const ids = new Map<string, number>();
  const tx = db.transaction(() => {
    for (const folder of folders) {
      upsert.run(
        accountId,
        folder.remoteId,
        folder.role,
        folder.name,
        folder.uidvalidity ?? null,
        folder.highestmodseq ?? null,
        folder.lastUid ?? null,
      );
      const row = selectId.get(accountId, folder.remoteId) as { id: number } | undefined;
      if (row) {
        ids.set(folder.remoteId, row.id);
      }
    }
  });
  tx();
  return ids;
}

function formatAddressesToText(addrs: EmailAddress[]): string {
  return addrs.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
}

export function upsertMessagesBatch(
  db: MailDatabase,
  accountId: string,
  messages: RawMessage[],
  folderIdMap?: Map<string, number>,
): number {
  if (messages.length === 0) {
    return 0;
  }

  const upsertThread = db.prepare(`
    INSERT INTO threads (account_id, remote_thread_id, subject, last_date, unread_count, message_count, participants_json)
    VALUES (?, ?, ?, ?, 0, 0, '[]')
    ON CONFLICT (account_id, remote_thread_id) DO UPDATE SET
      last_date = MAX(threads.last_date, excluded.last_date),
      subject = CASE WHEN threads.subject = '' THEN excluded.subject ELSE threads.subject END
  `);
  const selectThreadId = db.prepare(
    'SELECT id FROM threads WHERE account_id = ? AND remote_thread_id = ?',
  );
  const recomputeThreadStats = db.prepare(`
    UPDATE threads
    SET last_date = COALESCE((SELECT MAX(date) FROM messages WHERE thread_id = threads.id), last_date),
        message_count = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id),
        unread_count = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id AND is_read = 0)
    WHERE id = ?
  `);

  const upsertMsg = db.prepare(`
    INSERT INTO messages (
      account_id, remote_id, thread_id, rfc_message_id, in_reply_to, references_json,
      from_addr, from_name, to_json, to_text, cc_json, subject, snippet,
      date, size, flags_json, has_attachments, headers_json,
      is_read, is_starred, in_inbox, is_draft, is_sent
    ) VALUES (
      @account_id, @remote_id, @thread_id, @rfc_message_id, @in_reply_to, @references_json,
      @from_addr, @from_name, @to_json, @to_text, @cc_json, @subject, @snippet,
      @date, @size, @flags_json, @has_attachments, @headers_json,
      @is_read, @is_starred, @in_inbox, @is_draft, @is_sent
    )
    ON CONFLICT (account_id, remote_id) DO UPDATE SET
      thread_id = COALESCE(excluded.thread_id, messages.thread_id),
      flags_json = excluded.flags_json,
      headers_json = excluded.headers_json,
      is_read = excluded.is_read,
      is_starred = excluded.is_starred,
      in_inbox = excluded.in_inbox,
      is_draft = excluded.is_draft,
      is_sent = excluded.is_sent,
      snippet = CASE WHEN excluded.snippet != '' THEN excluded.snippet ELSE messages.snippet END
  `);

  const selectMsgId = db.prepare('SELECT id FROM messages WHERE account_id = ? AND remote_id = ?');
  const upsertFolderLink = db.prepare(`
    INSERT INTO message_folders (message_id, folder_id, uid)
    VALUES (?, ?, ?)
    ON CONFLICT (message_id, folder_id) DO UPDATE SET uid = excluded.uid
  `);

  const touchedThreadIds = new Set<number>();

  const tx = db.transaction(() => {
    for (const msg of messages) {
      let threadId: number | null = null;
      if (msg.remoteThreadId) {
        upsertThread.run(accountId, msg.remoteThreadId, msg.subject, msg.date);
        const tRow = selectThreadId.get(accountId, msg.remoteThreadId) as
          | { id: number }
          | undefined;
        if (tRow) {
          threadId = tRow.id;
          touchedThreadIds.add(tRow.id);
        }
      }

      upsertMsg.run({
        account_id: accountId,
        remote_id: msg.remoteId,
        thread_id: threadId,
        rfc_message_id: msg.rfcMessageId ?? null,
        in_reply_to: msg.inReplyTo ?? null,
        references_json: JSON.stringify(msg.references),
        from_addr: msg.from.address,
        from_name: msg.from.name,
        to_json: JSON.stringify(msg.to),
        to_text: formatAddressesToText(msg.to),
        cc_json: JSON.stringify(msg.cc),
        subject: msg.subject,
        snippet: msg.snippet,
        date: msg.date,
        size: msg.size,
        flags_json: JSON.stringify(msg.flags),
        has_attachments: msg.hasAttachments ? 1 : 0,
        headers_json: JSON.stringify(msg.headers),
        is_read: msg.isRead ? 1 : 0,
        is_starred: msg.isStarred ? 1 : 0,
        in_inbox: msg.inInbox ? 1 : 0,
        is_draft: msg.isDraft ? 1 : 0,
        is_sent: msg.isSent ? 1 : 0,
      });

      const folderId = folderIdMap?.get(msg.folderRemoteId);
      if (folderId !== undefined && msg.uid !== undefined) {
        const row = selectMsgId.get(accountId, msg.remoteId) as { id: number } | undefined;
        if (row) {
          upsertFolderLink.run(row.id, folderId, msg.uid);
        }
      }
    }

    for (const tid of touchedThreadIds) {
      recomputeThreadStats.run(tid);
    }
  });
  tx();
  return messages.length;
}

export function deleteMessageByRemoteId(
  db: MailDatabase,
  accountId: string,
  remoteId: string,
): void {
  const tx = db.transaction(() => {
    const row = db
      .prepare('SELECT thread_id FROM messages WHERE account_id = ? AND remote_id = ?')
      .get(accountId, remoteId) as { thread_id: number | null } | undefined;
    db.prepare('DELETE FROM messages WHERE account_id = ? AND remote_id = ?').run(
      accountId,
      remoteId,
    );
    if (row?.thread_id != null) {
      recomputeOrDeleteThread(db, row.thread_id);
    }
  });
  tx();
}

function recomputeOrDeleteThread(db: MailDatabase, threadId: number): void {
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS messageCount,
              SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unreadCount,
              MAX(date) AS lastDate
       FROM messages WHERE thread_id = ?`,
    )
    .get(threadId) as { messageCount: number; unreadCount: number | null; lastDate: number | null };

  if (stats.messageCount === 0) {
    db.prepare('DELETE FROM threads WHERE id = ?').run(threadId);
  } else {
    db.prepare(
      'UPDATE threads SET message_count = ?, unread_count = ?, last_date = COALESCE(?, last_date) WHERE id = ?',
    ).run(stats.messageCount, stats.unreadCount ?? 0, stats.lastDate, threadId);
  }
}

export function pruneAccountMessagesExcept(
  db: MailDatabase,
  accountId: string,
  keepRemoteIds: string[],
  minDate?: number,
): void {
  const tx = db.transaction(() => {
    const keepSet = new Set(keepRemoteIds);
    const existing = (
      minDate !== undefined
        ? db
            .prepare(
              'SELECT id, remote_id, thread_id FROM messages WHERE account_id = ? AND date >= ?',
            )
            .all(accountId, minDate)
        : db
            .prepare('SELECT id, remote_id, thread_id FROM messages WHERE account_id = ?')
            .all(accountId)
    ) as Array<{ id: number; remote_id: string; thread_id: number | null }>;

    const del = db.prepare('DELETE FROM messages WHERE id = ?');
    const touchedThreads = new Set<number>();
    for (const row of existing) {
      if (!keepSet.has(row.remote_id)) {
        del.run(row.id);
        if (row.thread_id !== null) {
          touchedThreads.add(row.thread_id);
        }
      }
    }
    for (const tid of touchedThreads) {
      recomputeOrDeleteThread(db, tid);
    }
  });
  tx();
}

export function clearFolderMessages(
  db: MailDatabase,
  accountId: string,
  folderRemoteId: string,
): void {
  const folder = db
    .prepare('SELECT id FROM folders WHERE account_id = ? AND remote_id = ?')
    .get(accountId, folderRemoteId) as { id: number } | undefined;
  if (!folder) {
    return;
  }
  const tx = db.transaction(() => {
    db.prepare(`
      DELETE FROM messages
      WHERE account_id = ?
        AND id IN (SELECT message_id FROM message_folders WHERE folder_id = ?)
    `).run(accountId, folder.id);
    db.prepare('DELETE FROM message_folders WHERE folder_id = ?').run(folder.id);
  });
  tx();
}

export function updateMessageFlagsByRemoteId(
  db: MailDatabase,
  accountId: string,
  remoteId: string,
  isRead: boolean,
  isStarred: boolean,
  flags: string[],
): void {
  db.prepare(`
    UPDATE messages
    SET is_read = ?, is_starred = ?, flags_json = ?
    WHERE account_id = ? AND remote_id = ?
  `).run(isRead ? 1 : 0, isStarred ? 1 : 0, JSON.stringify(flags), accountId, remoteId);
}

export function listInboxMessages(
  db: MailDatabase,
  accountId?: string | null,
  limit = 5000,
): MessageListItem[] {
  const sql = accountId
    ? `
      SELECT id, account_id AS accountId, remote_id AS remoteId, thread_id AS threadId,
        from_addr AS fromAddr, from_name AS fromName, subject, snippet, date,
        is_read AS isRead, is_starred AS isStarred, has_attachments AS hasAttachments
      FROM messages
      WHERE in_inbox = 1 AND account_id = ?
      ORDER BY date DESC, id DESC
      LIMIT ?
    `
    : `
      SELECT id, account_id AS accountId, remote_id AS remoteId, thread_id AS threadId,
        from_addr AS fromAddr, from_name AS fromName, subject, snippet, date,
        is_read AS isRead, is_starred AS isStarred, has_attachments AS hasAttachments
      FROM messages
      WHERE in_inbox = 1
      ORDER BY date DESC, id DESC
      LIMIT ?
    `;

  const rows = (
    accountId ? db.prepare(sql).all(accountId, limit) : db.prepare(sql).all(limit)
  ) as Array<
    Omit<MessageListItem, 'isRead' | 'isStarred' | 'hasAttachments'> & {
      isRead: number;
      isStarred: number;
      hasAttachments: number;
    }
  >;

  return rows.map((row) => ({
    ...row,
    isRead: row.isRead === 1,
    isStarred: row.isStarred === 1,
    hasAttachments: row.hasAttachments === 1,
  }));
}

export interface RawMessageRow {
  id: number;
  account_id: string;
  remote_id: string;
  thread_id: number | null;
  from_addr: string;
  from_name: string;
  to_json: string;
  cc_json: string;
  subject: string;
  snippet: string;
  date: number;
  body_text: string | null;
  body_html: string | null;
  is_read: number;
  is_starred: number;
  has_attachments: number;
}

export function getMessageRow(db: MailDatabase, messageId: number): RawMessageRow | null {
  return (
    (db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as
      | RawMessageRow
      | undefined) ?? null
  );
}

export function listMessageAttachments(db: MailDatabase, messageId: number): AttachmentInfo[] {
  return db
    .prepare(
      `SELECT id, message_id AS messageId, filename, mime, size, content_id AS contentId, part_id AS partId
       FROM attachments WHERE message_id = ? ORDER BY id ASC`,
    )
    .all(messageId) as AttachmentInfo[];
}

export interface StoredAttachmentRow extends AttachmentInfo {
  localPath: string | null;
  accountId: string;
  remoteId: string;
}

export function getAttachmentWithMessage(
  db: MailDatabase,
  attachmentId: number,
): StoredAttachmentRow | null {
  return (
    (db
      .prepare(
        `SELECT a.id, a.message_id AS messageId, a.filename, a.mime, a.size,
                a.content_id AS contentId, a.part_id AS partId, a.local_path AS localPath,
                m.account_id AS accountId, m.remote_id AS remoteId
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
         WHERE a.id = ?`,
      )
      .get(attachmentId) as StoredAttachmentRow | undefined) ?? null
  );
}

export function updateAttachmentLocalPath(
  db: MailDatabase,
  attachmentId: number,
  localPath: string,
): void {
  db.prepare('UPDATE attachments SET local_path = ? WHERE id = ?').run(localPath, attachmentId);
}

export function saveMessageBody(
  db: MailDatabase,
  messageId: number,
  parsed: ParsedBody,
  localPathsByPartId: Record<string, string> = {},
): void {
  const snippet = (parsed.bodyText ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const storedBodyText = parsed.bodyText ?? (parsed.bodyHtml === null ? '' : null);

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE messages
      SET body_text = ?,
          body_html = ?,
          has_attachments = ?,
          snippet = CASE WHEN snippet = '' AND ? != '' THEN ? ELSE snippet END
      WHERE id = ?
    `).run(
      storedBodyText,
      parsed.bodyHtml,
      parsed.attachments.length > 0 ? 1 : 0,
      snippet,
      snippet,
      messageId,
    );

    db.prepare('DELETE FROM attachments WHERE message_id = ?').run(messageId);
    const insertAtt = db.prepare(`
      INSERT INTO attachments (message_id, filename, mime, size, content_id, part_id, local_path)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const att of parsed.attachments) {
      insertAtt.run(
        messageId,
        att.filename,
        att.mime,
        att.size,
        att.contentId,
        att.partId,
        localPathsByPartId[att.partId] ?? null,
      );
    }
  });
  tx();
}

export function getUnfetchedTopInboxMessageIds(
  db: MailDatabase,
  accountId: string,
  limit = 50,
): number[] {
  const rows = db
    .prepare(
      `SELECT id FROM messages
       WHERE account_id = ? AND in_inbox = 1 AND body_text IS NULL AND body_html IS NULL
       ORDER BY date DESC, id DESC
       LIMIT ?`,
    )
    .all(accountId, limit) as Array<{ id: number }>;
  return rows.map((r) => r.id);
}

export function toMessageDetail(
  row: RawMessageRow,
  attachments: AttachmentInfo[],
  cidMap: Record<string, string> = {},
): MessageDetail {
  const parseAddrs = (raw: string): EmailAddress[] => {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as EmailAddress[]) : [];
    } catch {
      return [];
    }
  };
  return {
    id: row.id,
    accountId: row.account_id,
    remoteId: row.remote_id,
    threadId: row.thread_id,
    fromAddr: row.from_addr,
    fromName: row.from_name,
    to: parseAddrs(row.to_json),
    cc: parseAddrs(row.cc_json),
    subject: row.subject,
    snippet: row.snippet,
    date: row.date,
    isRead: row.is_read === 1,
    isStarred: row.is_starred === 1,
    hasAttachments: row.has_attachments === 1,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    attachments,
    cidMap,
  };
}
