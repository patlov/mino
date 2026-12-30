import {
  DEFAULT_FLAG_COLOR,
  extractFlagColorFromImapFlags,
  type FlagColor,
  hasAppleMailFlagColorBits,
  isFlagColor,
} from '../../shared/flags.js';
import type {
  AccountSummary,
  AttachmentInfo,
  BucketSource,
  ComposeAttachmentInput,
  ComposeDraftInput,
  ContactSuggestion,
  DraftRecord,
  HealthResponse,
  MailboxFolderView,
  MessageDetail,
  MessageListItem,
  MoveSenderInput,
  StackedInboxData,
  StackGroupItem,
  StackRow,
  ThreadListItem,
  ThreadParticipant,
  TlsMode,
} from '../../shared/ipc.js';
import { extractAllThreadsIntelligence, getExtractionsByThreadIds } from '../agent/extractor.js';
import {
  type ClassifierMessage,
  classify,
  extractDomain,
  type SenderStatsMap,
  type StackOverrideEntry,
} from '../classify/index.js';
import type {
  EmailAddress,
  FolderInfo,
  OutboxOp,
  ParsedBody,
  RawMessage,
  SyncState,
} from '../providers/types.js';
import { computeJwzThreads, type ThreadableMessage } from '../sync/threading.js';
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
  kind: 'gmail' | 'imap' | 'microsoft';
  email: string;
  display_name: string;
  signature: string;
  imap_host: string | null;
  imap_port: number | null;
  smtp_host: string | null;
  smtp_port: number | null;
  tls_mode: TlsMode | null;
  sync_state: string;
  created_at: number;
}

function mapAccountRow(row: AccountDbRow, unreadCount = 0): StoredAccount {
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
    signature: row.signature ?? '',
    unreadCount,
    imapHost: row.imap_host,
    imapPort: row.imap_port,
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    tlsMode: row.tls_mode,
    createdAt: row.created_at,
    syncState,
  };
}

function getPersonalUnreadByAccount(db: MailDatabase): Map<string, number> {
  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT t.account_id AS accountId, COUNT(*) AS cnt
       FROM threads t
       WHERE t.bucket = 'personal'
         AND t.unread_count > 0
         AND (t.snoozed_until IS NULL OR t.snoozed_until <= ?)
         AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_draft = 0)
       GROUP BY t.account_id`,
    )
    .all(now) as Array<{ accountId: string; cnt: number }>;
  return new Map(rows.map((r) => [r.accountId, r.cnt]));
}

export function getPersonalUnreadTotal(db: MailDatabase): number {
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM threads t
       WHERE t.bucket = 'personal'
         AND t.unread_count > 0
         AND (t.snoozed_until IS NULL OR t.snoozed_until <= ?)
         AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_draft = 0)`,
    )
    .get(now) as { cnt: number };
  return row.cnt;
}

export function listAccounts(db: MailDatabase): StoredAccount[] {
  const rows = db.prepare('SELECT * FROM accounts ORDER BY created_at ASC').all() as AccountDbRow[];
  const unreadMap = getPersonalUnreadByAccount(db);
  return rows.map((row) => mapAccountRow(row, unreadMap.get(row.id) ?? 0));
}

export function getAccount(db: MailDatabase, accountId: string): StoredAccount | null {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as
    | AccountDbRow
    | undefined;
  if (!row) return null;
  const unreadMap = getPersonalUnreadByAccount(db);
  return mapAccountRow(row, unreadMap.get(row.id) ?? 0);
}

export function updateAccountSignature(
  db: MailDatabase,
  accountId: string,
  signature: string,
): StoredAccount | null {
  db.prepare('UPDATE accounts SET signature = ? WHERE id = ?').run(signature, accountId);
  return getAccount(db, accountId);
}

export function insertAccount(
  db: MailDatabase,
  account: {
    id: string;
    kind: 'gmail' | 'imap' | 'microsoft';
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
    signature: '',
    unreadCount: 0,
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
      is_read, is_starred, flag_color, in_inbox, is_draft, is_sent
    ) VALUES (
      @account_id, @remote_id, @thread_id, @rfc_message_id, @in_reply_to, @references_json,
      @from_addr, @from_name, @to_json, @to_text, @cc_json, @subject, @snippet,
      @date, @size, @flags_json, @has_attachments, @headers_json,
      @is_read, @is_starred, @flag_color, @in_inbox, @is_draft, @is_sent
    )
    ON CONFLICT (account_id, remote_id) DO UPDATE SET
      thread_id = COALESCE(excluded.thread_id, messages.thread_id),
      flags_json = excluded.flags_json,
      headers_json = excluded.headers_json,
      is_read = excluded.is_read,
      is_starred = excluded.is_starred,
      flag_color = CASE
        WHEN excluded.is_starred = 0 THEN NULL
        WHEN @has_remote_flag_color = 1 THEN excluded.flag_color
        ELSE COALESCE(messages.flag_color, excluded.flag_color, 'red')
      END,
      in_inbox = excluded.in_inbox,
      is_draft = excluded.is_draft,
      is_sent = excluded.is_sent,
      snippet = CASE WHEN excluded.snippet != '' THEN excluded.snippet ELSE messages.snippet END
  `);

  const selectMsgId = db.prepare('SELECT id FROM messages WHERE account_id = ? AND remote_id = ?');
  const selectFolderByRemoteId = db.prepare(
    'SELECT id FROM folders WHERE account_id = ? AND remote_id = ?',
  );
  const insertAutoFolder = db.prepare(`
    INSERT INTO folders (account_id, remote_id, role, name)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (account_id, remote_id) DO NOTHING
  `);
  const deleteMsgFolders = db.prepare('DELETE FROM message_folders WHERE message_id = ?');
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
        flag_color: extractFlagColorFromImapFlags(msg.flags, msg.isStarred),
        has_remote_flag_color: hasAppleMailFlagColorBits(msg.flags) ? 1 : 0,
        in_inbox: msg.inInbox ? 1 : 0,
        is_draft: msg.isDraft ? 1 : 0,
        is_sent: msg.isSent ? 1 : 0,
      });

      let folderId = folderIdMap?.get(msg.folderRemoteId);
      if (folderId === undefined && msg.folderRemoteId) {
        let fRow = selectFolderByRemoteId.get(accountId, msg.folderRemoteId) as
          | { id: number }
          | undefined;
        if (!fRow && msg.folderRole) {
          insertAutoFolder.run(accountId, msg.folderRemoteId, msg.folderRole, msg.folderRemoteId);
          fRow = selectFolderByRemoteId.get(accountId, msg.folderRemoteId) as
            | { id: number }
            | undefined;
        }
        folderId = fRow?.id;
      }
      if (folderId !== undefined) {
        const row = selectMsgId.get(accountId, msg.remoteId) as { id: number } | undefined;
        if (row) {
          deleteMsgFolders.run(row.id);
          upsertFolderLink.run(row.id, folderId, msg.uid ?? 0);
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
       FROM messages WHERE thread_id = ? AND is_draft = 0`,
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
              'SELECT id, remote_id, thread_id FROM messages WHERE account_id = ? AND is_draft = 0 AND date >= ?',
            )
            .all(accountId, minDate)
        : db
            .prepare(
              'SELECT id, remote_id, thread_id FROM messages WHERE account_id = ? AND is_draft = 0',
            )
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
  const remoteColor = extractFlagColorFromImapFlags(flags, isStarred);
  const hasColorBits = hasAppleMailFlagColorBits(flags);
  db.prepare(`
    UPDATE messages
    SET is_read = ?,
        is_starred = ?,
        flag_color = CASE
          WHEN ? = 0 THEN NULL
          WHEN ? = 1 THEN ?
          ELSE COALESCE(flag_color, ?, 'red')
        END,
        flags_json = ?
    WHERE account_id = ? AND remote_id = ?
  `).run(
    isRead ? 1 : 0,
    isStarred ? 1 : 0,
    isStarred ? 1 : 0,
    hasColorBits ? 1 : 0,
    remoteColor,
    remoteColor ?? DEFAULT_FLAG_COLOR,
    JSON.stringify(flags),
    accountId,
    remoteId,
  );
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
  flag_color?: string | null;
  has_attachments: number;
  headers_json?: string;
  rfc_message_id?: string | null;
  references_json?: string;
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

function buildCleanSnippet(bodyText: string | null, bodyHtml: string | null): string {
  const cleanPlain = (raw: string): string =>
    raw
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      // Strip leaked CSS font/rule fragments if a mail client dumped raw CSS into text/plain
      .replace(/[a-z0-9.#_-]+\s*\{[^}]{0,400}\}/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const fromText = bodyText ? cleanPlain(bodyText) : '';
  if (fromText) {
    return fromText.slice(0, 160);
  }
  const fromHtml = bodyHtml ? cleanPlain(bodyHtml) : '';
  return fromHtml.slice(0, 160);
}

export function mergeMessageHeaders(
  db: MailDatabase,
  messageId: number,
  extraHeaders: Record<string, string | string[]>,
): Record<string, string | string[]> {
  const keys = Object.keys(extraHeaders);
  const existingRow = db.prepare('SELECT headers_json FROM messages WHERE id = ?').get(messageId) as
    | { headers_json?: string | null }
    | undefined;
  let merged: Record<string, string | string[]> = {};
  if (existingRow?.headers_json) {
    try {
      const parsed = JSON.parse(existingRow.headers_json);
      if (parsed && typeof parsed === 'object') {
        merged = { ...(parsed as Record<string, string | string[]>) };
      }
    } catch {
      merged = {};
    }
  }
  if (keys.length === 0) {
    return merged;
  }
  let changed = false;
  for (const [k, v] of Object.entries(extraHeaders)) {
    const lower = k.toLowerCase();
    if (!(lower in merged)) {
      merged[lower] = v;
      changed = true;
    }
  }
  if (changed) {
    db.prepare('UPDATE messages SET headers_json = ? WHERE id = ?').run(
      JSON.stringify(merged),
      messageId,
    );
  }
  return merged;
}

export function saveMessageBody(
  db: MailDatabase,
  messageId: number,
  parsed: ParsedBody,
  localPathsByPartId: Record<string, string> = {},
): void {
  const snippet = buildCleanSnippet(parsed.bodyText, parsed.bodyHtml);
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

    if (parsed.extraHeaders && Object.keys(parsed.extraHeaders).length > 0) {
      mergeMessageHeaders(db, messageId, parsed.extraHeaders);
    }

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
    flagColor:
      row.is_starred === 1
        ? isFlagColor(row.flag_color)
          ? row.flag_color
          : DEFAULT_FLAG_COLOR
        : null,
    hasAttachments: row.has_attachments === 1,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    attachments,
    cidMap,
  };
}

export function rebuildImapThreads(db: MailDatabase, accountId: string): number {
  const rows = db
    .prepare(
      `SELECT id, rfc_message_id, in_reply_to, references_json, subject, date, from_addr, from_name, in_inbox, is_sent
       FROM messages
       WHERE account_id = ? AND is_draft = 0
       ORDER BY date ASC, id ASC`,
    )
    .all(accountId) as Array<{
    id: number;
    rfc_message_id: string | null;
    in_reply_to: string | null;
    references_json: string;
    subject: string;
    date: number;
    from_addr: string;
    from_name: string;
    in_inbox: number;
    is_sent: number;
  }>;

  // Deduplicate IMAP folder copies (e.g. INBOX + [Gmail]/All Mail) by normalized RFC Message-ID,
  // preferring the INBOX copy, then non-sent copy, then lowest id.
  const bestByRfcId = new Map<string, (typeof rows)[number]>();
  const dedupedRows: typeof rows = [];
  const duplicateMsgIds: number[] = [];

  for (const r of rows) {
    const normId = r.rfc_message_id?.trim().toLowerCase();
    if (!normId) {
      dedupedRows.push(r);
      continue;
    }
    const prev = bestByRfcId.get(normId);
    if (!prev) {
      bestByRfcId.set(normId, r);
    } else {
      const rBetter =
        r.in_inbox > prev.in_inbox || (r.in_inbox === prev.in_inbox && r.is_sent < prev.is_sent);
      if (rBetter) {
        duplicateMsgIds.push(prev.id);
        bestByRfcId.set(normId, r);
      } else {
        duplicateMsgIds.push(r.id);
      }
    }
  }
  for (const r of bestByRfcId.values()) {
    dedupedRows.push(r);
  }
  dedupedRows.sort((a, b) => a.date - b.date || a.id - b.id);

  const threadable: ThreadableMessage[] = dedupedRows.map((r) => {
    let references: string[] = [];
    try {
      const parsed = JSON.parse(r.references_json);
      if (Array.isArray(parsed)) references = parsed as string[];
    } catch {
      references = [];
    }
    return {
      id: r.id,
      rfcMessageId: r.rfc_message_id,
      inReplyTo: r.in_reply_to,
      references,
      subject: r.subject,
      date: r.date,
      fromAddr: r.from_addr,
      fromName: r.from_name,
    };
  });

  const computed = computeJwzThreads(threadable, 30);

  const upsertThread = db.prepare(`
    INSERT INTO threads (account_id, remote_thread_id, subject, last_date, unread_count, message_count, participants_json)
    VALUES (?, ?, ?, ?, 0, 0, ?)
    ON CONFLICT (account_id, remote_thread_id) DO UPDATE SET
      subject = excluded.subject,
      last_date = excluded.last_date,
      participants_json = excluded.participants_json
  `);
  const selectThreadId = db.prepare(
    'SELECT id FROM threads WHERE account_id = ? AND remote_thread_id = ?',
  );
  const assignMsgThread = db.prepare('UPDATE messages SET thread_id = ? WHERE id = ?');

  const activeThreadIds = new Set<number>();

  const tx = db.transaction(() => {
    // Detach drafts and duplicate folder copies from threads.
    db.prepare('UPDATE messages SET thread_id = NULL WHERE account_id = ? AND is_draft = 1').run(
      accountId,
    );
    for (const dupId of duplicateMsgIds) {
      assignMsgThread.run(null, dupId);
    }

    // Pass 1: upsert all threads and reassign every message before computing counts.
    for (const thread of computed) {
      upsertThread.run(
        accountId,
        thread.key,
        thread.subject,
        thread.lastDate,
        JSON.stringify(thread.participants),
      );
      const tRow = selectThreadId.get(accountId, thread.key) as { id: number } | undefined;
      if (!tRow) continue;
      activeThreadIds.add(tRow.id);
      for (const msgId of thread.messageIds) {
        assignMsgThread.run(tRow.id, msgId);
      }
    }

    // Pass 2: recompute stats for every active thread once all reassignments are done.
    for (const tid of activeThreadIds) {
      recomputeOrDeleteThread(db, tid);
    }

    // Remove threads no longer referenced by any message in this account.
    const existingThreads = db
      .prepare('SELECT id FROM threads WHERE account_id = ?')
      .all(accountId) as Array<{ id: number }>;
    const delThread = db.prepare('DELETE FROM threads WHERE id = ?');
    for (const row of existingThreads) {
      if (!activeThreadIds.has(row.id)) {
        delThread.run(row.id);
      }
    }
  });
  tx();
  return computed.length;
}

export function refreshSenderStats(
  db: MailDatabase,
  accountId: string,
  accountEmail: string,
): void {
  const normalizedSelf = accountEmail.trim().toLowerCase();

  const received = db
    .prepare(
      `SELECT LOWER(from_addr) AS addr,
              MAX(from_name) AS displayName,
              COUNT(*) AS receivedCount,
              MAX(date) AS lastSeen
       FROM messages
       WHERE account_id = ? AND thread_id IS NOT NULL AND is_draft = 0 AND from_addr != '' AND is_sent = 0 AND LOWER(from_addr) != ?
       GROUP BY LOWER(from_addr)`,
    )
    .all(accountId, normalizedSelf) as Array<{
    addr: string;
    displayName: string;
    receivedCount: number;
    lastSeen: number;
  }>;

  // Senders the user has replied to in any thread containing a non-draft sent message.
  const replied = db
    .prepare(
      `SELECT LOWER(m.from_addr) AS addr, COUNT(DISTINCT m.thread_id) AS repliedThreads
       FROM messages m
       WHERE m.account_id = ?
         AND m.thread_id IS NOT NULL
         AND m.is_draft = 0
         AND m.is_sent = 0
         AND LOWER(m.from_addr) != ?
         AND EXISTS (
           SELECT 1 FROM messages s
           WHERE s.thread_id = m.thread_id
             AND s.is_draft = 0
             AND (s.is_sent = 1 OR LOWER(s.from_addr) = ?)
         )
       GROUP BY LOWER(m.from_addr)`,
    )
    .all(accountId, normalizedSelf, normalizedSelf) as Array<{
    addr: string;
    repliedThreads: number;
  }>;

  const repliedMap = new Map(replied.map((r) => [r.addr, r.repliedThreads]));

  const upsertSender = db.prepare(`
    INSERT INTO senders (address, domain, display_name, user_replied_count, received_count, last_seen)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (address) DO UPDATE SET
      display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE senders.display_name END,
      user_replied_count = MAX(senders.user_replied_count, excluded.user_replied_count),
      received_count = MAX(senders.received_count, excluded.received_count),
      last_seen = MAX(senders.last_seen, excluded.last_seen)
  `);

  const tx = db.transaction(() => {
    for (const row of received) {
      const domain = extractDomain(row.addr);
      upsertSender.run(
        row.addr,
        domain,
        row.displayName || '',
        repliedMap.get(row.addr) ?? 0,
        row.receivedCount,
        row.lastSeen,
      );
    }
  });
  tx();
}

export function loadSenderStatsMap(db: MailDatabase): SenderStatsMap {
  const rows = db
    .prepare('SELECT address, user_replied_count, received_count FROM senders')
    .all() as Array<{
    address: string;
    user_replied_count: number;
    received_count: number;
  }>;
  const map: SenderStatsMap = {};
  for (const row of rows) {
    map[row.address.toLowerCase()] = {
      userRepliedCount: row.user_replied_count,
      receivedCount: row.received_count,
    };
  }
  return map;
}

export function loadStackOverrides(db: MailDatabase): StackOverrideEntry[] {
  return db
    .prepare(
      'SELECT match_kind AS matchKind, match_value AS matchValue, bucket FROM stack_overrides ORDER BY created_at DESC',
    )
    .all() as StackOverrideEntry[];
}

export function upsertStackOverride(db: MailDatabase, input: MoveSenderInput): void {
  const normalizedValue = input.matchValue.trim().toLowerCase().replace(/^@/, '');
  if (!normalizedValue) {
    throw new Error('Override match value cannot be empty');
  }
  db.prepare(`
    INSERT INTO stack_overrides (match_kind, match_value, bucket, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (match_kind, match_value) DO UPDATE SET
      bucket = excluded.bucket,
      created_at = excluded.created_at
  `).run(input.matchKind, normalizedValue, input.bucket, Date.now());
}

export function classifyAccountThreads(db: MailDatabase, accountId: string): number {
  const account = getAccount(db, accountId);
  if (!account) {
    return 0;
  }
  const allAccounts = listAccounts(db);
  const userAddresses = allAccounts.map((a) => a.email.toLowerCase());
  const senderStats = loadSenderStatsMap(db);
  const overrides = loadStackOverrides(db);

  const threadRows = db
    .prepare('SELECT id, subject FROM threads WHERE account_id = ?')
    .all(accountId) as Array<{ id: number; subject: string }>;

  const msgStmt = db.prepare(`
    SELECT from_addr, from_name, subject, snippet, body_text, is_sent, headers_json, flags_json
    FROM messages WHERE thread_id = ? ORDER BY date ASC, id ASC
  `);
  const updateThread = db.prepare(`
    UPDATE threads
    SET bucket = ?, bucket_source = ?, bucket_reasons_json = ?, participants_json = ?
    WHERE id = ?
  `);

  let updated = 0;
  const tx = db.transaction(() => {
    for (const thread of threadRows) {
      const msgRows = msgStmt.all(thread.id) as Array<{
        from_addr: string;
        from_name: string;
        subject: string;
        snippet: string;
        body_text: string | null;
        is_sent: number;
        headers_json: string;
        flags_json: string;
      }>;
      if (msgRows.length === 0) continue;

      const participants: ThreadParticipant[] = [];
      const seenAddr = new Set<string>();

      const messages: ClassifierMessage[] = msgRows.map((m) => {
        const lower = m.from_addr.trim().toLowerCase();
        if (lower && !seenAddr.has(lower)) {
          seenAddr.add(lower);
          participants.push({ name: m.from_name, address: lower });
        }
        let headers: Record<string, string | string[]> = {};
        try {
          headers = JSON.parse(m.headers_json) as Record<string, string | string[]>;
        } catch {
          headers = {};
        }
        let flags: string[] = [];
        try {
          flags = JSON.parse(m.flags_json) as string[];
        } catch {
          flags = [];
        }
        const gmailCategories = flags.filter((f) => f.startsWith('CATEGORY_'));
        return {
          fromAddr: m.from_addr,
          fromName: m.from_name,
          subject: m.subject,
          snippet: m.snippet,
          bodyText: m.body_text,
          isSent: m.is_sent === 1,
          headers,
          gmailCategories,
        };
      });

      const result = classify(
        {
          accountEmail: account.email,
          userAddresses,
          subject: thread.subject,
          messages,
        },
        senderStats,
        overrides,
      );

      updateThread.run(
        result.bucket,
        result.source,
        JSON.stringify(result.reasons),
        JSON.stringify(participants),
        thread.id,
      );
      updated += 1;
    }
  });
  tx();
  return updated;
}

export function classifyAllThreads(db: MailDatabase): number {
  let total = 0;
  for (const account of listAccounts(db)) {
    total += classifyAccountThreads(db, account.id);
  }
  extractAllThreadsIntelligence(db);
  return total;
}

export interface ThreadMetaRow {
  id: number;
  account_id: string;
  subject: string;
  bucket: string;
  bucket_source: BucketSource;
  bucket_reasons_json: string;
  snoozed_until: number | null;
}

export function getThreadRow(db: MailDatabase, threadId: number): ThreadMetaRow | null {
  return (
    (db
      .prepare(
        'SELECT id, account_id, subject, bucket, bucket_source, bucket_reasons_json, snoozed_until FROM threads WHERE id = ?',
      )
      .get(threadId) as ThreadMetaRow | undefined) ?? null
  );
}

export function listThreadMessageIds(db: MailDatabase, threadId: number): number[] {
  const rows = db
    .prepare(
      'SELECT id FROM messages WHERE thread_id = ? AND is_draft = 0 ORDER BY date ASC, id ASC',
    )
    .all(threadId) as Array<{ id: number }>;
  return rows.map((r) => r.id);
}

export function listInboxThreads(db: MailDatabase, accountId?: string | null): StackedInboxData {
  const now = Date.now();
  const whereAccount = accountId ? 'AND t.account_id = ?' : '';
  const sql = `
    SELECT
      t.id,
      t.account_id AS accountId,
      t.subject,
      t.last_date AS lastDate,
      t.unread_count AS unreadCount,
      t.message_count AS messageCount,
      t.participants_json AS participantsJson,
      t.bucket,
      t.bucket_source AS bucketSource,
      t.bucket_reasons_json AS bucketReasonsJson,
      t.snoozed_until AS snoozedUntil,
      (SELECT MAX(m.is_starred) FROM messages m WHERE m.thread_id = t.id) AS isStarred,
      (SELECT m.flag_color FROM messages m WHERE m.thread_id = t.id AND m.is_starred = 1 ORDER BY m.date DESC, m.id DESC LIMIT 1) AS flagColor,
      (SELECT MAX(m.has_attachments) FROM messages m WHERE m.thread_id = t.id) AS hasAttachments,
      (SELECT m.id FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS latestMessageId,
      (SELECT m.from_addr FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS fromAddr,
      (SELECT m.from_name FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS fromName,
      (SELECT m.snippet FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS snippet
    FROM threads t
    WHERE EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_draft = 0)
      AND (t.snoozed_until IS NULL OR t.snoozed_until <= ?)
      ${whereAccount}
    ORDER BY t.last_date DESC, t.id DESC
  `;

  const rows = (
    accountId ? db.prepare(sql).all(now, accountId) : db.prepare(sql).all(now)
  ) as Array<{
    id: number;
    accountId: string;
    subject: string;
    lastDate: number;
    unreadCount: number;
    messageCount: number;
    participantsJson: string;
    bucket: string;
    bucketSource: BucketSource;
    bucketReasonsJson: string;
    snoozedUntil: number | null;
    isStarred: number | null;
    flagColor: string | null;
    hasAttachments: number | null;
    latestMessageId: number | null;
    fromAddr: string | null;
    fromName: string | null;
    snippet: string | null;
  }>;

  const stacksMeta = listStacks(db);
  const stackMetaMap = new Map(stacksMeta.map((s) => [s.key, s]));
  const extractionsMap = getExtractionsByThreadIds(
    db,
    rows.map((r) => r.id),
  );

  const personal: ThreadListItem[] = [];
  const grouped = new Map<string, ThreadListItem[]>();

  for (const row of rows) {
    let participants: ThreadParticipant[] = [];
    try {
      participants = JSON.parse(row.participantsJson) as ThreadParticipant[];
    } catch {
      participants = [];
    }
    let bucketReasons: string[] = [];
    try {
      bucketReasons = JSON.parse(row.bucketReasonsJson) as string[];
    } catch {
      bucketReasons = [];
    }

    const item: ThreadListItem = {
      id: row.id,
      accountId: row.accountId,
      subject: row.subject || '(No subject)',
      snippet: row.snippet ?? '',
      lastDate: row.lastDate,
      unreadCount: row.unreadCount,
      messageCount: row.messageCount,
      isStarred: row.isStarred === 1,
      flagColor:
        row.isStarred === 1
          ? isFlagColor(row.flagColor)
            ? row.flagColor
            : DEFAULT_FLAG_COLOR
          : null,
      hasAttachments: row.hasAttachments === 1,
      fromAddr: row.fromAddr ?? '',
      fromName: row.fromName ?? '',
      participants,
      bucket: row.bucket,
      bucketSource: row.bucketSource,
      bucketReasons,
      latestMessageId: row.latestMessageId ?? 0,
      snoozedUntil: row.snoozedUntil ?? null,
      extraction: extractionsMap.get(row.id) ?? null,
    };

    if (item.bucket === 'personal' || !stackMetaMap.has(item.bucket)) {
      personal.push(item);
    } else {
      const list = grouped.get(item.bucket) ?? [];
      list.push(item);
      grouped.set(item.bucket, list);
    }
  }

  const stacks: StackGroupItem[] = [];
  for (const [key, threads] of grouped.entries()) {
    const meta = stackMetaMap.get(key);
    if (!meta || threads.length === 0) continue;
    const latest = threads[0];
    if (!latest) continue;
    const unreadCount = threads.reduce((sum, t) => sum + t.unreadCount, 0);
    stacks.push({
      key: meta.key,
      title: meta.title,
      icon: meta.icon,
      sortOrder: meta.sortOrder,
      unreadCount,
      threadCount: threads.length,
      lastDate: latest.lastDate,
      latestSender: latest.fromName || latest.fromAddr,
      latestSubject: latest.subject,
      threads,
    });
  }

  // Order stacks by most recent message descending.
  stacks.sort((a, b) => b.lastDate - a.lastDate || a.sortOrder - b.sortOrder);

  return { personal, stacks };
}

const DEFAULT_FOLDER_META: Record<
  'inbox' | 'archive' | 'trash' | 'spam',
  { remoteId: string; name: string }
> = {
  inbox: { remoteId: 'INBOX', name: 'Inbox' },
  archive: { remoteId: 'Archive', name: 'Archive' },
  trash: { remoteId: 'Trash', name: 'Trash' },
  spam: { remoteId: 'Junk', name: 'Junk' },
};

export function ensureAccountFolderId(
  db: MailDatabase,
  accountId: string,
  role: 'inbox' | 'archive' | 'trash' | 'spam',
): number {
  const existing = db
    .prepare('SELECT id FROM folders WHERE account_id = ? AND role = ? ORDER BY id ASC LIMIT 1')
    .get(accountId, role) as { id: number } | undefined;
  if (existing) {
    return existing.id;
  }
  const meta = DEFAULT_FOLDER_META[role];
  db.prepare(`
    INSERT INTO folders (account_id, remote_id, role, name)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (account_id, remote_id) DO UPDATE SET role = excluded.role
  `).run(accountId, meta.remoteId, role, meta.name);
  const created = db
    .prepare('SELECT id FROM folders WHERE account_id = ? AND remote_id = ?')
    .get(accountId, meta.remoteId) as { id: number };
  return created.id;
}

export function setMessageFolder(
  db: MailDatabase,
  messageId: number,
  folderId: number | null,
): void {
  if (folderId === null) {
    db.prepare('DELETE FROM message_folders WHERE message_id = ?').run(messageId);
    return;
  }
  const prev = db
    .prepare('SELECT uid FROM message_folders WHERE message_id = ? ORDER BY folder_id ASC LIMIT 1')
    .get(messageId) as { uid: number } | undefined;
  const uid = prev?.uid ?? 0;
  db.prepare('DELETE FROM message_folders WHERE message_id = ?').run(messageId);
  db.prepare('INSERT INTO message_folders (message_id, folder_id, uid) VALUES (?, ?, ?)').run(
    messageId,
    folderId,
    uid,
  );
}

interface ThreadListDbRow {
  id: number;
  accountId: string;
  subject: string;
  lastDate: number;
  unreadCount: number;
  messageCount: number;
  participantsJson: string;
  bucket: string;
  bucketSource: BucketSource;
  bucketReasonsJson: string;
  snoozedUntil: number | null;
  isStarred: number | null;
  flagColor: string | null;
  hasAttachments: number | null;
  latestMessageId: number | null;
  fromAddr: string | null;
  fromName: string | null;
  snippet: string | null;
}

function queryThreadListItems(
  db: MailDatabase,
  whereClause: string,
  accountId?: string | null,
  orderBy = 't.last_date DESC, t.id DESC',
): ThreadListItem[] {
  const whereAccount = accountId ? 'AND t.account_id = ?' : '';
  const sql = `
    SELECT
      t.id,
      t.account_id AS accountId,
      t.subject,
      t.last_date AS lastDate,
      t.unread_count AS unreadCount,
      t.message_count AS messageCount,
      t.participants_json AS participantsJson,
      t.bucket,
      t.bucket_source AS bucketSource,
      t.bucket_reasons_json AS bucketReasonsJson,
      t.snoozed_until AS snoozedUntil,
      (SELECT MAX(m.is_starred) FROM messages m WHERE m.thread_id = t.id) AS isStarred,
      (SELECT m.flag_color FROM messages m WHERE m.thread_id = t.id AND m.is_starred = 1 ORDER BY m.date DESC, m.id DESC LIMIT 1) AS flagColor,
      (SELECT MAX(m.has_attachments) FROM messages m WHERE m.thread_id = t.id) AS hasAttachments,
      (SELECT m.id FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS latestMessageId,
      (SELECT m.from_addr FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS fromAddr,
      (SELECT m.from_name FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS fromName,
      (SELECT m.snippet FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS snippet
    FROM threads t
    WHERE ${whereClause}
      ${whereAccount}
    ORDER BY ${orderBy}
  `;

  const rows = (
    accountId ? db.prepare(sql).all(accountId) : db.prepare(sql).all()
  ) as ThreadListDbRow[];

  const extractionsMap = getExtractionsByThreadIds(
    db,
    rows.map((r) => r.id),
  );

  return rows.map((row) => {
    let participants: ThreadParticipant[] = [];
    try {
      participants = JSON.parse(row.participantsJson) as ThreadParticipant[];
    } catch {
      participants = [];
    }
    let bucketReasons: string[] = [];
    try {
      bucketReasons = JSON.parse(row.bucketReasonsJson) as string[];
    } catch {
      bucketReasons = [];
    }
    return {
      id: row.id,
      accountId: row.accountId,
      subject: row.subject || '(No subject)',
      snippet: row.snippet ?? '',
      lastDate: row.lastDate,
      unreadCount: row.unreadCount,
      messageCount: row.messageCount,
      isStarred: row.isStarred === 1,
      flagColor:
        row.isStarred === 1
          ? isFlagColor(row.flagColor)
            ? row.flagColor
            : DEFAULT_FLAG_COLOR
          : null,
      hasAttachments: row.hasAttachments === 1,
      fromAddr: row.fromAddr ?? '',
      fromName: row.fromName ?? '',
      participants,
      bucket: row.bucket,
      bucketSource: row.bucketSource,
      bucketReasons,
      latestMessageId: row.latestMessageId ?? 0,
      snoozedUntil: row.snoozedUntil ?? null,
      extraction: extractionsMap.get(row.id) ?? null,
    };
  });
}

export function listStarredThreads(db: MailDatabase, accountId?: string | null): ThreadListItem[] {
  return queryThreadListItems(
    db,
    `EXISTS (
      SELECT 1 FROM messages m
      WHERE m.thread_id = t.id
        AND m.is_starred = 1
        AND m.is_draft = 0
        AND NOT EXISTS (
          SELECT 1 FROM message_folders mf
          JOIN folders f ON f.id = mf.folder_id
          WHERE mf.message_id = m.id AND f.role IN ('trash', 'spam')
        )
    )`,
    accountId,
  );
}

export function listFolderThreads(
  db: MailDatabase,
  folder: MailboxFolderView,
  accountId?: string | null,
): ThreadListItem[] {
  let whereClause: string;
  switch (folder) {
    case 'trash':
      whereClause = `EXISTS (
        SELECT 1 FROM messages m
        JOIN message_folders mf ON mf.message_id = m.id
        JOIN folders f ON f.id = mf.folder_id
        WHERE m.thread_id = t.id AND m.is_draft = 0 AND f.role = 'trash'
      )`;
      break;
    case 'spam':
      whereClause = `EXISTS (
        SELECT 1 FROM messages m
        JOIN message_folders mf ON mf.message_id = m.id
        JOIN folders f ON f.id = mf.folder_id
        WHERE m.thread_id = t.id AND m.is_draft = 0 AND f.role = 'spam'
      )`;
      break;
    case 'sent':
      whereClause = `EXISTS (
        SELECT 1 FROM messages m
        WHERE m.thread_id = t.id
          AND m.is_draft = 0
          AND m.is_sent = 1
          AND NOT EXISTS (
            SELECT 1 FROM message_folders mf
            JOIN folders f ON f.id = mf.folder_id
            WHERE mf.message_id = m.id AND f.role IN ('trash', 'spam')
          )
      )`;
      break;
    case 'archive':
      whereClause = `EXISTS (
        SELECT 1 FROM messages m
        WHERE m.thread_id = t.id
          AND m.is_draft = 0
          AND m.in_inbox = 0
          AND m.is_sent = 0
          AND NOT EXISTS (
            SELECT 1 FROM message_folders mf
            JOIN folders f ON f.id = mf.folder_id
            WHERE mf.message_id = m.id AND f.role IN ('trash', 'spam')
          )
      ) AND NOT EXISTS (
        SELECT 1 FROM messages m2
        WHERE m2.thread_id = t.id AND m2.in_inbox = 1 AND m2.is_draft = 0
      ) AND (t.snoozed_until IS NULL OR t.snoozed_until <= ${Date.now()})`;
      break;
    case 'snoozed':
      return queryThreadListItems(
        db,
        `t.snoozed_until IS NOT NULL AND t.snoozed_until > ${Date.now()} AND EXISTS (
          SELECT 1 FROM messages m
          WHERE m.thread_id = t.id
            AND m.is_draft = 0
            AND NOT EXISTS (
              SELECT 1 FROM message_folders mf
              JOIN folders f ON f.id = mf.folder_id
              WHERE mf.message_id = m.id AND f.role IN ('trash', 'spam')
            )
        )`,
        accountId,
        't.snoozed_until ASC, t.id DESC',
      );
  }

  return queryThreadListItems(db, whereClause, accountId);
}

export function snoozeThreadsLocal(db: MailDatabase, threadIds: number[], untilMs: number): number {
  if (threadIds.length === 0) return 0;
  const stmt = db.prepare('UPDATE threads SET snoozed_until = ? WHERE id = ?');
  let changed = 0;
  const tx = db.transaction(() => {
    for (const id of threadIds) {
      changed += stmt.run(untilMs, id).changes;
    }
  });
  tx();
  return changed;
}

export function unsnoozeThreadsLocal(db: MailDatabase, threadIds: number[]): number {
  if (threadIds.length === 0) return 0;
  const stmt = db.prepare('UPDATE threads SET snoozed_until = NULL WHERE id = ?');
  let changed = 0;
  const tx = db.transaction(() => {
    for (const id of threadIds) {
      changed += stmt.run(id).changes;
    }
  });
  tx();
  return changed;
}

export function wakeDueSnoozedThreads(db: MailDatabase, now = Date.now()): number[] {
  const due = db
    .prepare('SELECT id FROM threads WHERE snoozed_until IS NOT NULL AND snoozed_until <= ?')
    .all(now) as Array<{ id: number }>;
  if (due.length === 0) return [];

  const wokenIds = due.map((r) => r.id);
  const tx = db.transaction(() => {
    const clearSnooze = db.prepare(
      'UPDATE threads SET snoozed_until = NULL, last_date = MAX(last_date, ?) WHERE id = ?',
    );
    const markLatestUnread = db.prepare(`
      UPDATE messages
      SET is_read = 0, in_inbox = 1
      WHERE id = (
        SELECT id FROM messages
        WHERE thread_id = ? AND is_draft = 0
        ORDER BY date DESC, id DESC
        LIMIT 1
      )
    `);
    for (const threadId of wokenIds) {
      clearSnooze.run(now, threadId);
      markLatestUnread.run(threadId);
    }
    recomputeThreadsUnreadCounts(db, wokenIds);
  });
  tx();
  return wokenIds;
}

export function emptyFolderLocal(
  db: MailDatabase,
  folder: 'trash' | 'spam',
  accountId?: string | null,
): {
  deletedThreads: number;
  deletedMessages: number;
  remoteIdsByAccount: Map<string, string[]>;
} {
  const rows = (
    accountId
      ? db
          .prepare(
            `SELECT m.id, m.account_id AS accountId, m.remote_id AS remoteId, m.thread_id AS threadId
             FROM messages m
             JOIN message_folders mf ON mf.message_id = m.id
             JOIN folders f ON f.id = mf.folder_id
             WHERE f.role = ? AND m.is_draft = 0 AND m.account_id = ?`,
          )
          .all(folder, accountId)
      : db
          .prepare(
            `SELECT m.id, m.account_id AS accountId, m.remote_id AS remoteId, m.thread_id AS threadId
             FROM messages m
             JOIN message_folders mf ON mf.message_id = m.id
             JOIN folders f ON f.id = mf.folder_id
             WHERE f.role = ? AND m.is_draft = 0`,
          )
          .all(folder)
  ) as Array<{ id: number; accountId: string; remoteId: string; threadId: number | null }>;

  const remoteIdsByAccount = new Map<string, string[]>();
  if (rows.length === 0) {
    return { deletedThreads: 0, deletedMessages: 0, remoteIdsByAccount };
  }

  const threadIds = new Set<number>();
  for (const row of rows) {
    if (row.threadId !== null) threadIds.add(row.threadId);
    if (row.remoteId && !row.remoteId.startsWith('local-')) {
      const list = remoteIdsByAccount.get(row.accountId) ?? [];
      list.push(row.remoteId);
      remoteIdsByAccount.set(row.accountId, list);
    }
  }

  let deletedThreads = 0;
  const tx = db.transaction(() => {
    const delMsg = db.prepare('DELETE FROM messages WHERE id = ?');
    for (const row of rows) {
      delMsg.run(row.id);
    }
    const delEmptyThread = db.prepare(
      'DELETE FROM threads WHERE id = ? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id)',
    );
    const remainingThreadIds: number[] = [];
    for (const tid of threadIds) {
      const res = delEmptyThread.run(tid);
      if (res.changes > 0) {
        deletedThreads += 1;
      } else {
        remainingThreadIds.push(tid);
      }
    }
    if (remainingThreadIds.length > 0) {
      recomputeThreadsUnreadCounts(db, remainingThreadIds);
    }
  });
  tx();

  return {
    deletedThreads,
    deletedMessages: rows.length,
    remoteIdsByAccount,
  };
}

export function searchContacts(db: MailDatabase, rawQuery: string, limit = 8): ContactSuggestion[] {
  const q = rawQuery.trim().toLowerCase();
  const clampedLimit = Math.max(1, Math.min(25, Math.round(limit)));
  const candidates = new Map<string, ContactSuggestion>();

  // 1) Primary source: senders table (includes display_name, replied_count, received_count)
  const senderRows = (
    q
      ? db
          .prepare(
            `SELECT address, display_name AS displayName, user_replied_count AS repliedCount, received_count AS receivedCount
             FROM senders
             WHERE LOWER(address) LIKE ? OR LOWER(display_name) LIKE ?
             ORDER BY (user_replied_count * 10 + received_count) DESC, last_seen DESC
             LIMIT ?`,
          )
          .all(`%${q}%`, `%${q}%`, clampedLimit * 3)
      : db
          .prepare(
            `SELECT address, display_name AS displayName, user_replied_count AS repliedCount, received_count AS receivedCount
             FROM senders
             ORDER BY (user_replied_count * 10 + received_count) DESC, last_seen DESC
             LIMIT ?`,
          )
          .all(clampedLimit * 2)
  ) as Array<{
    address: string;
    displayName: string;
    repliedCount: number;
    receivedCount: number;
  }>;

  for (const row of senderRows) {
    const addr = row.address.trim().toLowerCase();
    if (!addr.includes('@')) continue;
    const name = row.displayName?.trim() ?? '';
    let score = row.repliedCount * 10 + row.receivedCount;
    if (q) {
      if (addr.startsWith(q) || name.toLowerCase().startsWith(q)) score += 100;
    }
    candidates.set(addr, { address: addr, name, score });
  }

  // 2) Supplement from messages (in case senders table hasn't indexed recent recipients/froms)
  if (candidates.size < clampedLimit) {
    const msgRows = (
      q
        ? db
            .prepare(
              `SELECT from_addr AS fromAddr, from_name AS fromName, to_json AS toJson, cc_json AS ccJson
               FROM messages
               WHERE LOWER(from_addr) LIKE ? OR LOWER(from_name) LIKE ? OR LOWER(to_text) LIKE ?
               ORDER BY date DESC
               LIMIT 60`,
            )
            .all(`%${q}%`, `%${q}%`, `%${q}%`)
        : db
            .prepare(
              `SELECT from_addr AS fromAddr, from_name AS fromName, to_json AS toJson, cc_json AS ccJson
               FROM messages
               ORDER BY date DESC
               LIMIT 60`,
            )
            .all()
    ) as Array<{ fromAddr: string; fromName: string; toJson: string; ccJson: string }>;

    const addEntry = (rawAddr: string, rawName: string, weight: number) => {
      const addr = rawAddr.trim().toLowerCase();
      if (!addr.includes('@')) return;
      const name = rawName.trim();
      if (q && !addr.includes(q) && !name.toLowerCase().includes(q)) return;
      const existing = candidates.get(addr);
      const prefixBoost = q && (addr.startsWith(q) || name.toLowerCase().startsWith(q)) ? 80 : 0;
      if (existing) {
        if (!existing.name && name) existing.name = name;
        existing.score += weight;
      } else {
        candidates.set(addr, { address: addr, name, score: weight + prefixBoost });
      }
    };

    for (const row of msgRows) {
      addEntry(row.fromAddr ?? '', row.fromName ?? '', 2);
      for (const jsonStr of [row.toJson, row.ccJson]) {
        try {
          const parsed = JSON.parse(jsonStr);
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (entry && typeof entry.address === 'string') {
                addEntry(entry.address, typeof entry.name === 'string' ? entry.name : '', 3);
              }
            }
          }
        } catch {
          // ignore malformed JSON
        }
      }
    }
  }

  return Array.from(candidates.values())
    .sort((a, b) => b.score - a.score || a.address.localeCompare(b.address))
    .slice(0, clampedLimit);
}

export function listStackInboxThreadIds(
  db: MailDatabase,
  stackKey: string,
  accountId?: string | null,
): number[] {
  const sql = accountId
    ? `SELECT t.id FROM threads t
       WHERE t.bucket = ? AND t.account_id = ?
         AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1)`
    : `SELECT t.id FROM threads t
       WHERE t.bucket = ?
         AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1)`;
  const rows = (
    accountId ? db.prepare(sql).all(stackKey, accountId) : db.prepare(sql).all(stackKey)
  ) as Array<{ id: number }>;
  return rows.map((r) => r.id);
}

export interface ActionMessageSnapshot {
  id: number;
  accountId: string;
  threadId: number;
  remoteId: string;
  inInbox: number;
  isRead: number;
  isStarred: number;
  flagColor: FlagColor | null;
  folderId: number | null;
  folderRole: string | null;
}

export function getMessagesForThreads(
  db: MailDatabase,
  threadIds: number[],
): ActionMessageSnapshot[] {
  if (threadIds.length === 0) {
    return [];
  }
  const placeholders = threadIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT m.id, m.account_id AS accountId, m.thread_id AS threadId, m.remote_id AS remoteId,
              m.in_inbox AS inInbox, m.is_read AS isRead, m.is_starred AS isStarred,
              m.flag_color AS flagColor,
              (SELECT mf.folder_id FROM message_folders mf WHERE mf.message_id = m.id ORDER BY mf.folder_id ASC LIMIT 1) AS folderId,
              (SELECT f.role FROM message_folders mf JOIN folders f ON f.id = mf.folder_id WHERE mf.message_id = m.id ORDER BY mf.folder_id ASC LIMIT 1) AS folderRole
       FROM messages m
       WHERE m.thread_id IN (${placeholders})`,
    )
    .all(...threadIds) as ActionMessageSnapshot[];
}

export function getMessageSnapshotById(
  db: MailDatabase,
  messageId: number,
): ActionMessageSnapshot | null {
  return (
    (db
      .prepare(
        `SELECT m.id, m.account_id AS accountId, m.thread_id AS threadId, m.remote_id AS remoteId,
                m.in_inbox AS inInbox, m.is_read AS isRead, m.is_starred AS isStarred,
                m.flag_color AS flagColor,
                (SELECT mf.folder_id FROM message_folders mf WHERE mf.message_id = m.id ORDER BY mf.folder_id ASC LIMIT 1) AS folderId,
                (SELECT f.role FROM message_folders mf JOIN folders f ON f.id = mf.folder_id WHERE mf.message_id = m.id ORDER BY mf.folder_id ASC LIMIT 1) AS folderRole
         FROM messages m
         WHERE m.id = ?`,
      )
      .get(messageId) as ActionMessageSnapshot | undefined) ?? null
  );
}

export function recomputeThreadsUnreadCounts(db: MailDatabase, threadIds: Iterable<number>): void {
  const stmt = db.prepare(`
    UPDATE threads
    SET unread_count = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id AND is_read = 0)
    WHERE id = ?
  `);
  for (const tid of threadIds) {
    stmt.run(tid);
  }
}

export interface OutboxRow {
  id: number;
  accountId: string;
  op: OutboxOp;
  attempts: number;
  lastError: string | null;
  createdAt: number;
}

export function enqueueOutboxOp(db: MailDatabase, accountId: string, op: OutboxOp): number {
  const info = db
    .prepare(
      'INSERT INTO outbox (account_id, op, payload, attempts, last_error, created_at) VALUES (?, ?, ?, 0, NULL, ?)',
    )
    .run(accountId, op.type, JSON.stringify(op), Date.now());
  return Number(info.lastInsertRowid);
}

export function listPendingOutboxOps(db: MailDatabase, accountId?: string): OutboxRow[] {
  const rows = (
    accountId
      ? db
          .prepare(
            'SELECT id, account_id, payload, attempts, last_error, created_at FROM outbox WHERE account_id = ? ORDER BY id ASC',
          )
          .all(accountId)
      : db
          .prepare(
            'SELECT id, account_id, payload, attempts, last_error, created_at FROM outbox ORDER BY id ASC',
          )
          .all()
  ) as Array<{
    id: number;
    account_id: string;
    payload: string;
    attempts: number;
    last_error: string | null;
    created_at: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    op: JSON.parse(r.payload) as OutboxOp,
    attempts: r.attempts,
    lastError: r.last_error,
    createdAt: r.created_at,
  }));
}

export function deleteOutboxOp(db: MailDatabase, outboxId: number): boolean {
  const info = db.prepare('DELETE FROM outbox WHERE id = ?').run(outboxId);
  return info.changes > 0;
}

export function recordOutboxFailure(
  db: MailDatabase,
  outboxId: number,
  errorMessage: string,
): void {
  db.prepare('UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?').run(
    errorMessage,
    outboxId,
  );
}

export function countPendingOutboxOps(db: MailDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM outbox').get() as { count: number };
  return row.count;
}

export function resetOutboxAttempts(db: MailDatabase, accountId: string): void {
  db.prepare('UPDATE outbox SET attempts = 0, last_error = NULL WHERE account_id = ?').run(
    accountId,
  );
}

export function remapMessageRemoteIds(
  db: MailDatabase,
  accountId: string,
  remoteIdMap: Record<string, string>,
): void {
  const entries = Object.entries(remoteIdMap);
  if (entries.length === 0) return;

  const updateMsg = db.prepare(
    'UPDATE messages SET remote_id = ? WHERE account_id = ? AND remote_id = ?',
  );
  const selectOutbox = db.prepare('SELECT id, payload FROM outbox WHERE account_id = ?');
  const updateOutbox = db.prepare('UPDATE outbox SET payload = ? WHERE id = ?');

  const tx = db.transaction(() => {
    for (const [oldId, newId] of entries) {
      updateMsg.run(newId, accountId, oldId);
    }
    const rows = selectOutbox.all(accountId) as Array<{ id: number; payload: string }>;
    for (const row of rows) {
      const op = JSON.parse(row.payload) as OutboxOp;
      let changed = false;
      const mappedIds = op.remoteIds.map((rid) => {
        const replacement = remoteIdMap[rid];
        if (replacement) {
          changed = true;
          return replacement;
        }
        return rid;
      });
      if (changed) {
        updateOutbox.run(JSON.stringify({ ...op, remoteIds: mappedIds }), row.id);
      }
    }
  });
  tx();
}

interface DraftDbRow {
  id: number;
  account_id: string;
  remote_id: string;
  thread_id: number | null;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  subject: string;
  body_text: string | null;
  body_html: string | null;
  headers_json: string;
  in_reply_to: string | null;
  references_json: string;
  date: number;
}

interface StoredDraftMeta {
  providerDraftId?: string | null;
  quotedText?: string;
  quotedHtml?: string;
  attachments?: ComposeAttachmentInput[];
}

function parseDraftMeta(raw: string): StoredDraftMeta {
  try {
    const parsed = JSON.parse(raw) as { _draftMeta?: StoredDraftMeta };
    return parsed?._draftMeta ?? {};
  } catch {
    return {};
  }
}

function parseAddressStrings(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === 'string' ? item : ((item as EmailAddress)?.address ?? '')))
      .filter((s) => s.length > 0);
  } catch {
    return [];
  }
}

function mapDraftRow(row: DraftDbRow): DraftRecord {
  let references: string[] = [];
  try {
    const parsed = JSON.parse(row.references_json);
    if (Array.isArray(parsed)) references = parsed as string[];
  } catch {
    references = [];
  }
  const meta = parseDraftMeta(row.headers_json);
  return {
    id: row.id,
    accountId: row.account_id,
    remoteId: row.remote_id,
    providerDraftId: meta.providerDraftId ?? null,
    threadId: row.thread_id,
    to: parseAddressStrings(row.to_json),
    cc: parseAddressStrings(row.cc_json),
    bcc: parseAddressStrings(row.bcc_json ?? '[]'),
    subject: row.subject,
    bodyText: row.body_text ?? '',
    bodyHtml: row.body_html ?? '',
    quotedText: meta.quotedText ?? '',
    quotedHtml: meta.quotedHtml ?? '',
    attachments: Array.isArray(meta.attachments) ? meta.attachments : [],
    inReplyTo: row.in_reply_to,
    references,
    updatedAt: row.date,
  };
}

export function listDrafts(db: MailDatabase, accountId?: string | null): DraftRecord[] {
  const rows = (
    accountId
      ? db
          .prepare(
            `SELECT id, account_id, remote_id, thread_id, to_json, cc_json, bcc_json, subject,
                    body_text, body_html, headers_json, in_reply_to, references_json, date
             FROM messages WHERE is_draft = 1 AND account_id = ?
             ORDER BY date DESC, id DESC`,
          )
          .all(accountId)
      : db
          .prepare(
            `SELECT id, account_id, remote_id, thread_id, to_json, cc_json, bcc_json, subject,
                    body_text, body_html, headers_json, in_reply_to, references_json, date
             FROM messages WHERE is_draft = 1
             ORDER BY date DESC, id DESC`,
          )
          .all()
  ) as DraftDbRow[];
  return rows.map(mapDraftRow);
}

export function getDraftRow(db: MailDatabase, draftId: number): DraftRecord | null {
  const row = db
    .prepare(
      `SELECT id, account_id, remote_id, thread_id, to_json, cc_json, bcc_json, subject,
              body_text, body_html, headers_json, in_reply_to, references_json, date
       FROM messages WHERE id = ? AND is_draft = 1`,
    )
    .get(draftId) as DraftDbRow | undefined;
  return row ? mapDraftRow(row) : null;
}

export function upsertLocalDraft(
  db: MailDatabase,
  input: ComposeDraftInput,
  fallbackRemoteId: string,
): DraftRecord {
  const now = Date.now();
  const toObjs = input.to.map((address) => ({ name: '', address }));
  const ccObjs = input.cc.map((address) => ({ name: '', address }));
  const bccObjs = (input.bcc ?? []).map((address) => ({ name: '', address }));
  const snippet = input.bodyText.replace(/\s+/g, ' ').trim().slice(0, 160);
  const refsJson = JSON.stringify(input.references ?? []);

  if (input.draftId) {
    const existing = getDraftRow(db, input.draftId);
    if (existing) {
      const headersJson = JSON.stringify({
        _draftMeta: {
          providerDraftId: existing.providerDraftId ?? null,
          quotedText: input.quotedText ?? existing.quotedText,
          quotedHtml: input.quotedHtml ?? existing.quotedHtml,
          attachments: input.attachments ?? existing.attachments,
        },
      });
      db.prepare(`
        UPDATE messages
        SET account_id = ?, thread_id = ?, to_json = ?, to_text = ?, cc_json = ?, bcc_json = ?,
            subject = ?, snippet = ?, body_text = ?, body_html = ?, headers_json = ?,
            has_attachments = ?, in_reply_to = ?, references_json = ?, date = ?
        WHERE id = ? AND is_draft = 1
      `).run(
        input.accountId,
        input.threadId ?? null,
        JSON.stringify(toObjs),
        input.to.join(', '),
        JSON.stringify(ccObjs),
        JSON.stringify(bccObjs),
        input.subject,
        snippet,
        input.bodyText,
        input.bodyHtml,
        headersJson,
        (input.attachments?.length ?? existing.attachments.length) > 0 ? 1 : 0,
        input.inReplyTo ?? null,
        refsJson,
        now,
        input.draftId,
      );
      const updated = getDraftRow(db, input.draftId);
      if (updated) return updated;
    }
  }

  const account = getAccount(db, input.accountId);
  const headersJson = JSON.stringify({
    _draftMeta: {
      providerDraftId: null,
      quotedText: input.quotedText ?? '',
      quotedHtml: input.quotedHtml ?? '',
      attachments: input.attachments ?? [],
    },
  });
  const info = db
    .prepare(`
      INSERT INTO messages (
        account_id, remote_id, thread_id, in_reply_to, references_json,
        from_addr, from_name, to_json, to_text, cc_json, bcc_json, subject, snippet,
        date, size, flags_json, has_attachments, headers_json,
        body_text, body_html, is_read, is_starred, in_inbox, is_draft, is_sent
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '["\\\\Draft"]', ?, ?, ?, ?, 1, 0, 0, 1, 0)
    `)
    .run(
      input.accountId,
      fallbackRemoteId,
      input.threadId ?? null,
      input.inReplyTo ?? null,
      refsJson,
      account?.email ?? '',
      account?.displayName ?? '',
      JSON.stringify(toObjs),
      input.to.join(', '),
      JSON.stringify(ccObjs),
      JSON.stringify(bccObjs),
      input.subject,
      snippet,
      now,
      (input.attachments?.length ?? 0) > 0 ? 1 : 0,
      headersJson,
      input.bodyText,
      input.bodyHtml,
    );

  const created = getDraftRow(db, Number(info.lastInsertRowid));
  if (!created) {
    throw new Error('Failed to persist local draft');
  }
  return created;
}

export function updateDraftRemoteId(
  db: MailDatabase,
  draftId: number,
  remoteId: string,
  providerDraftId?: string | null,
): void {
  const existing = getDraftRow(db, draftId);
  if (!existing) return;
  const headersJson = JSON.stringify({
    _draftMeta: {
      providerDraftId: providerDraftId ?? existing.providerDraftId ?? null,
      quotedText: existing.quotedText,
      quotedHtml: existing.quotedHtml,
      attachments: existing.attachments,
    },
  });
  db.prepare(
    'UPDATE messages SET remote_id = ?, headers_json = ? WHERE id = ? AND is_draft = 1',
  ).run(remoteId, headersJson, draftId);
}

export function deleteDraftRow(db: MailDatabase, draftId: number): void {
  db.prepare('DELETE FROM messages WHERE id = ? AND is_draft = 1').run(draftId);
}

export interface ReplySourceRow {
  id: number;
  account_id: string;
  thread_id: number | null;
  rfc_message_id: string | null;
  references_json: string;
  from_addr: string;
  from_name: string;
  to_json: string;
  cc_json: string;
  headers_json: string;
  subject: string;
  date: number;
  body_text: string | null;
  body_html: string | null;
}

export function getMessageForReply(db: MailDatabase, messageId: number): ReplySourceRow | null {
  return (
    (db
      .prepare(
        `SELECT id, account_id, thread_id, rfc_message_id, references_json,
                from_addr, from_name, to_json, cc_json, headers_json, subject, date, body_text, body_html
         FROM messages WHERE id = ?`,
      )
      .get(messageId) as ReplySourceRow | undefined) ?? null
  );
}

export function getThreadRemoteId(db: MailDatabase, threadId: number): string | null {
  const row = db.prepare('SELECT remote_thread_id FROM threads WHERE id = ?').get(threadId) as
    | { remote_thread_id: string | null }
    | undefined;
  return row?.remote_thread_id ?? null;
}

export function insertSentMessage(
  db: MailDatabase,
  params: {
    accountId: string;
    remoteId: string;
    rfcMessageId: string;
    threadId: number | null;
    inReplyTo: string | null;
    references: string[];
    fromAddr: string;
    fromName: string;
    to: string[];
    cc: string[];
    subject: string;
    bodyText: string;
    bodyHtml: string;
    hasAttachments: boolean;
  },
): number {
  const now = Date.now();
  const toObjs = params.to.map((address) => ({ name: '', address }));
  const ccObjs = params.cc.map((address) => ({ name: '', address }));
  const snippet = params.bodyText.replace(/\s+/g, ' ').trim().slice(0, 160);

  const tx = db.transaction(() => {
    const info = db
      .prepare(`
        INSERT INTO messages (
          account_id, remote_id, thread_id, rfc_message_id, in_reply_to, references_json,
          from_addr, from_name, to_json, to_text, cc_json, subject, snippet,
          date, size, flags_json, has_attachments, headers_json,
          body_text, body_html, is_read, is_starred, in_inbox, is_draft, is_sent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '["\\\\Seen"]', ?, '{}', ?, ?, 1, 0, 0, 0, 1)
      `)
      .run(
        params.accountId,
        params.remoteId,
        params.threadId,
        params.rfcMessageId,
        params.inReplyTo,
        JSON.stringify(params.references),
        params.fromAddr,
        params.fromName,
        JSON.stringify(toObjs),
        params.to.join(', '),
        JSON.stringify(ccObjs),
        params.subject,
        snippet,
        now,
        params.hasAttachments ? 1 : 0,
        params.bodyText,
        params.bodyHtml,
      );
    if (params.threadId !== null) {
      recomputeOrDeleteThread(db, params.threadId);
    }
    return Number(info.lastInsertRowid);
  });
  return tx();
}

export function incrementSenderRepliedCounts(
  db: MailDatabase,
  recipientAddresses: string[],
  selfEmail: string,
): void {
  const selfLower = selfEmail.trim().toLowerCase();
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT INTO senders (address, domain, display_name, user_replied_count, received_count, last_seen)
    VALUES (?, ?, '', 1, 0, ?)
    ON CONFLICT (address) DO UPDATE SET
      user_replied_count = senders.user_replied_count + 1,
      last_seen = MAX(senders.last_seen, excluded.last_seen)
  `);
  const seen = new Set<string>();
  const tx = db.transaction(() => {
    for (const raw of recipientAddresses) {
      const addr = raw.trim().toLowerCase();
      if (!addr || addr === selfLower || !addr.includes('@') || seen.has(addr)) continue;
      seen.add(addr);
      stmt.run(addr, extractDomain(addr), now);
    }
  });
  tx();
}
