import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { type MailDatabase, openDatabase } from './db/index.js';
import { registerIpcHandlers } from './ipc.js';
import { buildAppShellCsp, classifyExternalUrl, isAllowedAppNavigation } from './security.js';

let db: MailDatabase | null = null;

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
    width: 1120,
    height: 760,
    minWidth: 760,
    minHeight: 520,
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
  const dbPath = join(app.getPath('userData'), 'stack-mail.db');
  db = openDatabase(dbPath);
  registerIpcHandlers(ipcMain, db);
  installCspHeader();
  createMainWindow();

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
  db?.close();
  db = null;
});
