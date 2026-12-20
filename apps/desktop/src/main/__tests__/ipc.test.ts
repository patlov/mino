import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '../../shared/ipc.js';
import { openDatabase } from '../db/index.js';
import { registerIpcHandlers } from '../ipc.js';
import type { SecretStore } from '../secrets.js';

function createMemorySecretStore(): SecretStore {
  const map = new Map<string, string>();
  return {
    set: (k, v) => {
      map.set(k, v);
    },
    get: (k) => map.get(k) ?? null,
    delete: (k) => {
      map.delete(k);
    },
  };
}

describe('IPC handlers', () => {
  it('round-trips database queries and account lifecycle through registered channels', async () => {
    const db = openDatabase(':memory:');
    const secrets = createMemorySecretStore();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();

    try {
      registerIpcHandlers(
        {
          handle: (channel, listener) => {
            handlers.set(channel, listener as (...args: unknown[]) => unknown);
          },
        },
        {
          db,
          secrets,
          testImapConnection: async () => ({ ok: true, folderCount: 5 }),
        },
      );

      const health = await handlers.get(IPC_CHANNELS.getHealth)?.({});
      expect(health).toMatchObject({ ok: true, schemaVersion: 5, stackCount: 6 });

      const stacks = await handlers.get(IPC_CHANNELS.listStacks)?.({});
      expect(stacks).toHaveLength(6);

      const created = (await handlers.get(IPC_CHANNELS.addImapAccount)?.(
        {},
        {
          email: 'alice@example.com',
          displayName: 'Alice',
          password: 'app-password',
          imapHost: 'imap.example.com',
          imapPort: 993,
          smtpHost: 'smtp.example.com',
          smtpPort: 465,
          tlsMode: 'tls',
        },
      )) as { id: string; email: string };
      expect(created.email).toBe('alice@example.com');
      expect(secrets.get(`account:${created.id}:password`)).toBe('app-password');

      const accounts = (await handlers.get(IPC_CHANNELS.listAccounts)?.({})) as Array<{
        id: string;
      }>;
      expect(accounts).toHaveLength(1);

      await handlers.get(IPC_CHANNELS.removeAccount)?.({}, created.id);
      expect(secrets.get(`account:${created.id}:password`)).toBeNull();
      expect(await handlers.get(IPC_CHANNELS.listAccounts)?.({})).toEqual([]);
    } finally {
      db.close();
    }
  });
});
