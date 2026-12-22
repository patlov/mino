import type { ImapFlow, ListResponse, MailboxLockObject } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import { detectFolderRole, ImapProvider, type ImapProviderConfig } from '../index.js';

const BASE_CONFIG: ImapProviderConfig = {
  email: 'user@example.com',
  password: 'secret',
  imapHost: 'imap.example.com',
  imapPort: 993,
  smtpHost: 'smtp.example.com',
  smtpPort: 465,
  tlsMode: 'tls',
};

interface MockFolderEntry {
  path: string;
  name: string;
  specialUse?: string;
  flags?: Set<string>;
}

function createMockImapClient(folders: MockFolderEntry[] = []) {
  const lockReleases: Array<ReturnType<typeof vi.fn>> = [];

  const listItems: ListResponse[] = folders.map(
    (f) =>
      ({
        path: f.path,
        name: f.name,
        specialUse: f.specialUse,
        flags: f.flags ?? new Set<string>(),
      }) as ListResponse,
  );

  const client = {
    usable: true,
    on: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    list: vi.fn().mockResolvedValue(listItems),
    mailboxCreate: vi.fn().mockImplementation(async (path: string) => ({
      path,
      created: true,
    })),
    getMailboxLock: vi.fn().mockImplementation(async (path: string) => {
      const release = vi.fn();
      lockReleases.push(release);
      return { path, release } as MailboxLockObject;
    }),
    messageFlagsAdd: vi.fn().mockResolvedValue(true),
    messageFlagsRemove: vi.fn().mockResolvedValue(true),
    messageMove: vi.fn().mockResolvedValue({ path: '', uidMap: new Map() }),
    messageDelete: vi.fn().mockResolvedValue(true),
  };

  const provider = new ImapProvider(BASE_CONFIG, {
    clientFactory: () => client as unknown as ImapFlow,
  });

  return { provider, client, lockReleases };
}

describe('ImapProvider.apply', () => {
  it('stars and unstars messages, grouping UIDs per folder with one lock each', async () => {
    const { provider, client, lockReleases } = createMockImapClient();

    await provider.apply({
      type: 'star',
      remoteIds: ['INBOX:10', 'Work:Client:42', 'INBOX:11', 'Work:Client:43'],
      starred: true,
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(2);
    expect(client.getMailboxLock).toHaveBeenNthCalledWith(1, 'INBOX');
    expect(client.getMailboxLock).toHaveBeenNthCalledWith(2, 'Work:Client');
    expect(client.messageFlagsAdd).toHaveBeenCalledTimes(2);
    expect(client.messageFlagsAdd).toHaveBeenNthCalledWith(1, [10, 11], ['\\Flagged'], {
      uid: true,
    });
    expect(client.messageFlagsAdd).toHaveBeenNthCalledWith(2, [42, 43], ['\\Flagged'], {
      uid: true,
    });
    expect(lockReleases).toHaveLength(2);
    for (const release of lockReleases) {
      expect(release).toHaveBeenCalledTimes(1);
    }

    await provider.apply({
      type: 'star',
      remoteIds: ['INBOX:10'],
      starred: false,
    });

    expect(client.messageFlagsRemove).toHaveBeenCalledWith([10], ['\\Flagged'], { uid: true });
  });

  it('marks messages read and unread', async () => {
    const { provider, client, lockReleases } = createMockImapClient();

    await provider.apply({
      type: 'read',
      remoteIds: ['INBOX:5', 'INBOX:6'],
      read: true,
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('INBOX');
    expect(client.messageFlagsAdd).toHaveBeenCalledWith([5, 6], ['\\Seen'], { uid: true });

    await provider.apply({
      type: 'read',
      remoteIds: ['Sent:9'],
      read: false,
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(2);
    expect(client.getMailboxLock).toHaveBeenLastCalledWith('Sent');
    expect(client.messageFlagsRemove).toHaveBeenCalledWith([9], ['\\Seen'], { uid: true });
    for (const release of lockReleases) {
      expect(release).toHaveBeenCalledTimes(1);
    }
  });

  it('archives messages to existing archive folder and skips messages already in it', async () => {
    const { provider, client, lockReleases } = createMockImapClient([
      { path: 'INBOX', name: 'INBOX' },
      { path: '[Gmail]/All Mail', name: 'All Mail', specialUse: '\\Archive' },
    ]);

    await provider.apply({
      type: 'archive',
      remoteIds: ['INBOX:1', 'INBOX:2', '[Gmail]/All Mail:99'],
    });

    expect(client.mailboxCreate).not.toHaveBeenCalled();
    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('INBOX');
    expect(client.messageMove).toHaveBeenCalledTimes(1);
    expect(client.messageMove).toHaveBeenCalledWith([1, 2], '[Gmail]/All Mail', { uid: true });
    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('auto-creates "Archive" mailbox when no archive folder exists', async () => {
    const { provider, client, lockReleases } = createMockImapClient([
      { path: 'INBOX', name: 'INBOX' },
      { path: 'Sent', name: 'Sent', specialUse: '\\Sent' },
    ]);

    await provider.apply({
      type: 'archive',
      remoteIds: ['INBOX:15', 'INBOX:16'],
    });

    expect(client.mailboxCreate).toHaveBeenCalledTimes(1);
    expect(client.mailboxCreate).toHaveBeenCalledWith('Archive');
    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('INBOX');
    expect(client.messageMove).toHaveBeenCalledWith([15, 16], 'Archive', { uid: true });
    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('unarchives messages to INBOX and skips messages already in INBOX', async () => {
    const { provider, client, lockReleases } = createMockImapClient();

    await provider.apply({
      type: 'unarchive',
      remoteIds: ['Archive:31', 'Archive:32', 'INBOX:4'],
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('Archive');
    expect(client.messageMove).toHaveBeenCalledTimes(1);
    expect(client.messageMove).toHaveBeenCalledWith([31, 32], 'INBOX', { uid: true });
    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('moves messages to trash folder when one exists', async () => {
    const { provider, client, lockReleases } = createMockImapClient([
      { path: 'INBOX', name: 'INBOX' },
      { path: 'Deleted Items', name: 'Deleted Items', specialUse: '\\Trash' },
    ]);

    await provider.apply({
      type: 'trash',
      remoteIds: ['INBOX:21', 'INBOX:22'],
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('INBOX');
    expect(client.messageMove).toHaveBeenCalledWith([21, 22], 'Deleted Items', { uid: true });
    expect(client.messageFlagsAdd).not.toHaveBeenCalled();
    expect(client.messageDelete).not.toHaveBeenCalled();
    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('creates Trash folder when missing and skips messages already in Trash (never expunges)', async () => {
    const noTrash = createMockImapClient([{ path: 'INBOX', name: 'INBOX' }]);

    await noTrash.provider.apply({
      type: 'trash',
      remoteIds: ['INBOX:7', 'INBOX:8'],
    });

    expect(noTrash.client.mailboxCreate).toHaveBeenCalledWith('Trash');
    expect(noTrash.client.messageMove).toHaveBeenCalledWith([7, 8], 'Trash', { uid: true });
    expect(noTrash.client.messageDelete).not.toHaveBeenCalled();
    expect(noTrash.lockReleases[0]).toHaveBeenCalledTimes(1);

    const alreadyInTrash = createMockImapClient([
      { path: 'Trash', name: 'Trash', specialUse: '\\Trash' },
    ]);

    await alreadyInTrash.provider.apply({
      type: 'trash',
      remoteIds: ['Trash:55'],
    });

    expect(alreadyInTrash.client.messageMove).not.toHaveBeenCalled();
    expect(alreadyInTrash.client.messageDelete).not.toHaveBeenCalled();
  });

  it('untrashes messages back to INBOX and skips messages already in INBOX', async () => {
    const { provider, client, lockReleases } = createMockImapClient();

    await provider.apply({
      type: 'untrash',
      remoteIds: ['Trash:88', 'Trash:89', 'INBOX:1'],
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('Trash');
    expect(client.messageMove).toHaveBeenCalledTimes(1);
    expect(client.messageMove).toHaveBeenCalledWith([88, 89], 'INBOX', { uid: true });
    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('moves messages to target folder and skips messages already in target folder', async () => {
    const { provider, client, lockReleases } = createMockImapClient();

    await provider.apply({
      type: 'move',
      remoteIds: ['INBOX:3', 'Work:2026:14', 'Projects:9'],
      folderRemoteId: 'Projects',
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(2);
    expect(client.getMailboxLock).toHaveBeenNthCalledWith(1, 'INBOX');
    expect(client.getMailboxLock).toHaveBeenNthCalledWith(2, 'Work:2026');
    expect(client.messageMove).toHaveBeenCalledTimes(2);
    expect(client.messageMove).toHaveBeenNthCalledWith(1, [3], 'Projects', { uid: true });
    expect(client.messageMove).toHaveBeenNthCalledWith(2, [14], 'Projects', { uid: true });
    for (const release of lockReleases) {
      expect(release).toHaveBeenCalledTimes(1);
    }
  });

  it('releases mailbox lock even when an IMAP command throws', async () => {
    const { provider, client, lockReleases } = createMockImapClient();
    client.messageFlagsAdd.mockRejectedValueOnce(new Error('IMAP STORE failed'));

    await expect(
      provider.apply({ type: 'star', remoteIds: ['INBOX:1'], starred: true }),
    ).rejects.toThrow('IMAP STORE failed');

    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('moves messages to existing spam folder, creates Junk fallback when missing, and records remoteIdMap', async () => {
    const existingSpam = createMockImapClient([
      { path: 'INBOX', name: 'INBOX' },
      { path: 'Junk-E-Mail', name: 'Junk-E-Mail' },
    ]);
    existingSpam.client.messageMove.mockResolvedValueOnce({
      path: 'Junk-E-Mail',
      uidMap: new Map([
        [10, 501],
        [11, 502],
      ]),
    });

    const res = await existingSpam.provider.apply({
      type: 'spam',
      remoteIds: ['INBOX:10', 'INBOX:11', 'Junk-E-Mail:99'],
    });

    expect(existingSpam.client.mailboxCreate).not.toHaveBeenCalled();
    expect(existingSpam.client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(existingSpam.client.getMailboxLock).toHaveBeenCalledWith('INBOX');
    expect(existingSpam.client.messageMove).toHaveBeenCalledWith([10, 11], 'Junk-E-Mail', {
      uid: true,
    });
    expect(res).toEqual({
      remoteIdMap: {
        'INBOX:10': 'Junk-E-Mail:501',
        'INBOX:11': 'Junk-E-Mail:502',
      },
    });
    expect(existingSpam.lockReleases[0]).toHaveBeenCalledTimes(1);

    const noSpam = createMockImapClient([{ path: 'INBOX', name: 'INBOX' }]);
    noSpam.client.messageMove.mockResolvedValueOnce({
      path: 'Junk',
      uidMap: new Map([[7, 200]]),
    });

    const fallbackRes = await noSpam.provider.apply({
      type: 'spam',
      remoteIds: ['INBOX:7'],
    });

    expect(noSpam.client.mailboxCreate).toHaveBeenCalledWith('Junk');
    expect(noSpam.client.messageMove).toHaveBeenCalledWith([7], 'Junk', { uid: true });
    expect(fallbackRes).toEqual({ remoteIdMap: { 'INBOX:7': 'Junk:200' } });
    expect(noSpam.lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('unspams messages back to INBOX, skips messages already in INBOX, and records remoteIdMap', async () => {
    const { provider, client, lockReleases } = createMockImapClient();
    client.messageMove.mockResolvedValueOnce({
      path: 'INBOX',
      uidMap: new Map([
        [41, 801],
        [42, 802],
      ]),
    });

    const res = await provider.apply({
      type: 'unspam',
      remoteIds: ['Junk:41', 'Junk:42', 'INBOX:3'],
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(1);
    expect(client.getMailboxLock).toHaveBeenCalledWith('Junk');
    expect(client.messageMove).toHaveBeenCalledTimes(1);
    expect(client.messageMove).toHaveBeenCalledWith([41, 42], 'INBOX', { uid: true });
    expect(res).toEqual({
      remoteIdMap: {
        'Junk:41': 'INBOX:801',
        'Junk:42': 'INBOX:802',
      },
    });
    expect(lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('detects English and German trash/spam folder names accurately', () => {
    for (const name of ['Junk', 'Junk-E-Mail', 'Spam', 'Bulk', 'Unerwünscht']) {
      expect(detectFolderRole(name)).toBe('spam');
    }
    expect(detectFolderRole('Custom Spam', '\\Junk')).toBe('spam');

    for (const name of [
      'Trash',
      'Deleted',
      'Deleted Items',
      'Deleted Messages',
      'Papierkorb',
      'Gelöschte Elemente',
      'Bin',
    ]) {
      expect(detectFolderRole(name)).toBe('trash');
    }
    expect(detectFolderRole('Custom Trash', '\\Trash')).toBe('trash');
  });

  it('syncs trash and spam folders in initialSync with a 30-day cap and inInbox=false', async () => {
    const searchCalls: Array<{ folder: string; since: Date }> = [];
    const { provider, client } = createMockImapClient([
      { path: 'INBOX', name: 'INBOX' },
      { path: 'Papierkorb', name: 'Papierkorb' },
      { path: 'Junk-E-Mail', name: 'Junk-E-Mail' },
      { path: 'CustomLabel', name: 'CustomLabel' },
    ]);

    let currentFolder = '';
    const clientAny = client as Record<string, unknown>;
    client.getMailboxLock.mockImplementation(async (path: string) => {
      currentFolder = path;
      clientAny.mailbox = {
        path,
        exists: 1,
        uidValidity: 100n,
        uidNext: 2,
        noModseq: true,
      };
      return { path, release: vi.fn() } as MailboxLockObject;
    });
    clientAny.search = vi.fn().mockImplementation(async (query: { since: Date }) => {
      searchCalls.push({ folder: currentFolder, since: query.since });
      return [1];
    });
    clientAny.fetch = vi.fn().mockImplementation(async function* () {
      yield {
        uid: 1,
        flags: new Set<string>(),
        envelope: {
          subject: `Msg in ${currentFolder}`,
          from: [{ name: 'Sender', address: 'sender@example.com' }],
          to: [{ name: 'Me', address: 'user@example.com' }],
          date: new Date(),
        },
        size: 128,
      };
    });

    const synced: Array<{ folderRemoteId: string; folderRole: string; inInbox: boolean }> = [];
    const now = Date.now();
    await provider.initialSync({ sinceDays: 90 }, (batch) => {
      for (const msg of batch) {
        synced.push({
          folderRemoteId: msg.folderRemoteId,
          folderRole: msg.folderRole,
          inInbox: msg.inInbox,
        });
      }
    });

    expect(searchCalls.map((c) => c.folder)).toEqual(['INBOX', 'Papierkorb', 'Junk-E-Mail']);
    const inboxDays = Math.round((now - searchCalls[0].since.getTime()) / 86_400_000);
    const trashDays = Math.round((now - searchCalls[1].since.getTime()) / 86_400_000);
    const spamDays = Math.round((now - searchCalls[2].since.getTime()) / 86_400_000);
    expect(inboxDays).toBe(90);
    expect(trashDays).toBe(30);
    expect(spamDays).toBe(30);

    expect(synced).toEqual([
      { folderRemoteId: 'INBOX', folderRole: 'inbox', inInbox: true },
      { folderRemoteId: 'Papierkorb', folderRole: 'trash', inInbox: false },
      { folderRemoteId: 'Junk-E-Mail', folderRole: 'spam', inInbox: false },
    ]);
  });

  it('permanently deletes messages grouped by folder with uid: true and ignores missing folders/UIDs', async () => {
    const { provider, client, lockReleases } = createMockImapClient();

    await provider.apply({
      type: 'delete_permanently',
      remoteIds: ['Trash:10', 'Junk:20', 'Trash:11', 'Junk:21'],
    });

    expect(client.getMailboxLock).toHaveBeenCalledTimes(2);
    expect(client.getMailboxLock).toHaveBeenNthCalledWith(1, 'Trash');
    expect(client.getMailboxLock).toHaveBeenNthCalledWith(2, 'Junk');
    expect(client.messageDelete).toHaveBeenCalledTimes(2);
    expect(client.messageDelete).toHaveBeenNthCalledWith(1, [10, 11], { uid: true });
    expect(client.messageDelete).toHaveBeenNthCalledWith(2, [20, 21], { uid: true });
    expect(lockReleases).toHaveLength(2);
    for (const release of lockReleases) {
      expect(release).toHaveBeenCalledTimes(1);
    }

    // Missing folder or already-deleted UID errors are ignored gracefully and lock is released
    const failing = createMockImapClient();
    failing.client.getMailboxLock.mockRejectedValueOnce(new Error('Mailbox does not exist'));
    failing.client.messageDelete.mockRejectedValueOnce(new Error('UID not found'));

    await expect(
      failing.provider.apply({
        type: 'delete_permanently',
        remoteIds: ['MissingFolder:1', 'Trash:99'],
      }),
    ).resolves.toBeUndefined();

    expect(failing.client.getMailboxLock).toHaveBeenCalledTimes(2);
    expect(failing.client.messageDelete).toHaveBeenCalledTimes(1);
    expect(failing.client.messageDelete).toHaveBeenCalledWith([99], { uid: true });
    expect(failing.lockReleases).toHaveLength(1);
    expect(failing.lockReleases[0]).toHaveBeenCalledTimes(1);
  });

  it('is a no-op for empty remoteIds and rejects malformed remoteIds before locking', async () => {
    const { provider, client } = createMockImapClient();

    await provider.apply({ type: 'archive', remoteIds: [] });
    expect(client.connect).not.toHaveBeenCalled();
    expect(client.list).not.toHaveBeenCalled();

    await expect(
      provider.apply({ type: 'star', remoteIds: ['malformed-id'], starred: true }),
    ).rejects.toThrow(/Invalid IMAP remoteId/);
    expect(client.getMailboxLock).not.toHaveBeenCalled();
  });
});
