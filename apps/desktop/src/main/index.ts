import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc.js';
import { type MailDatabase, openDatabase } from './db/index.js';
import { registerIpcHandlers } from './ipc.js';
import { autodiscoverImap } from './providers/imap/autodiscover.js';
import { ImapProvider, testImapConnection } from './providers/imap/index.js';
import { createFileSecretStore } from './secrets.js';
import { buildAppShellCsp, classifyExternalUrl, isAllowedAppNavigation } from './security.js';
import { SyncManager } from './sync/manager.js';

let db: MailDatabase | null = null;
let syncManager: SyncManager | null = null;

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

async function openExternalSafely(rawUrl: string): Promise<void> {
  const decision = classifyExternalUrl(rawUrl);
  if (decision.action === 'open') {
    await shell.openExternal(rawUrl);
    return;
  }
  if (decision.action === 'confirm') {
    const result = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Cancel', 'Open Link'],
      defaultId: 0,
      cancelId: 0,
      title: 'Open external link',
      message: `Open this ${decision.protocol} link in your default application?`,
      detail: rawUrl,
    });
    if (result.response === 1) {
      await shell.openExternal(rawUrl);
    }
  }
}

function createMainWindow(): BrowserWindow {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 780,
    minHeight: 540,
    title: 'Stack Mail',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppNavigation(url, devServerUrl)) {
      event.preventDefault();
      void openExternalSafely(url);
    }
  });

  win.webContents.on('will-frame-navigate', (event) => {
    if (!isAllowedAppNavigation(event.url, devServerUrl)) {
      event.preventDefault();
      void openExternalSafely(event.url);
    }
  });

  win.webContents.on('update-target-url', (_event, url) => {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.linkHoverChanged, url);
    }
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

function installCspHeader(): void {
  const csp = buildAppShellCsp(process.env.ELECTRON_RENDERER_URL);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  const dbPath = join(userData, 'stack-mail.db');
  db = openDatabase(dbPath);
  const secrets = createFileSecretStore(join(userData, 'secrets.json'), safeStorage);

  syncManager = new SyncManager(
    db,
    (account) => {
      if (account.kind === 'imap' && account.imapHost && account.imapPort) {
        const password = secrets.get(`account:${account.id}:password`);
        if (!password) {
          return null;
        }
        return new ImapProvider({
          email: account.email,
          password,
          imapHost: account.imapHost,
          imapPort: account.imapPort,
          smtpHost: account.smtpHost ?? account.imapHost,
          smtpPort: account.smtpPort ?? 465,
          tlsMode: account.tlsMode ?? 'tls',
        });
      }
      return null;
    },
    join(userData, 'attachments'),
    {
      onThreadsChanged: (accountId) => broadcast(IPC_CHANNELS.threadsChanged, accountId),
      onSyncStatusChanged: (status) => broadcast(IPC_CHANNELS.syncStatusChanged, status),
    },
  );

  registerIpcHandlers(ipcMain, {
    db,
    secrets,
    syncManager,
    autodiscoverImap: (email, protonBridge) => autodiscoverImap(email, protonBridge),
    testImapConnection: (input) =>
      testImapConnection({
        email: input.email,
        password: input.password,
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        tlsMode: input.tlsMode,
      }),
    openPath: (filePath) => shell.openPath(filePath),
    showSaveDialog: async (defaultFilename) => {
      const result = await dialog.showSaveDialog({ defaultPath: defaultFilename });
      return result.canceled ? null : (result.filePath ?? null);
    },
  });

  installCspHeader();
  createMainWindow();
  syncManager.startAll();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  void syncManager?.stopAll();
  syncManager = null;
  db?.close();
  db = null;
});
