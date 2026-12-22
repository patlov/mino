import { describe, expect, it } from 'vitest';
import { openDatabase } from '../index.js';
import {
  emptyFolderLocal,
  ensureAccountFolderId,
  getPersonalUnreadTotal,
  insertAccount,
  listAccounts,
  listFolderThreads,
  listInboxThreads,
  rebuildImapThreads,
  searchContacts,
  setMessageFolder,
  snoozeThreadsLocal,
  unsnoozeThreadsLocal,
  updateAccountSignature,
  upsertLocalDraft,
  upsertMessagesBatch,
  wakeDueSnoozedThreads,
} from '../queries.js';

describe('v0.4.0 daily-driver DB queries', () => {
  it('supports per-account signature, unread counts, and contact autocomplete', () => {
    const db = openDatabase(':memory:');
    try {
      insertAccount(db, {
        id: 'acc-work',
        kind: 'imap',
        email: 'patrick@work.example',
        displayName: 'Patrick Work',
      });
      insertAccount(db, {
        id: 'acc-personal',
        kind: 'gmail',
        email: 'patrick@personal.example',
        displayName: 'Patrick',
      });

      const updated = updateAccountSignature(db, 'acc-work', 'Best,\nPatrick');
      expect(updated?.signature).toBe('Best,\nPatrick');

      const now = Date.now();
      upsertMessagesBatch(db, 'acc-work', [
        {
          remoteId: 'INBOX:1',
          folderRemoteId: 'INBOX',
          folderRole: 'inbox',
          uid: 1,
          from: { name: 'Clara Weber', address: 'clara@studio.example' },
          to: [{ name: 'Patrick', address: 'patrick@work.example' }],
          cc: [],
          subject: 'Design review',
          snippet: 'Can we meet?',
          date: now - 1000,
          size: 512,
          flags: [],
          hasAttachments: false,
          headers: {},
          isRead: false,
          isStarred: false,
          inInbox: true,
          isDraft: false,
          isSent: false,
          references: [],
        },
      ]);

      // Build IMAP threads & mark Clara as a replied personal contact
      rebuildImapThreads(db, 'acc-work');
      db.prepare(
        `INSERT INTO senders (address, domain, display_name, received_count, user_replied_count, last_seen)
         VALUES ('clara@studio.example', 'studio.example', 'Clara Weber', 4, 2, ?)`,
      ).run(now);
      db.prepare(`UPDATE threads SET bucket = 'personal'`).run();

      const accounts = listAccounts(db);
      expect(accounts.find((a) => a.id === 'acc-work')?.unreadCount).toBe(1);
      expect(accounts.find((a) => a.id === 'acc-personal')?.unreadCount).toBe(0);
      expect(getPersonalUnreadTotal(db)).toBe(1);

      const contacts = searchContacts(db, 'clar', 5);
      expect(contacts).toHaveLength(1);
      expect(contacts[0]?.address).toBe('clara@studio.example');
      expect(contacts[0]?.name).toBe('Clara Weber');

      // Draft persists Bcc
      const draft = upsertLocalDraft(
        db,
        {
          accountId: 'acc-work',
          to: ['clara@studio.example'],
          cc: [],
          bcc: ['secret@studio.example'],
          subject: 'Hi',
          bodyText: 'Hello',
          bodyHtml: '<p>Hello</p>',
        },
        'local-draft:1',
      );
      expect(draft.bcc).toEqual(['secret@studio.example']);
    } finally {
      db.close();
    }
  });

  it('snoozes, hides from inbox, wakes when due, and empties Trash cleanly', () => {
    const db = openDatabase(':memory:');
    try {
      insertAccount(db, {
        id: 'acc-1',
        kind: 'imap',
        email: 'patrick@example.com',
        displayName: 'Patrick',
      });
      const now = Date.now();
      upsertMessagesBatch(db, 'acc-1', [
        {
          remoteId: 'INBOX:10',
          folderRemoteId: 'INBOX',
          folderRole: 'inbox',
          uid: 10,
          from: { name: 'Jonas', address: 'jonas@friends.example' },
          to: [{ name: 'Patrick', address: 'patrick@example.com' }],
          cc: [],
          subject: 'Remind me tomorrow',
          snippet: 'Check tickets',
          date: now - 5000,
          size: 200,
          flags: ['\\Seen'],
          hasAttachments: false,
          headers: {},
          isRead: true,
          isStarred: false,
          inInbox: true,
          isDraft: false,
          isSent: false,
          references: [],
        },
        {
          remoteId: 'Trash:20',
          folderRemoteId: 'Trash',
          folderRole: 'trash',
          uid: 20,
          from: { name: 'Promo', address: 'promo@shop.example' },
          to: [{ name: 'Patrick', address: 'patrick@example.com' }],
          cc: [],
          subject: 'Old deal',
          snippet: 'Expired',
          date: now - 9000,
          size: 200,
          flags: ['\\Seen'],
          hasAttachments: false,
          headers: {},
          isRead: true,
          isStarred: false,
          inInbox: false,
          isDraft: false,
          isSent: false,
          references: [],
        },
      ]);

      rebuildImapThreads(db, 'acc-1');
      const trashFolderId = ensureAccountFolderId(db, 'acc-1', 'trash');
      const trashMsg = db.prepare("SELECT id FROM messages WHERE remote_id = 'Trash:20'").get() as {
        id: number;
      };
      setMessageFolder(db, trashMsg.id, trashFolderId);

      const inboxBefore = listInboxThreads(db, 'acc-1');
      const threadId = inboxBefore.personal[0]?.id ?? 0;
      expect(threadId).toBeGreaterThan(0);

      // Snooze 2 hours into the future
      const future = now + 7_200_000;
      expect(snoozeThreadsLocal(db, [threadId], future)).toBe(1);
      expect(listInboxThreads(db, 'acc-1').personal).toHaveLength(0);
      expect(listFolderThreads(db, 'snoozed', 'acc-1')).toHaveLength(1);

      // Unsnooze brings it back immediately
      expect(unsnoozeThreadsLocal(db, [threadId])).toBe(1);
      expect(listInboxThreads(db, 'acc-1').personal).toHaveLength(1);

      // Snooze again & wake when due
      snoozeThreadsLocal(db, [threadId], now + 1000);
      const woken = wakeDueSnoozedThreads(db, now + 2000);
      expect(woken).toEqual([threadId]);
      const inboxAfterWake = listInboxThreads(db, 'acc-1');
      expect(inboxAfterWake.personal).toHaveLength(1);
      expect(inboxAfterWake.personal[0]?.unreadCount).toBe(1);

      // Empty Trash deletes only Trash messages and returns remoteIds
      expect(listFolderThreads(db, 'trash', 'acc-1')).toHaveLength(1);
      const emptied = emptyFolderLocal(db, 'trash', 'acc-1');
      expect(emptied.deletedMessages).toBe(1);
      expect(emptied.deletedThreads).toBe(1);
      expect(emptied.remoteIdsByAccount.get('acc-1')).toEqual(['Trash:20']);
      expect(listFolderThreads(db, 'trash', 'acc-1')).toHaveLength(0);
      expect(listInboxThreads(db, 'acc-1').personal).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
