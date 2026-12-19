import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../db/index.js';
import {
  insertAccount,
  listInboxThreads,
  listPendingOutboxOps,
  listStarredThreads,
  rebuildImapThreads,
  upsertMessagesBatch,
} from '../../db/queries.js';
import type { MailProvider, OutboxOp, RawMessage } from '../../providers/types.js';
import { OutboxActionService } from '../outbox.js';

function makeRaw(uid: number, overrides: Partial<RawMessage> = {}): RawMessage {
  return {
    remoteId: `INBOX:${uid}`,
    folderRemoteId: 'INBOX',
    folderRole: 'inbox',
    uid,
    rfcMessageId: `<m${uid}@example.com>`,
    references: [],
    from: { name: `User ${uid}`, address: `u${uid}@example.com` },
    to: [{ name: 'Me', address: 'me@example.com' }],
    cc: [],
    subject: `Subject ${uid}`,
    snippet: `Snippet ${uid}`,
    date: 1700000000000 + uid * 1000,
    size: 500,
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

describe('OutboxActionService (offline queue, retries, reconnect replay, and undo)', () => {
  it('applies optimistic actions offline, retries on reconnect, and supports undo before and after flush', async () => {
    const db = openDatabase(':memory:');
    try {
      insertAccount(db, {
        id: 'acc-1',
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
        imapHost: '127.0.0.1',
        imapPort: 1143,
        smtpHost: '127.0.0.1',
        smtpPort: 1025,
        tlsMode: 'proton-bridge',
      });
      upsertMessagesBatch(db, 'acc-1', [makeRaw(1), makeRaw(2)]);
      rebuildImapThreads(db, 'acc-1');

      const threads = listInboxThreads(db, 'acc-1').personal;
      expect(threads).toHaveLength(2);
      const t1 = threads.find((t) => t.subject === 'Subject 1');
      const t2 = threads.find((t) => t.subject === 'Subject 2');
      if (!t1 || !t2) throw new Error('Expected two threads');

      // Simulate offline provider first.
      let online = false;
      const appliedOps: OutboxOp[] = [];
      const provider: MailProvider = {
        connect: vi.fn(async () => {
          if (!online) throw new Error('Network unreachable');
        }),
        disconnect: async () => {},
        listFolders: async () => [],
        initialSync: async () => ({}),
        incrementalSync: async (s) => ({ changes: [], state: s }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: vi.fn(async (op) => {
          if (!online) throw new Error('Offline');
          appliedOps.push(op);
          return undefined;
        }),
        send: async () => ({ remoteId: 's1' }),
        saveDraft: async () => ({ remoteId: 'd1' }),
      };

      const service = new OutboxActionService(db, () => provider, {
        retryBaseMs: 60_000,
      });

      // 1. Archive t1 offline -> disappears from inbox immediately, queued in outbox.
      const arch1 = service.archiveThreads([t1.id]);
      expect(arch1.undoable).toBe(true);
      expect(listInboxThreads(db, 'acc-1').personal.map((t) => t.id)).toEqual([t2.id]);
      await new Promise((r) => setTimeout(r, 20));
      expect(listPendingOutboxOps(db, 'acc-1')).toHaveLength(1);
      expect(appliedOps).toHaveLength(0);

      // 2. Undo while still offline -> restores inbox AND cancels pending outbox op cleanly!
      const undone1 = service.undo(arch1.actionId);
      expect(undone1.ok).toBe(true);
      expect(listInboxThreads(db, 'acc-1').personal).toHaveLength(2);
      expect(listPendingOutboxOps(db, 'acc-1')).toHaveLength(0);

      // 3. Star t1 + mark read + archive t2 while offline, then reconnect and flush.
      service.starThreads([t1.id], true);
      service.markThreadsRead([t1.id], true);
      const arch2 = service.archiveThreads([t2.id]);
      await new Promise((r) => setTimeout(r, 20));
      expect(listPendingOutboxOps(db, 'acc-1')).toHaveLength(3);
      expect(listStarredThreads(db, 'acc-1').map((t) => t.id)).toEqual([t1.id]);

      // Come back online and flush outbox!
      online = true;
      const flushRes = await service.flushAccount('acc-1');
      expect(flushRes).toEqual({ processed: 3, failed: 0 });
      expect(listPendingOutboxOps(db, 'acc-1')).toHaveLength(0);
      expect(appliedOps.map((o) => o.type)).toEqual(['star', 'read', 'archive']);

      // 4. Undo arch2 AFTER it already flushed -> restores DB AND sends inverse 'unarchive'!
      const undone2 = service.undo(arch2.actionId);
      expect(undone2.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(listInboxThreads(db, 'acc-1').personal).toHaveLength(2);
      expect(appliedOps.map((o) => o.type)).toEqual(['star', 'read', 'archive', 'unarchive']);

      service.stop();
    } finally {
      db.close();
    }
  });
});
