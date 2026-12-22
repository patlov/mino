import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell,
} from 'electron';
import { IPC_CHANNELS, type MailtoPayload, type UpdateCheckResult } from '../shared/ipc.js';
import { extractAllThreadsIntelligence } from './agent/extractor.js';
import { runAllEnabledAgentRules } from './agent/rules.js';
import { runLlmFallbackForAccount } from './classify/llm.js';
import { ComposeService } from './compose/service.js';
import { type MailDatabase, openDatabase } from './db/index.js';
import { classifyAllThreads, getPersonalUnreadTotal, wakeDueSnoozedThreads } from './db/queries.js';
import { registerIpcHandlers } from './ipc.js';
import { parseMailtoUrl } from './mailto.js';
import { NotificationService } from './notifications.js';
import { buildPaperCutContext, submitPaperCut } from './papercut.js';
import { GmailProvider } from './providers/gmail/index.js';
import { type OAuthTokens, runGmailOAuthLoopback } from './providers/gmail/oauth.js';
import { autodiscoverImap } from './providers/imap/autodiscover.js';
import { ImapProvider, testImapConnection } from './providers/imap/index.js';
import { MicrosoftProvider } from './providers/microsoft/index.js';
import {
  type MicrosoftOAuthTokens,
  runMicrosoftOAuthLoopback,
} from './providers/microsoft/oauth.js';
import { createFileSecretStore } from './secrets.js';
import { buildAppShellCsp, classifyExternalUrl, isAllowedAppNavigation } from './security.js';
import { GITHUB_UPDATE_TOKEN_SECRET, getAppSettings } from './settings.js';
import { SyncManager } from './sync/manager.js';
import { OutboxActionService } from './sync/outbox.js';
import {
  BackgroundUpdateMonitor,
  checkForUpdates,
  installMacDmgUpdate,
  isAllowedUpdateUrl,
} from './updates.js';

interface StoredGmailSecret {
  clientId: string;
  clientSecret?: string;
  tokens: OAuthTokens;
}

interface StoredMicrosoftSecret {
  clientId: string;
  tenantId?: string;
  tokens: MicrosoftOAuthTokens;
}

function loadLocalEnv(): void {
  const candidates = [
    join(process.cwd(), '.env'),
    join(process.cwd(), '../../.env'),
    join(app.getPath('userData'), '.env'),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        const value = line
          .slice(eq + 1)
          .trim()
          .replace(/^["']|["']$/g, '');
        if (key && !(key in process.env)) {
          process.env[key] = value;
        }
      }
    } catch {
      // Ignore unreadable local .env files.
    }
  }
}

let db: MailDatabase | null = null;
let syncManager: SyncManager | null = null;
let outboxService: OutboxActionService | null = null;
let updateMonitor: BackgroundUpdateMonitor | null = null;
let snoozeTimer: ReturnType<typeof setInterval> | null = null;
let pendingMailto: MailtoPayload | null = null;
let pendingUpdatePrompt: UpdateCheckResult | null = null;

function updateDockBadge(): void {
  if (!db) return;
  try {
    const unread = getPersonalUnreadTotal(db);
    if (process.platform === 'darwin' && app.dock) {
      app.dock.setBadge(unread > 0 ? String(unread) : '');
    } else if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(unread);
    }
  } catch {
    // Ignore badge errors in headless/test environments.
  }
}

function broadcast(channel: string, payload: unknown): void {
  if (channel === IPC_CHANNELS.threadsChanged) {
    updateDockBadge();
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function deliverMailto(rawUrl: string): void {
  const parsed = parseMailtoUrl(rawUrl);
  if (!parsed) return;
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send(IPC_CHANNELS.mailtoRequested, parsed);
    return;
  }
  pendingMailto = parsed;
}

function deliverOpenUpdatePrompt(info: UpdateCheckResult): void {
  let win = BrowserWindow.getAllWindows()[0];
  if (!win || win.isDestroyed()) {
    pendingUpdatePrompt = info;
    win = createMainWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (win.webContents.isLoading()) {
    pendingUpdatePrompt = info;
    return;
  }
  win.webContents.send(IPC_CHANNELS.openUpdatePromptRequested, info);
}

function notifyUpdateAvailable(info: UpdateCheckResult): void {
  if (!info.updateAvailable || !info.latestVersion) return;
  if (!Notification.isSupported()) return;
  try {
    const notification = new Notification({
      title: `Mino v${info.latestVersion} is available`,
      body: info.canInstallInApp
        ? 'Click to review and install the update.'
        : 'Click to view and download the new release.',
      silent: false,
    });
    notification.on('click', () => {
      deliverOpenUpdatePrompt(info);
    });
    notification.show();
  } catch {
    // Ignore notification errors in headless/test environments.
  }
}

function escapePrintHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function printThreadWindow(threadId: number): Promise<{ ok: boolean }> {
  if (!syncManager) return { ok: false };
  const detail = await syncManager.getThreadDetail(threadId);
  if (!detail) return { ok: false };

  const messagesHtml = detail.messages
    .map((m) => {
      const from = m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr;
      const to = m.to.map((r) => (r.name ? `${r.name} <${r.address}>` : r.address)).join(', ');
      const dateStr = m.date ? new Date(m.date).toLocaleString() : '';
      const body = m.bodyHtml
        ? m.bodyHtml
            .replace(/<(script|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
            .replace(/<(script|iframe|object|embed|form|link|meta|base)\b[^>]*>/gi, '')
            .replace(/\s+\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        : `<pre style="white-space:pre-wrap;font-family:inherit;margin:0">${escapePrintHtml(m.bodyText ?? m.snippet ?? '')}</pre>`;
      return `
        <article class="msg">
          <header class="msg-head">
            <div><strong>From:</strong> ${escapePrintHtml(from)}</div>
            ${to ? `<div><strong>To:</strong> ${escapePrintHtml(to)}</div>` : ''}
            <div><strong>Date:</strong> ${escapePrintHtml(dateStr)}</div>
          </header>
          <div class="msg-body">${body}</div>
        </article>
      `;
    })
    .join('');

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
<title>${escapePrintHtml(detail.subject || '(No subject)')}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 28px; font-size: 13px; line-height: 1.5; }
  h1 { font-size: 18px; margin: 0 0 18px; padding-bottom: 10px; border-bottom: 1px solid #ddd; }
  .msg { margin-bottom: 20px; padding-bottom: 16px; border-bottom: 1px solid #eee; page-break-inside: avoid; }
  .msg-head { font-size: 12px; color: #444; margin-bottom: 10px; line-height: 1.45; }
  .msg-body img { max-width: 100%; height: auto; }
</style>
</head>
<body>
  <h1>${escapePrintHtml(detail.subject || '(No subject)')}</h1>
  ${messagesHtml}
</body>
</html>`;

  const printWin = new BrowserWindow({
    show: false,
    width: 820,
    height: 1000,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });

  await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return new Promise<{ ok: boolean }>((resolve) => {
    printWin.webContents.print({ silent: false, printBackground: true }, (success) => {
      if (!printWin.isDestroyed()) {
        printWin.close();
      }
      resolve({ ok: success });
    });
  });
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  deliverMailto(url);
});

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
    title: 'Mino',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 11 } }
      : {}),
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

  win.webContents.on('did-finish-load', () => {
    if (pendingMailto) {
      const payload = pendingMailto;
      pendingMailto = null;
      win.webContents.send(IPC_CHANNELS.mailtoRequested, payload);
    }
    if (pendingUpdatePrompt) {
      const payload = pendingUpdatePrompt;
      pendingUpdatePrompt = null;
      win.webContents.send(IPC_CHANNELS.openUpdatePromptRequested, payload);
    } else {
      const cachedUpdate = updateMonitor?.getLastResult();
      if (cachedUpdate?.updateAvailable) {
        win.webContents.send(IPC_CHANNELS.updateAvailable, cachedUpdate);
      }
    }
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

  win.on('focus', () => {
    syncManager?.setAppFocused(true);
    void updateMonitor?.checkNow('focus');
  });
  win.on('blur', () => syncManager?.setAppFocused(false));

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

function migrateLegacyDataIfNeeded(userData: string): void {
  const minoDb = join(userData, 'mino.db');
  if (existsSync(minoDb)) {
    return;
  }
  const legacyDirs = [
    userData,
    join(userData, '..', 'Stack Mail'),
    join(userData, '..', '@stack-mail', 'desktop'),
  ];
  for (const dir of legacyDirs) {
    const legacyDb = join(dir, 'stack-mail.db');
    if (!existsSync(legacyDb)) continue;
    mkdirSync(userData, { recursive: true });
    copyFileSync(legacyDb, minoDb);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(`${legacyDb}${suffix}`)) {
        copyFileSync(`${legacyDb}${suffix}`, `${minoDb}${suffix}`);
      }
    }
    const legacySecrets = join(dir, 'secrets.json');
    const targetSecrets = join(userData, 'secrets.json');
    if (existsSync(legacySecrets) && !existsSync(targetSecrets)) {
      copyFileSync(legacySecrets, targetSecrets);
    }
    break;
  }
}

app.whenReady().then(() => {
  loadLocalEnv();
  const userData = app.getPath('userData');
  migrateLegacyDataIfNeeded(userData);
  const dbPath = join(userData, 'mino.db');
  db = openDatabase(dbPath);
  const secrets = createFileSecretStore(join(userData, 'secrets.json'), safeStorage);

  const notifications = new NotificationService();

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
      if (account.kind === 'gmail') {
        const rawSecret = secrets.get(`account:${account.id}:gmail-oauth`);
        if (!rawSecret) {
          return null;
        }
        try {
          const stored = JSON.parse(rawSecret) as StoredGmailSecret;
          return new GmailProvider({
            email: account.email,
            oauth: {
              clientId: stored.clientId,
              clientSecret: stored.clientSecret,
            },
            tokens: stored.tokens,
            onTokensUpdated: (tokens) => {
              const updated: StoredGmailSecret = { ...stored, tokens };
              secrets.set(`account:${account.id}:gmail-oauth`, JSON.stringify(updated));
            },
          });
        } catch {
          return null;
        }
      }
      if (account.kind === 'microsoft') {
        const rawSecret = secrets.get(`account:${account.id}:microsoft-oauth`);
        if (!rawSecret) {
          return null;
        }
        try {
          const stored = JSON.parse(rawSecret) as StoredMicrosoftSecret;
          return new MicrosoftProvider({
            clientId: stored.clientId,
            tenantId: stored.tenantId,
            tokens: stored.tokens,
            onTokensUpdated: (tokens) => {
              const updated: StoredMicrosoftSecret = { ...stored, tokens };
              secrets.set(`account:${account.id}:microsoft-oauth`, JSON.stringify(updated));
            },
          });
        } catch {
          return null;
        }
      }
      return null;
    },
    join(userData, 'attachments'),
    {
      onThreadsChanged: (accountId) => broadcast(IPC_CHANNELS.threadsChanged, accountId),
      onSyncStatusChanged: (status) => broadcast(IPC_CHANNELS.syncStatusChanged, status),
      onBeforeSync: async (accountId) => {
        await outboxService?.resetAndFlushAccount(accountId);
      },
      onNewMessages: (messageIds) => {
        if (db) {
          notifications.notifyForNewMessages(db, messageIds);
        }
      },
      onAfterClassify: (accountId) => {
        if (!db) return;
        const currentDb = db;
        extractAllThreadsIntelligence(currentDb, accountId);
        runAllEnabledAgentRules(currentDb, {
          outbox: outboxService ?? undefined,
          onThreadsChanged: (acc) => broadcast(IPC_CHANNELS.threadsChanged, acc),
        });
        void runLlmFallbackForAccount(currentDb, secrets, accountId)
          .then((res) => {
            if (res.updatedThreads > 0) {
              extractAllThreadsIntelligence(currentDb, accountId);
              broadcast(IPC_CHANNELS.threadsChanged, accountId);
            }
          })
          .catch(() => {
            // Optional LLM fallback never disrupts sync.
          });
      },
    },
  );

  outboxService = new OutboxActionService(
    db,
    (accountId) => syncManager?.getProviderForAccount(accountId) ?? null,
    {
      onThreadsChanged: (accountId) => broadcast(IPC_CHANNELS.threadsChanged, accountId),
    },
  );

  const composeService = new ComposeService({
    db,
    getProvider: (accountId) => syncManager?.getProviderForAccount(accountId) ?? null,
    ensureBodyLoaded: async (messageId) => {
      await syncManager?.getMessageDetail(messageId);
    },
    onThreadsChanged: (accountId) => broadcast(IPC_CHANNELS.threadsChanged, accountId),
  });

  // Ensure existing locally cached threads pick up updated deterministic classifier & extraction rules on launch.
  classifyAllThreads(db);
  extractAllThreadsIntelligence(db);

  registerIpcHandlers(ipcMain, {
    db,
    secrets,
    syncManager,
    outbox: outboxService,
    compose: composeService,
    pickAttachments: async () => {
      const res = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
      });
      if (res.canceled) return [];
      return res.filePaths.map((filePath) => ({
        filename: basename(filePath),
        path: filePath,
        size: statSync(filePath).size,
      }));
    },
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
    connectGmail: async (clientIdOverride) => {
      const envClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
      const overrideId = clientIdOverride?.trim();
      const clientId = overrideId || envClientId;
      const clientSecret =
        !overrideId || overrideId === envClientId
          ? process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() || undefined
          : undefined;
      if (!clientId) {
        throw new Error(
          'Missing GOOGLE_OAUTH_CLIENT_ID. Set it in .env or enter a Google OAuth Desktop Client ID.',
        );
      }
      const tokens = await runGmailOAuthLoopback({ clientId, clientSecret }, async (authUrl) => {
        await shell.openExternal(authUrl);
      });
      const probe = new GmailProvider({
        email: '',
        oauth: { clientId, clientSecret },
        tokens,
      });
      const profile = await probe.getProfile();
      const payload: StoredGmailSecret = { clientId, clientSecret, tokens };
      return {
        email: profile.emailAddress,
        displayName: profile.emailAddress.split('@')[0] || profile.emailAddress,
        secretPayload: JSON.stringify(payload),
      };
    },
    connectMicrosoft: async (clientIdOverride) => {
      const envClientId = process.env.MICROSOFT_CLIENT_ID?.trim();
      const overrideId = clientIdOverride?.trim();
      const clientId = overrideId || envClientId;
      const tenantId = process.env.MICROSOFT_TENANT_ID?.trim() || 'common';
      if (!clientId) {
        throw new Error(
          'Missing MICROSOFT_CLIENT_ID. Set it in .env or enter an Azure App Registration Client ID (Public client / Mobile & desktop).',
        );
      }
      const { tokens } = await runMicrosoftOAuthLoopback(
        { clientId, tenantId },
        async (authUrl) => {
          await shell.openExternal(authUrl);
        },
      );
      const probe = new MicrosoftProvider({
        clientId,
        tenantId,
        tokens,
      });
      const profile = await probe.getProfile();
      const payload: StoredMicrosoftSecret = { clientId, tenantId, tokens };
      return {
        email: profile.email,
        displayName: profile.displayName || profile.email.split('@')[0] || profile.email,
        secretPayload: JSON.stringify(payload),
      };
    },
    openPath: (filePath) => shell.openPath(filePath),
    openExternal: (url) => openExternalSafely(url),
    printThread: (threadId) => printThreadWindow(threadId),
    capturePaperCutContext: async () => {
      let screenshotDataUrl: string | null = null;
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed()) {
        try {
          const image = await win.webContents.capturePage();
          const size = image.getSize();
          const resized = size.width > 1280 ? image.resize({ width: 1280 }) : image;
          screenshotDataUrl = `data:image/png;base64,${resized.toPNG().toString('base64')}`;
        } catch {
          screenshotDataUrl = null;
        }
      }
      return buildPaperCutContext({
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron ?? 'unknown',
        repo: db ? getAppSettings(db, secrets).paperCutRepo : '',
        screenshotDataUrl,
      });
    },
    submitPaperCutReport: async (input) =>
      submitPaperCut(input, {
        openExternal: (url) => shell.openExternal(url),
      }),
    checkForUpdates: async () => {
      const runCheck = () =>
        checkForUpdates({
          currentVersion: app.getVersion(),
          repo: db ? getAppSettings(db, secrets).paperCutRepo : '',
          githubToken: secrets.get(GITHUB_UPDATE_TOKEN_SECRET) ?? null,
          arch: process.arch,
        });
      if (updateMonitor) {
        const res = await updateMonitor.checkNow('manual');
        if (res) return res;
      }
      return runCheck();
    },
    installUpdate: async () => {
      const githubToken = secrets.get(GITHUB_UPDATE_TOKEN_SECRET) ?? null;
      const latest = await checkForUpdates({
        currentVersion: app.getVersion(),
        repo: db ? getAppSettings(db, secrets).paperCutRepo : '',
        githubToken,
        arch: process.arch,
      });
      if (!latest.updateAvailable || !latest.latestVersion) {
        return {
          ok: false,
          error: latest.error || 'Mino is already up to date.',
        };
      }
      return installMacDmgUpdate({
        update: latest,
        githubToken,
        onProgress: (progress) => broadcast(IPC_CHANNELS.updateProgress, progress),
        onRelaunchQuit: () => {
          app.quit();
        },
      });
    },
    openUpdateUrl: async (rawUrl) => {
      if (!isAllowedUpdateUrl(rawUrl)) {
        return { ok: false, error: 'Blocked non-GitHub update URL.' };
      }
      await shell.openExternal(rawUrl);
      return { ok: true };
    },
    showSaveDialog: async (defaultFilename) => {
      const result = await dialog.showSaveDialog({ defaultPath: defaultFilename });
      return result.canceled ? null : (result.filePath ?? null);
    },
    onThreadsChanged: (accountId) => broadcast(IPC_CHANNELS.threadsChanged, accountId),
    onClassifierProgress: (progress) => broadcast(IPC_CHANNELS.classifierProgress, progress),
  });

  installCspHeader();
  try {
    if (app.isPackaged) {
      app.setAsDefaultProtocolClient('mailto');
    }
  } catch {
    // Best-effort protocol registration.
  }

  // Handle mailto: URL passed via command line args
  const argMailto = process.argv.find((arg) => arg.toLowerCase().startsWith('mailto:'));
  if (argMailto) {
    deliverMailto(argMailto);
  }

  // Wake any snoozed threads that are already due and keep checking every 30s
  if (wakeDueSnoozedThreads(db).length > 0) {
    broadcast(IPC_CHANNELS.threadsChanged, '*');
  }
  updateDockBadge();
  snoozeTimer = setInterval(() => {
    if (!db) return;
    const woken = wakeDueSnoozedThreads(db);
    if (woken.length > 0) {
      broadcast(IPC_CHANNELS.threadsChanged, '*');
    }
  }, 30_000);

  updateMonitor = new BackgroundUpdateMonitor({
    check: () =>
      checkForUpdates({
        currentVersion: app.getVersion(),
        repo: db ? getAppSettings(db, secrets).paperCutRepo : '',
        githubToken: secrets.get(GITHUB_UPDATE_TOKEN_SECRET) ?? null,
        arch: process.arch,
      }),
    onResult: (result, reason) => {
      // Broadcast successful background checks (or any update discovery) so the titlebar pill updates live.
      if (reason !== 'manual' && (!result.error || result.updateAvailable)) {
        broadcast(IPC_CHANNELS.updateAvailable, result);
      }
    },
    onNewUpdateDiscovered: (result) => {
      notifyUpdateAvailable(result);
    },
  });
  updateMonitor.start();
  powerMonitor.on('resume', () => {
    void updateMonitor?.checkNow('resume');
  });

  createMainWindow();
  syncManager.startAll();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
    void updateMonitor?.checkNow('focus');
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (snoozeTimer) {
    clearInterval(snoozeTimer);
    snoozeTimer = null;
  }
  updateMonitor?.stop();
  updateMonitor = null;
  outboxService?.stop();
  outboxService = null;
  void syncManager?.stopAll();
  syncManager = null;
  db?.close();
  db = null;
});
