import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type MailApi } from '../shared/ipc.js';

const mailApi: MailApi = {
  getHealth: () => ipcRenderer.invoke(IPC_CHANNELS.getHealth),
  listStacks: () => ipcRenderer.invoke(IPC_CHANNELS.listStacks),
};

contextBridge.exposeInMainWorld('mail', mailApi);
