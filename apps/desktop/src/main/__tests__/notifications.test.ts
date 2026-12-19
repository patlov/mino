import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type MailDatabase, openDatabase } from '../db/index.js';
import { insertAccount, updateAccountSyncState } from '../db/queries.js';
import { type NotificationPayload, NotificationService } from '../notifications.js';
import type { Change, MailProvider, RawMessage } from '../providers/types.js';
import { SyncManager } from '../sync/manager.js';

const tempDirs: string[] = [];

function createTempDb(): { db: MailDatabase; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'stack-mail-notify-'));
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

describe('NotificationService (personal-only notifications)', () => {
  it('notifies ONLY for newly synced unread personal inbox mail and NEVER for newsletters or stacks', async () => {
    const { db, dir } = createTempDb();
    try {
      const accountId = 'acc-notify-1';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
      });

      // Seed prior sync state so syncAccount runs incrementalSync
      updateAccountSyncState(db, accountId, {
        folders: { INBOX: { uidvalidity: 1, lastUid: 10 } },
      });

      const now = Date.now();
      const incoming: RawMessage[] = [
        makeRaw({
          remoteId: 'INBOX:11',
          rfcMessageId: '<human1@studio.de>',
          from: { name: 'Clara Weber', address: 'clara@studio.de' },
          subject: 'Dinner tonight?',
          date: now,
          snippet: 'Want to grab ramen at 7?',
        }),
        makeRaw({
          remoteId: 'INBOX:12',
          rfcMessageId: '<nl1@substack.com>',
          from: { name: 'Tech Digest', address: 'digest@substack.com' },
          subject: 'Issue #142: Weekly Roundup',
          date: now - 1000,
          snippet: 'View in browser or unsubscribe.',
          headers: {
            'list-unsubscribe': '<https://substack.com/unsubscribe>',
            'list-id': '<techdigest.substack.com>',
            precedence: 'bulk',
          },
        }),
        makeRaw({
          remoteId: 'INBOX:13',
          rfcMessageId: '<receipt1@stripe.com>',
          from: { name: 'Stripe', address: 'receipts@stripe.com' },
          subject: 'Your receipt from Linear',
          date: now - 2000,
          snippet: 'Payment confirmation for $16.00',
          headers: { 'auto-submitted': 'auto-generated' },
        }),
        makeRaw({
          remoteId: 'INBOX:14',
          rfcMessageId: '<read-human@studio.de>',
          from: { name: 'Lukas', address: 'lukas@studio.de' },
          subject: 'Already read personal message',
          date: now - 3000,
          snippet: 'Saw this on my phone already.',
          flags: ['\\Seen'],
          isRead: true,
        }),
        makeRaw({
          remoteId: 'Archive:15',
          rfcMessageId: '<archived-human@studio.de>',
          folderRemoteId: 'Archive',
          folderRole: 'archive',
          from: { name: 'Nina', address: 'nina@studio.de' },
          subject: 'Archived unread personal message',
          date: now - 4000,
          snippet: 'Not in inbox.',
          inInbox: false,
        }),
      ];

      const changes: Change[] = [
        ...incoming.map((message): Change => ({ type: 'upsert', message })),
        {
          type: 'upsert',
          isNewArrival: false,
          message: makeRaw({
            remoteId: 'INBOX:16',
            rfcMessageId: '<label-only-old@studio.de>',
            from: { name: 'Old Label Change', address: 'old@studio.de' },
            subject: 'Label-only update should not notify',
            date: now - 5000,
            snippet: 'Not a new arrival.',
          }),
        },
      ];

      const provider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [
          { remoteId: 'INBOX', name: 'Inbox', role: 'inbox' },
          { remoteId: 'Archive', name: 'Archive', role: 'archive' },
        ],
        initialSync: async () => ({}),
        incrementalSync: async (state) => ({ changes, state }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: '', attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: async () => ({ remoteId: 'sent-1' }),
        saveDraft: async () => ({ remoteId: 'draft-1' }),
      };

      const fired: Array<{ payload: NotificationPayload; onClick: () => void }> = [];
      const focusedThreadIds: number[] = [];
      const notificationService = new NotificationService({
        notifier: (payload, onClick) => {
          fired.push({ payload, onClick });
        },
        onFocusThread: (threadId) => {
          focusedThreadIds.push(threadId);
        },
      });

      const manager = new SyncManager(db, () => provider, join(dir, 'attachments'), {
        onNewMessages: (ids) => {
          notificationService.notifyForNewMessages(db, ids);
        },
      });

      await manager.syncAccount(accountId);

      // Strictly ONLY Clara's unread personal inbox message should notify!
      expect(fired).toHaveLength(1);
      expect(fired[0]?.payload.title).toBe('Clara Weber');
      expect(fired[0]?.payload.body).toContain('Dinner tonight?');

      // Clicking the notification focuses that exact thread
      fired[0]?.onClick();
      expect(focusedThreadIds).toEqual([fired[0]?.payload.threadId]);

      // Re-syncing the same changes does not emit duplicate notifications
      await manager.syncAccount(accountId);
      expect(fired).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('never fires notifications during initial 90-day backfill sync', async () => {
    const { db, dir } = createTempDb();
    try {
      const accountId = 'acc-notify-init';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
      });

      const provider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [{ remoteId: 'INBOX', name: 'Inbox', role: 'inbox' }],
        initialSync: async (_opts, onBatch) => {
          await onBatch([
            makeRaw({
              remoteId: 'INBOX:1',
              rfcMessageId: '<init1@studio.de>',
              from: { name: 'Clara Weber', address: 'clara@studio.de' },
              subject: 'Old unread mail from last month',
              date: Date.now() - 10 * 86_400_000,
              snippet: 'Should not blast notifications during initial sync.',
            }),
          ]);
          return { folders: { INBOX: { uidvalidity: 1, lastUid: 1 } } };
        },
        incrementalSync: async (state) => ({ changes: [], state }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: '', attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: async () => ({ remoteId: 'sent-1' }),
        saveDraft: async () => ({ remoteId: 'draft-1' }),
      };

      const onNewMessages = vi.fn();
      const manager = new SyncManager(db, () => provider, join(dir, 'attachments'), {
        onNewMessages,
      });

      await manager.syncAccount(accountId);
      expect(onNewMessages).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });
});
