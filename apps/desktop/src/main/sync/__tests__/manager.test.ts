import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../db/index.js';
import { insertAccount, listInboxMessages } from '../../db/queries.js';
import type { MailProvider, RawMessage } from '../../providers/types.js';
import { SyncManager } from '../manager.js';

function makeRaw(uid: number, overrides: Partial<RawMessage> = {}): RawMessage {
  return {
    remoteId: `INBOX:${uid}`,
    folderRemoteId: 'INBOX',
    folderRole: 'inbox',
    uid,
    references: [],
    from: { name: 'Sender', address: `sender${uid}@example.com` },
    to: [{ name: 'Me', address: 'me@example.com' }],
    cc: [],
    subject: `Message ${uid}`,
    snippet: `Preview ${uid}`,
    date: 1700000000000 + uid * 1000,
    size: 512,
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

describe('SyncManager', () => {
  it('runs initial sync, incremental changes, lazy body fetch, and attachment caching', async () => {
    const db = openDatabase(':memory:');
    const cacheRoot = mkdtempSync(join(tmpdir(), 'stack-mail-sync-'));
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

      const provider: MailProvider = {
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        listFolders: vi.fn(async () => [
          { remoteId: 'INBOX', name: 'INBOX', role: 'inbox' as const },
        ]),
        initialSync: vi.fn(async (_opts, onBatch) => {
          await onBatch([makeRaw(1), makeRaw(2)]);
          return { folders: { INBOX: { uidvalidity: 10, lastUid: 2 } } };
        }),
        incrementalSync: vi.fn(async () => ({
          changes: [
            { type: 'upsert' as const, message: makeRaw(3) },
            {
              type: 'flags' as const,
              remoteId: 'INBOX:1',
              isRead: true,
              isStarred: true,
              flags: ['\\Seen', '\\Flagged'],
            },
            { type: 'delete' as const, remoteId: 'INBOX:2' },
          ],
          state: { folders: { INBOX: { uidvalidity: 10, lastUid: 3 } } },
        })),
        watch: vi.fn(() => () => {}),
        fetchBody: vi.fn(async (remoteId) => ({
          bodyText: `Body for ${remoteId}`,
          bodyHtml: `<p>Body for ${remoteId}</p>`,
          attachments: [
            {
              filename: 'doc.txt',
              mime: 'text/plain',
              size: 5,
              contentId: null,
              partId: 'att-0',
            },
          ],
          cidMap: {},
        })),
        fetchAttachment: vi.fn(async () => Buffer.from('hello')),
        apply: vi.fn(async () => undefined),
        send: vi.fn(async () => ({ remoteId: 'sent-1' })),
        saveDraft: vi.fn(async () => ({ remoteId: 'draft-1' })),
      };

      const changedEvents: string[] = [];
      const manager = new SyncManager(db, () => provider, cacheRoot, {
        onThreadsChanged: (id) => changedEvents.push(id),
      });

      await manager.syncAccount('acc-1');
      expect(listInboxMessages(db, 'acc-1')).toHaveLength(2);
      expect(changedEvents).toContain('acc-1');

      // Second sync runs incrementalSync
      await manager.syncAccount('acc-1');
      const afterInc = listInboxMessages(db, 'acc-1');
      expect(afterInc.map((m) => m.remoteId)).toEqual(['INBOX:3', 'INBOX:1']);
      expect(afterInc.find((m) => m.remoteId === 'INBOX:1')?.isRead).toBe(true);
      expect(afterInc.find((m) => m.remoteId === 'INBOX:1')?.isStarred).toBe(true);

      const msg3 = afterInc.find((m) => m.remoteId === 'INBOX:3');
      if (!msg3) throw new Error('Expected INBOX:3');
      const detail = await manager.getMessageDetail(msg3.id);
      expect(detail?.bodyText).toBe('Body for INBOX:3');
      expect(detail?.attachments).toHaveLength(1);

      const firstAtt = detail?.attachments[0];
      if (!firstAtt) throw new Error('Expected first attachment');
      const cached = await manager.ensureAttachmentCached(firstAtt.id);
      expect(existsSync(cached.path)).toBe(true);
      expect(readFileSync(cached.path, 'utf8')).toBe('hello');

      await manager.stopAll();
    } finally {
      db.close();
      rmSync(cacheRoot, { recursive: true, force: true });
    }
  });
});
