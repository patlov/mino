import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../db/index.js';
import {
  getMessagesForThreads,
  insertAccount,
  listFolderThreads,
  listInboxThreads,
  listPendingOutboxOps,
  listStarredThreads,
  rebuildImapThreads,
  upsertFolders,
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

  it('tracks Trash/Spam/Archive folder transitions, restoreThreadsToInbox ops, and Undo folder restoration', async () => {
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
      const folderMap = upsertFolders(db, 'acc-1', [
        { remoteId: 'INBOX', name: 'Inbox', role: 'inbox' },
        { remoteId: 'Sent', name: 'Sent', role: 'sent' },
        { remoteId: 'Archive', name: 'Archive', role: 'archive' },
        { remoteId: 'Trash', name: 'Trash', role: 'trash' },
        { remoteId: 'Junk', name: 'Junk', role: 'spam' },
      ]);
      upsertMessagesBatch(
        db,
        'acc-1',
        [
          makeRaw(1, { isStarred: true }),
          makeRaw(2),
          makeRaw(3, {
            remoteId: 'Sent:3',
            folderRemoteId: 'Sent',
            folderRole: 'sent',
            inInbox: false,
            isSent: true,
            isRead: true,
          }),
        ],
        folderMap,
      );
      rebuildImapThreads(db, 'acc-1');

      const inboxThreads = listInboxThreads(db, 'acc-1').personal;
      const t1 = inboxThreads.find((t) => t.subject === 'Subject 1');
      const t2 = inboxThreads.find((t) => t.subject === 'Subject 2');
      const sentThreads = listFolderThreads(db, 'sent', 'acc-1');
      expect(sentThreads).toHaveLength(1);
      if (!t1 || !t2) throw new Error('Expected two inbox threads');

      const inboxFolderId = folderMap.get('INBOX');
      expect(getMessagesForThreads(db, [t1.id])[0]?.folderId).toBe(inboxFolderId);

      const appliedOps: OutboxOp[] = [];
      const provider: MailProvider = {
        connect: vi.fn(async () => {}),
        disconnect: async () => {},
        listFolders: async () => [],
        initialSync: async () => ({}),
        incrementalSync: async (s) => ({ changes: [], state: s }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: vi.fn(async (op) => {
          appliedOps.push(op);
          return undefined;
        }),
        send: async () => ({ remoteId: 's1' }),
        saveDraft: async () => ({ remoteId: 'd1' }),
      };

      const service = new OutboxActionService(db, () => provider, {
        retryBaseMs: 60_000,
      });

      // 1. Trash t1 -> immediately appears in Trash view, removed from Inbox & Starred.
      const trashRes = service.trashThreads([t1.id]);
      expect(trashRes.undoable).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'trash', 'acc-1').map((t) => t.id)).toEqual([t1.id]);
      expect(listInboxThreads(db, 'acc-1').personal.map((t) => t.id)).toEqual([t2.id]);
      expect(listStarredThreads(db, 'acc-1')).toEqual([]);
      expect(getMessagesForThreads(db, [t1.id])[0]?.folderRole).toBe('trash');

      // 2. Undo trash -> restores original inbox folder_id, in_inbox, and is_starred!
      const undoTrash = service.undo(trashRes.actionId);
      expect(undoTrash.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'trash', 'acc-1')).toEqual([]);
      expect(listInboxThreads(db, 'acc-1').personal.map((t) => t.id)).toContain(t1.id);
      expect(listStarredThreads(db, 'acc-1').map((t) => t.id)).toEqual([t1.id]);
      expect(getMessagesForThreads(db, [t1.id])[0]?.folderId).toBe(inboxFolderId);

      // 3. Trash t1 again, then restoreThreadsToInbox -> moves back to Inbox with 'untrash' op!
      appliedOps.length = 0;
      service.trashThreads([t1.id]);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'trash', 'acc-1').map((t) => t.id)).toEqual([t1.id]);

      const restoreTrash = service.restoreThreadsToInbox([t1.id]);
      expect(restoreTrash.undoable).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'trash', 'acc-1')).toEqual([]);
      expect(listInboxThreads(db, 'acc-1').personal.map((t) => t.id)).toContain(t1.id);
      expect(getMessagesForThreads(db, [t1.id])[0]?.folderId).toBe(inboxFolderId);
      expect(appliedOps).toContainEqual({
        type: 'untrash',
        remoteIds: ['INBOX:1'],
        restoreInbox: true,
      });

      // 4. Mark t2 as spam -> moves to Spam view, excluded from Inbox/Archive; restore sends 'unspam'!
      appliedOps.length = 0;
      const spamRes = service.markThreadsSpam([t2.id]);
      expect(spamRes.label).toBe('Marked as junk');
      expect(spamRes.undoable).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'spam', 'acc-1').map((t) => t.id)).toEqual([t2.id]);
      expect(listFolderThreads(db, 'archive', 'acc-1')).toEqual([]);
      expect(getMessagesForThreads(db, [t2.id])[0]?.folderRole).toBe('spam');
      expect(appliedOps.map((o) => o.type)).toEqual(['spam']);

      // Undo spam restores original folder_id and sends inverse 'unspam'
      const undoSpam = service.undo(spamRes.actionId);
      expect(undoSpam.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'spam', 'acc-1')).toEqual([]);
      expect(getMessagesForThreads(db, [t2.id])[0]?.folderId).toBe(inboxFolderId);
      expect(appliedOps.map((o) => o.type)).toEqual(['spam', 'unspam']);

      // Mark spam again, then restoreThreadsToInbox -> brings back to Inbox with 'unspam' op
      appliedOps.length = 0;
      service.markThreadsSpam([t2.id]);
      await new Promise((r) => setTimeout(r, 20));
      service.restoreThreadsToInbox([t2.id]);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'spam', 'acc-1')).toEqual([]);
      expect(listInboxThreads(db, 'acc-1').personal.map((t) => t.id)).toContain(t2.id);
      expect(appliedOps).toEqual([
        { type: 'spam', remoteIds: ['INBOX:2'] },
        { type: 'unspam', remoteIds: ['INBOX:2'] },
      ]);

      // 5. Archive t2 -> appears in Archive view; restoreThreadsToInbox sends 'unarchive'
      appliedOps.length = 0;
      service.archiveThreads([t2.id]);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'archive', 'acc-1').map((t) => t.id)).toEqual([t2.id]);
      expect(getMessagesForThreads(db, [t2.id])[0]?.folderRole).toBe('archive');

      service.restoreThreadsToInbox([t2.id]);
      await new Promise((r) => setTimeout(r, 20));
      expect(listFolderThreads(db, 'archive', 'acc-1')).toEqual([]);
      expect(listInboxThreads(db, 'acc-1').personal.map((t) => t.id)).toContain(t2.id);
      expect(appliedOps).toEqual([
        { type: 'archive', remoteIds: ['INBOX:2'] },
        { type: 'unarchive', remoteIds: ['INBOX:2'] },
      ]);

      service.stop();
    } finally {
      db.close();
    }
  });

  it('supports colored thread flags, per-message flagging, and undo color restoration', async () => {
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
      upsertMessagesBatch(db, 'acc-1', [
        makeRaw(1, { rfcMessageId: '<c1@example.com>', subject: 'Contract thread' }),
        makeRaw(2, {
          rfcMessageId: '<c2@example.com>',
          inReplyTo: '<c1@example.com>',
          references: ['<c1@example.com>'],
          subject: 'Re: Contract thread',
        }),
      ]);
      rebuildImapThreads(db, 'acc-1');

      const thread = listInboxThreads(db, 'acc-1').personal[0];
      if (!thread) throw new Error('Expected seeded thread');
      const msgs = getMessagesForThreads(db, [thread.id]);
      expect(msgs).toHaveLength(2);

      const appliedOps: OutboxOp[] = [];
      const provider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [],
        initialSync: async () => ({}),
        incrementalSync: async (s) => ({ changes: [], state: s }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async (op) => {
          appliedOps.push(op);
          return undefined;
        },
        send: async () => ({ remoteId: 's1' }),
        saveDraft: async () => ({ remoteId: 'd1' }),
      };
      const service = new OutboxActionService(db, () => provider, { retryBaseMs: 60_000 });

      // Flag only the second message as Orange
      const msgFlagRes = service.flagMessage(msgs[1].id, true, 'orange');
      expect(msgFlagRes.affectedThreads).toBe(1);
      expect(msgFlagRes.label).toContain('Orange');
      const afterMsgFlag = getMessagesForThreads(db, [thread.id]);
      expect(afterMsgFlag.find((m) => m.id === msgs[0].id)?.isStarred).toBe(0);
      expect(afterMsgFlag.find((m) => m.id === msgs[1].id)?.isStarred).toBe(1);
      expect(afterMsgFlag.find((m) => m.id === msgs[1].id)?.flagColor).toBe('orange');

      // Thread appears in Flagged view with Orange color
      const flagged = listStarredThreads(db, 'acc-1');
      expect(flagged).toHaveLength(1);
      expect(flagged[0]?.flagColor).toBe('orange');

      // Switch entire thread flag to Blue and undo back to Orange (only msg 2 flagged)
      const threadBlue = service.starThreads([thread.id], true, 'blue');
      expect(listStarredThreads(db, 'acc-1')[0]?.flagColor).toBe('blue');
      const undoRes = service.undo(threadBlue.actionId);
      expect(undoRes.ok).toBe(true);
      const afterUndo = getMessagesForThreads(db, [thread.id]);
      expect(afterUndo.find((m) => m.id === msgs[0].id)?.isStarred).toBe(0);
      expect(afterUndo.find((m) => m.id === msgs[1].id)?.flagColor).toBe('orange');
      await new Promise((r) => setTimeout(r, 20));
      expect(appliedOps.some((op) => op.type === 'star' && op.flagColor === 'orange')).toBe(true);

      service.stop();
    } finally {
      db.close();
    }
  });
});
