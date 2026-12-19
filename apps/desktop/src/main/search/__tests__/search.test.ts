import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type MailDatabase, openDatabase } from '../../db/index.js';
import {
  classifyAccountThreads,
  insertAccount,
  rebuildImapThreads,
  upsertFolders,
  upsertMessagesBatch,
} from '../../db/queries.js';
import type { MailProvider, RawMessage } from '../../providers/types.js';
import { SyncManager } from '../../sync/manager.js';
import {
  buildFtsMatchQuery,
  buildGmailSearchQuery,
  buildImapSearchPlan,
  parseSearchQuery,
  searchLocalThreads,
} from '../index.js';

const tempDirs: string[] = [];

function createTempDb(): { db: MailDatabase; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'stack-mail-search-'));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, 'mail.db'));
  return { db, dir };
}

function makeRaw(overrides: Partial<RawMessage> & { remoteId: string }): RawMessage {
  return {
    folderRemoteId: 'INBOX',
    folderRole: 'inbox',
    references: [],
    from: { name: 'Sender', address: 'sender@example.com' },
    to: [{ name: 'Me', address: 'me@example.com' }],
    cc: [],
    subject: 'Test',
    snippet: '',
    date: Date.now(),
    size: 1024,
    flags: [],
    hasAttachments: false,
    headers: {},
    isRead: false,
    isStarred: false,
    inInbox: true,
    isDraft: false,
    isSent: false,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseSearchQuery & query builders', () => {
  it('parses operators, quoted values, and free text', () => {
    const parsed = parseSearchQuery(
      'from:"Clara Weber" to:alice@example.com subject:"Q4 Budget" has:attachment in:receipts "final review" urgent',
    );
    expect(parsed.from).toEqual([{ value: 'Clara Weber', quoted: true }]);
    expect(parsed.to).toEqual([{ value: 'alice@example.com', quoted: false }]);
    expect(parsed.subject).toEqual([{ value: 'Q4 Budget', quoted: true }]);
    expect(parsed.hasAttachment).toBe(true);
    expect(parsed.inFilters).toEqual(['receipts']);
    expect(parsed.terms).toEqual([
      { value: 'final review', quoted: true },
      { value: 'urgent', quoted: false },
    ]);

    const fts = buildFtsMatchQuery(parsed);
    expect(fts).toContain('{from_name from_addr} : "Clara Weber"');
    expect(fts).toContain('to_text : "alice@example.com"');
    expect(fts).toContain('subject : "Q4 Budget"');
    expect(fts).toContain('"final review"');
    expect(fts).toContain('"urgent"*');

    expect(buildFtsMatchQuery(parseSearchQuery('subject:"cat"'))).toBe('subject : "cat"');
    expect(buildFtsMatchQuery(parseSearchQuery('subject:cat'))).toBe('subject : "cat"*');
  });

  it('builds Gmail and IMAP remote search queries', () => {
    expect(
      buildGmailSearchQuery('from:"Clara Weber" has:attachment in:receipts in:starred invoice'),
    ).toBe('from:"Clara Weber" has:attachment is:starred invoice');

    expect(buildImapSearchPlan('from:clara subject:Budget in:starred quarterly report')).toEqual({
      baseCriteria: {
        from: 'clara',
        subject: 'Budget',
        flagged: true,
      },
      textTerms: ['quarterly', 'report'],
      inboxOnly: false,
    });

    expect(buildImapSearchPlan('in:receipts has:attachment')).toBeNull();
  });
});

describe('searchLocalThreads', () => {
  it('matches free text, operators, archived mail, and ignores malformed punctuation safely', () => {
    const { db } = createTempDb();
    try {
      const accountId = 'acc-search-1';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
      });
      const folderMap = upsertFolders(db, accountId, [
        { remoteId: 'INBOX', name: 'Inbox', role: 'inbox' },
        { remoteId: 'Archive', name: 'Archive', role: 'archive' },
      ]);

      const now = Date.now();
      const rawMessages: RawMessage[] = [
        makeRaw({
          remoteId: 'INBOX:1',
          rfcMessageId: '<p1@example.com>',
          from: { name: 'Clara Weber', address: 'clara@studio.de' },
          subject: 'Q4 studio planning notes',
          date: now - 1000,
          snippet: 'Let us confirm the Berlin dates.',
          isStarred: true,
          hasAttachments: true,
        }),
        makeRaw({
          remoteId: 'INBOX:2',
          rfcMessageId: '<r1@stripe.com>',
          from: { name: 'Stripe Billing', address: 'receipts@stripe.com' },
          to: [{ name: 'Finance', address: 'finance@example.com' }],
          subject: 'Your receipt from Acme Corp (#INV-9981)',
          date: now - 2000,
          snippet: 'Amount paid $42.00 for Invoice INV-9981',
          flags: ['\\Seen'],
          isRead: true,
          hasAttachments: true,
          headers: { 'auto-submitted': 'auto-generated' },
        }),
        makeRaw({
          remoteId: 'Archive:3',
          rfcMessageId: '<arch1@example.com>',
          folderRemoteId: 'Archive',
          folderRole: 'archive',
          from: { name: 'David Kim', address: 'david@partner.io' },
          subject: 'Archived contract renewal',
          date: now - 3000,
          snippet: 'Signed PDF enclosed for 2025.',
          flags: ['\\Seen'],
          isRead: true,
          inInbox: false,
        }),
        makeRaw({
          remoteId: 'INBOX:4',
          rfcMessageId: '<nl1@substack.com>',
          from: { name: 'Stratechery', address: 'ben@stratechery.com' },
          subject: 'Weekly newsletter: Chips and AI',
          date: now - 4000,
          snippet: 'Read on the web or unsubscribe anytime.',
          headers: {
            'list-unsubscribe': '<https://stratechery.com/unsub>',
            'list-id': '<stratechery.substack.com>',
            precedence: 'bulk',
          },
        }),
      ];

      upsertMessagesBatch(db, accountId, rawMessages, folderMap);
      db.prepare('UPDATE messages SET body_text = ? WHERE remote_id = ?').run(
        'Let us confirm the Berlin dates for our autumn offsite.',
        'INBOX:1',
      );
      db.prepare('UPDATE messages SET body_text = ? WHERE remote_id = ?').run(
        'Signed contract addendum for 2025.',
        'Archive:3',
      );

      rebuildImapThreads(db, accountId);
      classifyAccountThreads(db, accountId);

      // Free text matching body_text across inbox + archived mail
      expect(searchLocalThreads(db, 'offsite').map((t) => t.subject)).toEqual([
        'Q4 studio planning notes',
      ]);
      expect(searchLocalThreads(db, 'addendum').map((t) => t.subject)).toEqual([
        'Archived contract renewal',
      ]);

      // Operators: from:, to:, subject:, has:attachment, in:<stack>, in:starred, in:inbox
      expect(searchLocalThreads(db, 'from:clara').map((t) => t.subject)).toEqual([
        'Q4 studio planning notes',
      ]);
      expect(searchLocalThreads(db, 'to:finance@example.com').map((t) => t.subject)).toEqual([
        'Your receipt from Acme Corp (#INV-9981)',
      ]);
      expect(searchLocalThreads(db, 'subject:newsletter').map((t) => t.subject)).toEqual([
        'Weekly newsletter: Chips and AI',
      ]);
      expect(searchLocalThreads(db, 'has:attachment')).toHaveLength(2);
      expect(searchLocalThreads(db, 'in:receipts').map((t) => t.subject)).toEqual([
        'Your receipt from Acme Corp (#INV-9981)',
      ]);
      expect(searchLocalThreads(db, 'in:newsletters').map((t) => t.subject)).toEqual([
        'Weekly newsletter: Chips and AI',
      ]);
      expect(searchLocalThreads(db, 'in:starred').map((t) => t.subject)).toEqual([
        'Q4 studio planning notes',
      ]);
      expect(searchLocalThreads(db, 'addendum in:inbox')).toEqual([]);
      expect(
        searchLocalThreads(db, 'from:stripe has:attachment in:receipts INV-9981').map(
          (t) => t.subject,
        ),
      ).toEqual(['Your receipt from Acme Corp (#INV-9981)']);

      // Unknown stack returns empty cleanly
      expect(searchLocalThreads(db, 'in:nonexistentstack')).toEqual([]);

      // Malformed / punctuation-only queries never throw
      expect(() => searchLocalThreads(db, '??? --- *** ""')).not.toThrow();
      expect(searchLocalThreads(db, '??? --- *** ""')).toEqual([]);
      expect(() => searchLocalThreads(db, '"unclosed quote')).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('searches 50,000 local messages via FTS5 in under 150ms', () => {
    const { db } = createTempDb();
    try {
      const accountId = 'acc-bench';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'bench@example.com',
        displayName: 'Bench',
      });
      const insertThread = db.prepare(
        `INSERT INTO threads (account_id, subject, last_date, unread_count, message_count, participants_json, bucket, bucket_source)
         VALUES (?, ?, ?, 0, 1, '[]', ?, 'rule')`,
      );
      const insertMsg = db.prepare(
        `INSERT INTO messages (
          account_id, remote_id, thread_id, from_name, from_addr, to_text, to_json, cc_json,
          subject, snippet, body_text, date, is_read, is_starred, in_inbox, has_attachments, flags_json, headers_json
        ) VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, 1, 0, 1, ?, '[]', '{}')`,
      );

      const baseDate = Date.now() - 50_000 * 60_000;
      const buckets = [
        'personal',
        'newsletters',
        'notifications',
        'receipts',
        'marketing',
        'social',
      ];

      const seedAll = db.transaction(() => {
        for (let i = 0; i < 50_000; i++) {
          const isNeedle = i === 12_345 || i === 37_890;
          const bucket = isNeedle ? 'receipts' : (buckets[i % buckets.length] ?? 'personal');
          const fromName = isNeedle ? 'Clara Lindqvist' : `Sender ${i % 500}`;
          const fromAddr = isNeedle
            ? 'clara@nordic-design.se'
            : `sender${i % 500}@corp${i % 50}.example`;
          const subject = isNeedle
            ? `Quarterly architectural blueprint invoice #${i}`
            : `Regular update #${i} about project milestone ${i % 100}`;
          const body = isNeedle
            ? 'Please find the finalized Stockholm architectural blueprint and wire receipt attached.'
            : `Routine status message number ${i} covering weekly sprint items and operational notes.`;
          const date = baseDate + i * 60_000;
          const hasAtt = isNeedle || i % 20 === 0 ? 1 : 0;

          const tRes = insertThread.run(accountId, subject, date, bucket);
          const threadId = Number(tRes.lastInsertRowid);
          insertMsg.run(
            accountId,
            `INBOX:${i}`,
            threadId,
            fromName,
            fromAddr,
            'bench@example.com',
            subject,
            body.slice(0, 80),
            body,
            date,
            hasAtt,
          );
        }
      });

      seedAll();

      const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number };
      expect(countRow.cnt).toBe(50_000);

      const t0 = performance.now();
      const needleResults = searchLocalThreads(
        db,
        'from:clara has:attachment in:receipts blueprint',
      );
      const elapsedNeedle = performance.now() - t0;

      expect(needleResults).toHaveLength(2);
      expect(elapsedNeedle).toBeLessThan(150);

      const t1 = performance.now();
      const commonResults = searchLocalThreads(db, 'milestone');
      const elapsedCommon = performance.now() - t1;

      expect(commonResults).toHaveLength(100);
      expect(elapsedCommon).toBeLessThan(150);
    } finally {
      db.close();
    }
  }, 30_000);
});

describe('SyncManager.searchRemote server fallback', () => {
  it('queries provider searchRemote, caches older mail into SQLite/FTS5, and returns matches', async () => {
    const { db, dir } = createTempDb();
    try {
      const accountId = 'acc-gmail-search';
      insertAccount(db, {
        id: accountId,
        kind: 'gmail',
        email: 'me@gmail.com',
        displayName: 'Me',
      });

      const oldDate = Date.now() - 365 * 86_400_000;
      const searchRemote = vi.fn(
        async (): Promise<RawMessage[]> => [
          makeRaw({
            remoteId: 'gmail-old-1',
            remoteThreadId: 'gthread-old-1',
            rfcMessageId: '<old-tax@accountant.example>',
            folderRemoteId: 'ALL',
            folderRole: 'archive',
            from: { name: 'Hanna Tax', address: 'hanna@accountant.example' },
            to: [{ name: 'Me', address: 'me@gmail.com' }],
            subject: '2024 tax filing confirmation',
            date: oldDate,
            snippet: 'Your 2024 return was accepted by Finanzamt.',
            isRead: true,
            inInbox: false,
            hasAttachments: true,
          }),
        ],
      );

      const provider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [{ remoteId: 'ALL', name: 'All Mail', role: 'archive' }],
        initialSync: async () => ({}),
        incrementalSync: async () => ({ changes: [], state: {} }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: '', attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: async () => ({ remoteId: 'sent-1' }),
        saveDraft: async () => ({ remoteId: 'draft-1' }),
        searchRemote,
      };

      const manager = new SyncManager(db, () => provider, join(dir, 'attachments'));

      expect(searchLocalThreads(db, 'Finanzamt')).toEqual([]);

      const remoteRes = await manager.searchRemote('Finanzamt', accountId);
      expect(searchRemote).toHaveBeenCalledWith('Finanzamt', { limit: 50 });
      expect(remoteRes.fetchedRemote).toBe(1);
      expect(remoteRes.results).toHaveLength(1);
      expect(remoteRes.results[0]?.subject).toBe('2024 tax filing confirmation');

      // Now cached locally in FTS5!
      expect(searchLocalThreads(db, 'from:hanna has:attachment')).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
