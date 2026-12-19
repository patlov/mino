import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '../../shared/ipc.js';
import { openDatabase } from '../db/index.js';
import { registerIpcHandlers } from '../ipc.js';

describe('IPC handlers', () => {
  it('round-trips database queries through registered channels', async () => {
    const db = openDatabase(':memory:');
    const handlers = new Map<string, (...args: unknown[]) => unknown>();

    try {
      registerIpcHandlers(
        {
          handle: (channel, listener) => {
            handlers.set(channel, listener as (...args: unknown[]) => unknown);
          },
        },
        db,
      );

      const getHealth = handlers.get(IPC_CHANNELS.getHealth);
      const listStacks = handlers.get(IPC_CHANNELS.listStacks);
      expect(getHealth).toBeDefined();
      expect(listStacks).toBeDefined();

      const health = await getHealth?.({});
      expect(health).toMatchObject({
        ok: true,
        schemaVersion: 1,
        stackCount: 6,
      });

      const stacks = await listStacks?.({});
      expect(Array.isArray(stacks)).toBe(true);
      expect(stacks).toHaveLength(6);
    } finally {
      db.close();
    }
  });
});
