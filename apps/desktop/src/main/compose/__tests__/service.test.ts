import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../db/index.js';
import {
  classifyAccountThreads,
  insertAccount,
  listInboxThreads,
  rebuildImapThreads,
  upsertMessagesBatch,
} from '../../db/queries.js';
import type { MailProvider } from '../../providers/types.js';
import { ComposeService } from '../service.js';

describe('ComposeService (drafts across restart, send, reply promotion)', () => {
  it('persists drafts across DB reopen (app restart) and syncs drafts to provider', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stack-mail-drafts-'));
    const dbPath = join(dir, 'mail.db');

    const saveDraftSpy = vi.fn(async () => ({ remoteId: 'Drafts:99' }));
    const mockProvider: MailProvider = {
      connect: async () => {},
      disconnect: async () => {},
      listFolders: async () => [],
      initialSync: async () => ({}),
      incrementalSync: async (s) => ({ changes: [], state: s }),
      watch: () => () => {},
      fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
      fetchAttachment: async () => Buffer.alloc(0),
      apply: async () => undefined,
      send: async () => ({ remoteId: 'sent-1' }),
      saveDraft: saveDraftSpy,
    };

    try {
      const db1 = openDatabase(dbPath);
      insertAccount(db1, {
        id: 'acc-1',
        kind: 'imap',
        email: 'patrick@example.com',
        displayName: 'Patrick',
        imapHost: '127.0.0.1',
        imapPort: 1143,
        smtpHost: '127.0.0.1',
        smtpPort: 1025,
        tlsMode: 'proton-bridge',
      });

      const service1 = new ComposeService({ db: db1, getProvider: () => mockProvider });
      const saved = await service1.saveDraft({
        accountId: 'acc-1',
        to: ['clara@studio.example'],
        cc: [],
        subject: 'Draft subject',
        bodyText: 'Draft body text',
        bodyHtml: '<p>Draft body text</p>',
      });
      expect(saved.remoteId).toBe('Drafts:99');
      expect(saveDraftSpy).toHaveBeenCalledTimes(1);
      db1.close();

      // Reopen DB (simulating full app restart) and verify draft survives!
      const db2 = openDatabase(dbPath);
      const service2 = new ComposeService({ db: db2, getProvider: () => mockProvider });
      const drafts = service2.listDrafts('acc-1');
      expect(drafts).toHaveLength(1);
      expect(drafts[0]?.subject).toBe('Draft subject');
      expect(drafts[0]?.to).toEqual(['clara@studio.example']);
      expect(drafts[0]?.remoteId).toBe('Drafts:99');
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends reply with threading headers, removes draft, and promotes sender to personal', async () => {
    const db = openDatabase(':memory:');
    try {
      insertAccount(db, {
        id: 'acc-1',
        kind: 'imap',
        email: 'patrick@example.com',
        displayName: 'Patrick',
        imapHost: '127.0.0.1',
        imapPort: 1143,
        smtpHost: '127.0.0.1',
        smtpPort: 1025,
        tlsMode: 'proton-bridge',
      });

      // Seed an automated message from hello@vendor.example that initially lands in a stack.
      upsertMessagesBatch(db, 'acc-1', [
        {
          remoteId: 'INBOX:1',
          folderRemoteId: 'INBOX',
          folderRole: 'inbox',
          uid: 1,
          rfcMessageId: '<orig-1@vendor.example>',
          references: [],
          from: { name: 'Vendor', address: 'hello@vendor.example' },
          to: [{ name: 'Patrick', address: 'patrick@example.com' }],
          cc: [],
          subject: 'Onboarding follow-up',
          snippet: 'Let us know if you need help.',
          date: 1700000000000,
          size: 400,
          flags: [],
          hasAttachments: false,
          headers: { 'list-unsubscribe': '<https://vendor.example/unsub>' },
          isRead: false,
          isStarred: false,
          inInbox: true,
          isDraft: false,
          isSent: false,
        },
      ]);
      rebuildImapThreads(db, 'acc-1');
      classifyAccountThreads(db, 'acc-1');

      const before = listInboxThreads(db, 'acc-1');
      expect(before.personal).toHaveLength(0);
      expect(before.stacks.length).toBeGreaterThan(0);
      const thread = before.stacks[0]?.threads[0];
      if (!thread) throw new Error('Expected stacked thread');

      let sentMime = '';
      const mockProvider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [],
        initialSync: async () => ({}),
        incrementalSync: async (s) => ({ changes: [], state: s }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: vi.fn(async (mime) => {
          sentMime = mime.toString('utf8');
          return { remoteId: 'Sent:50' };
        }),
        saveDraft: async () => ({ remoteId: 'Drafts:1' }),
      };

      const service = new ComposeService({ db, getProvider: () => mockProvider });
      const ctx = await service.getReplyContext(thread.latestMessageId, 'reply');
      expect(ctx?.to).toEqual(['hello@vendor.example']);
      expect(ctx?.inReplyTo).toBe('<orig-1@vendor.example>');
      expect(ctx?.subject).toBe('Re: Onboarding follow-up');

      const draft = await service.saveDraft({
        accountId: 'acc-1',
        threadId: thread.id,
        to: ctx?.to ?? [],
        cc: [],
        subject: ctx?.subject ?? '',
        bodyText: 'Thanks, I have one question.',
        bodyHtml: '<p>Thanks, I have one question.</p>',
        inReplyTo: ctx?.inReplyTo,
        references: ctx?.references,
      });

      const res = await service.sendMail({
        draftId: draft.id,
        accountId: 'acc-1',
        threadId: thread.id,
        to: ctx?.to ?? [],
        cc: [],
        subject: ctx?.subject ?? '',
        bodyText: 'Thanks, I have one question.',
        bodyHtml: '<p>Thanks, I have one question.</p>',
        inReplyTo: ctx?.inReplyTo,
        references: ctx?.references,
      });

      expect(res.ok).toBe(true);
      expect(sentMime).toContain('In-Reply-To: <orig-1@vendor.example>');
      expect(sentMime).toContain('References: <orig-1@vendor.example>');
      expect(service.listDrafts('acc-1')).toHaveLength(0);

      // Thread is now promoted to personal!
      const after = listInboxThreads(db, 'acc-1');
      expect(after.personal).toHaveLength(1);
      expect(after.personal[0]?.id).toBe(thread.id);
    } finally {
      db.close();
    }
  });

  it('supports Bcc in saveDraft and sendMail, allows Bcc-only send, and rejects empty recipients', async () => {
    const db = openDatabase(':memory:');
    try {
      insertAccount(db, {
        id: 'acc-1',
        kind: 'imap',
        email: 'patrick@example.com',
        displayName: 'Patrick',
        imapHost: '127.0.0.1',
        imapPort: 1143,
        smtpHost: '127.0.0.1',
        smtpPort: 1025,
        tlsMode: 'proton-bridge',
      });

      let draftMime = '';
      let sentMime = '';
      const mockProvider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [],
        initialSync: async () => ({}),
        incrementalSync: async (s) => ({ changes: [], state: s }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: vi.fn(async (mime) => {
          sentMime = mime.toString('utf8');
          return { remoteId: 'Sent:bcc-1' };
        }),
        saveDraft: vi.fn(async (mime) => {
          draftMime = mime.toString('utf8');
          return { remoteId: 'Drafts:bcc-1' };
        }),
      };

      const service = new ComposeService({ db, getProvider: () => mockProvider });

      await expect(
        service.sendMail({
          accountId: 'acc-1',
          to: [],
          cc: [],
          bcc: [],
          subject: 'No recipients',
          bodyText: 'Should fail',
          bodyHtml: '',
        }),
      ).rejects.toThrow('At least one recipient is required');

      await service.saveDraft({
        accountId: 'acc-1',
        to: [],
        cc: [],
        bcc: ['secret@studio.example'],
        subject: 'Bcc draft',
        bodyText: 'Draft body',
        bodyHtml: '<p>Draft body</p>',
      });
      expect(draftMime).toContain('Bcc: secret@studio.example');

      const res = await service.sendMail({
        accountId: 'acc-1',
        to: [],
        cc: [],
        bcc: ['secret@studio.example'],
        subject: 'Bcc announcement',
        bodyText: 'Hello Bcc',
        bodyHtml: '<p>Hello Bcc</p>',
      });

      expect(res).toEqual({ ok: true, remoteId: 'Sent:bcc-1' });
      expect(sentMime).toContain('Bcc: secret@studio.example');
    } finally {
      db.close();
    }
  });

  it('sends calendar RSVP with text/calendar method=REPLY via provider', async () => {
    const db = openDatabase(':memory:');
    try {
      insertAccount(db, {
        id: 'acc-1',
        kind: 'imap',
        email: 'patrick@example.com',
        displayName: 'Patrick',
        imapHost: '127.0.0.1',
        imapPort: 1143,
        smtpHost: '127.0.0.1',
        smtpPort: 1025,
        tlsMode: 'proton-bridge',
      });

      let sentMime = '';
      const sendSpy = vi.fn(async (mime: Buffer) => {
        sentMime = mime.toString('utf8');
        return { remoteId: 'Sent:rsvp-1' };
      });
      const mockProvider: MailProvider = {
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [],
        initialSync: async () => ({}),
        incrementalSync: async (s) => ({ changes: [], state: s }),
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: '', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: sendSpy,
        saveDraft: async () => ({ remoteId: 'Drafts:1' }),
      };

      const service = new ComposeService({ db, getProvider: () => mockProvider });
      const icsReplyContent = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'METHOD:REPLY',
        'BEGIN:VEVENT',
        'UID:meeting-42@example.com',
        'ATTENDEE;PARTSTAT=TENTATIVE:mailto:patrick@example.com',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const res = await service.sendCalendarRsvp({
        accountId: 'acc-1',
        to: 'organizer@example.com',
        subject: 'Tentative: Sprint Review',
        bodyText: 'Patrick tentatively accepted.',
        icsReplyContent,
        inReplyTo: '<invite-42@example.com>',
        references: ['<invite-42@example.com>'],
      });

      expect(res).toEqual({ ok: true, remoteId: 'Sent:rsvp-1' });
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sentMime).toContain('To: organizer@example.com');
      expect(sentMime).toContain('In-Reply-To: <invite-42@example.com>');
      expect(sentMime).toMatch(/Content-Type:\s*text\/calendar;[^\r\n]*method=REPLY/i);
      expect(sentMime).toContain('PARTSTAT=TENTATIVE');
    } finally {
      db.close();
    }
  });
});
