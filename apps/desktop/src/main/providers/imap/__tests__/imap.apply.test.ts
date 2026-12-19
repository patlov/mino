import type { ImapFlow, ListResponse, MailboxLockObject } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import { ImapProvider, type ImapProviderConfig } from '../index.js';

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

  it('flags \\Deleted and deletes when trashing from trash folder or when no trash folder exists', async () => {
    const noTrash = createMockImapClient([{ path: 'INBOX', name: 'INBOX' }]);

    await noTrash.provider.apply({
      type: 'trash',
      remoteIds: ['INBOX:7', 'INBOX:8'],
    });

    expect(noTrash.client.messageMove).not.toHaveBeenCalled();
    expect(noTrash.client.messageFlagsAdd).toHaveBeenCalledWith([7, 8], ['\\Deleted'], {
      uid: true,
    });
    expect(noTrash.client.messageDelete).toHaveBeenCalledWith([7, 8], { uid: true });
    expect(noTrash.lockReleases[0]).toHaveBeenCalledTimes(1);

    const alreadyInTrash = createMockImapClient([
      { path: 'Trash', name: 'Trash', specialUse: '\\Trash' },
    ]);

    await alreadyInTrash.provider.apply({
      type: 'trash',
      remoteIds: ['Trash:55'],
    });

    expect(alreadyInTrash.client.messageMove).not.toHaveBeenCalled();
    expect(alreadyInTrash.client.messageFlagsAdd).toHaveBeenCalledWith([55], ['\\Deleted'], {
      uid: true,
    });
    expect(alreadyInTrash.client.messageDelete).toHaveBeenCalledWith([55], { uid: true });
    expect(alreadyInTrash.lockReleases[0]).toHaveBeenCalledTimes(1);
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
