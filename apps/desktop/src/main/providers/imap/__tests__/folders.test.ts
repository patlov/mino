import { describe, expect, it } from 'vitest';
import { detectFolderRole } from '../folders.js';

describe('detectFolderRole', () => {
  it('prioritizes SPECIAL-USE attribute over folder name', () => {
    expect(detectFolderRole('Custom Folder', '\\Inbox')).toBe('inbox');
    expect(detectFolderRole('Outgoing', '\\Sent')).toBe('sent');
    expect(detectFolderRole('Work In Progress', '\\Drafts')).toBe('drafts');
    expect(detectFolderRole('Vault', '\\Archive')).toBe('archive');
    expect(detectFolderRole('Everything', '\\All')).toBe('archive');
    expect(detectFolderRole('Dumpster', '\\Trash')).toBe('trash');
    expect(detectFolderRole('Unsolicited', '\\Junk')).toBe('spam');
  });

  it('detects SPECIAL-USE from flags Set or array', () => {
    expect(detectFolderRole('My Box', undefined, new Set(['\\HasNoChildren', '\\Sent']))).toBe(
      'sent',
    );
    expect(detectFolderRole('My Box', null, ['\\HasNoChildren', '\\Trash'])).toBe('trash');
    expect(detectFolderRole('My Box', null, ['\\All'])).toBe('archive');
    expect(detectFolderRole('My Box', null, ['\\Junk'])).toBe('spam');
  });

  it('detects common English folder names case-insensitively', () => {
    expect(detectFolderRole('INBOX')).toBe('inbox');
    expect(detectFolderRole('Sent')).toBe('sent');
    expect(detectFolderRole('Sent Items')).toBe('sent');
    expect(detectFolderRole('Sent Mail')).toBe('sent');
    expect(detectFolderRole('Sent Messages')).toBe('sent');
    expect(detectFolderRole('Drafts')).toBe('drafts');
    expect(detectFolderRole('Draft')).toBe('drafts');
    expect(detectFolderRole('Archive')).toBe('archive');
    expect(detectFolderRole('All Mail')).toBe('archive');
    expect(detectFolderRole('Trash')).toBe('trash');
    expect(detectFolderRole('Deleted')).toBe('trash');
    expect(detectFolderRole('Deleted Items')).toBe('trash');
    expect(detectFolderRole('Deleted Messages')).toBe('trash');
    expect(detectFolderRole('Bin')).toBe('trash');
    expect(detectFolderRole('Spam')).toBe('spam');
    expect(detectFolderRole('Junk')).toBe('spam');
    expect(detectFolderRole('Junk E-mail')).toBe('spam');
    expect(detectFolderRole('Bulk Mail')).toBe('spam');
  });

  it('detects common German folder names case-insensitively', () => {
    expect(detectFolderRole('Posteingang')).toBe('inbox');
    expect(detectFolderRole('Gesendet')).toBe('sent');
    expect(detectFolderRole('Gesendete Objekte')).toBe('sent');
    expect(detectFolderRole('Gesendete Elemente')).toBe('sent');
    expect(detectFolderRole('Entwürfe')).toBe('drafts');
    expect(detectFolderRole('Entwuerfe')).toBe('drafts');
    expect(detectFolderRole('Archiv')).toBe('archive');
    expect(detectFolderRole('Alle Nachrichten')).toBe('archive');
    expect(detectFolderRole('Papierkorb')).toBe('trash');
    expect(detectFolderRole('Gelöschte Elemente')).toBe('trash');
  });

  it('handles INBOX/Gmail prefixed paths and falls back to other for custom folders', () => {
    expect(detectFolderRole('[Gmail]/Sent Mail')).toBe('sent');
    expect(detectFolderRole('INBOX.Drafts')).toBe('drafts');
    expect(detectFolderRole('Receipts')).toBe('other');
    expect(detectFolderRole('Projects/2026')).toBe('other');
  });
});
