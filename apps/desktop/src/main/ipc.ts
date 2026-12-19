import type { IpcMain } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc.js';
import type { MailDatabase } from './db/index.js';
import { getHealth, listStacks } from './db/queries.js';

export function registerIpcHandlers(ipc: Pick<IpcMain, 'handle'>, db: MailDatabase): void {
  ipc.handle(IPC_CHANNELS.getHealth, () => getHealth(db));
  ipc.handle(IPC_CHANNELS.listStacks, () => listStacks(db));
}
