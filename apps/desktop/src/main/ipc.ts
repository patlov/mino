import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import type { IpcMain } from 'electron';
import {
  type AccountSummary,
  type AutodiscoverResult,
  type ComposeAttachmentInput,
  type ComposeDraftInput,
  type ConnectionTestResult,
  type ImapAccountInput,
  IPC_CHANNELS,
  type MoveSenderInput,
  type PaperCutContext,
  type SubmitPaperCutInput,
  type SubmitPaperCutResult,
  type UpdateAppSettingsInput,
  type UpdateCheckResult,
} from '../shared/ipc.js';
import { isExecutableAttachment } from './attachments.js';
import { runLlmFallbackForAccount, testLlmClassifierConnection } from './classify/llm.js';
import type { ComposeService } from './compose/service.js';
import type { MailDatabase } from './db/index.js';
import {
  classifyAllThreads,
  deleteAccount,
  getHealth,
  insertAccount,
  listAccounts,
  listInboxMessages,
  listInboxThreads,
  listStacks,
  listStarredThreads,
  upsertStackOverride,
} from './db/queries.js';
import { searchLocalThreads } from './search/index.js';
import type { SecretStore } from './secrets.js';
import {
  allowImageSender,
  getAppSettings,
  listAllowedImageSenders,
  revokeImageSender,
  updateAppSettings,
} from './settings.js';
import type { SyncManager } from './sync/manager.js';
import type { OutboxActionService } from './sync/outbox.js';

export interface IpcDependencies {
  db: MailDatabase;
  secrets?: SecretStore;
  syncManager?: SyncManager;
  outbox?: OutboxActionService;
  compose?: ComposeService;
  pickAttachments?: () => Promise<ComposeAttachmentInput[]>;
  autodiscoverImap?: (email: string, protonBridge?: boolean) => Promise<AutodiscoverResult>;
  testImapConnection?: (input: ImapAccountInput) => Promise<ConnectionTestResult>;
  connectGmail?: (clientIdOverride?: string) => Promise<{
    email: string;
    displayName: string;
    secretPayload: string;
  }>;
  openPath?: (filePath: string) => Promise<string>;
  showSaveDialog?: (defaultFilename: string) => Promise<string | null>;
  capturePaperCutContext?: () => Promise<PaperCutContext>;
  submitPaperCutReport?: (input: SubmitPaperCutInput) => Promise<SubmitPaperCutResult>;
  checkForUpdates?: () => Promise<UpdateCheckResult>;
  openUpdateUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onThreadsChanged?: (accountId: string) => void;
}

function toAccountSummary(account: AccountSummary): AccountSummary {
  return {
    id: account.id,
    kind: account.kind,
    email: account.email,
    displayName: account.displayName,
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    tlsMode: account.tlsMode,
    createdAt: account.createdAt,
  };
}

export function registerIpcHandlers(ipc: Pick<IpcMain, 'handle'>, deps: IpcDependencies): void {
  const { db } = deps;

  ipc.handle(IPC_CHANNELS.getHealth, () => getHealth(db));
  ipc.handle(IPC_CHANNELS.listStacks, () => listStacks(db));
  ipc.handle(IPC_CHANNELS.listAccounts, () => listAccounts(db).map(toAccountSummary));

  ipc.handle(
    IPC_CHANNELS.autodiscoverImap,
    async (_event, email: string, protonBridge?: boolean) => {
      if (!deps.autodiscoverImap) {
        throw new Error('IMAP autodiscover not configured');
      }
      return deps.autodiscoverImap(email, protonBridge);
    },
  );

  ipc.handle(IPC_CHANNELS.testImapConnection, async (_event, input: ImapAccountInput) => {
    if (!deps.testImapConnection) {
      throw new Error('IMAP connection tester not configured');
    }
    return deps.testImapConnection(input);
  });

  ipc.handle(IPC_CHANNELS.addImapAccount, async (_event, input: ImapAccountInput) => {
    if (!deps.secrets) {
      throw new Error('Secret store not configured');
    }
    if (deps.testImapConnection) {
      const check = await deps.testImapConnection(input);
      if (!check.ok) {
        throw new Error(check.error ?? 'Connection test failed');
      }
    }

    const id = randomUUID();
    deps.secrets.set(`account:${id}:password`, input.password);
    const created = insertAccount(db, {
      id,
      kind: 'imap',
      email: input.email.trim(),
      displayName: input.displayName.trim() || input.email.trim(),
      imapHost: input.imapHost.trim(),
      imapPort: input.imapPort,
      smtpHost: input.smtpHost.trim(),
      smtpPort: input.smtpPort,
      tlsMode: input.tlsMode,
    });

    if (deps.syncManager) {
      void deps.syncManager.startAccount(id);
    }

    return toAccountSummary(created);
  });

  ipc.handle(IPC_CHANNELS.connectGmailAccount, async (_event, clientIdOverride?: string) => {
    if (!deps.secrets || !deps.connectGmail) {
      throw new Error('Gmail OAuth is not configured');
    }
    const result = await deps.connectGmail(clientIdOverride);
    const id = randomUUID();
    deps.secrets.set(`account:${id}:gmail-oauth`, result.secretPayload);
    const created = insertAccount(db, {
      id,
      kind: 'gmail',
      email: result.email.trim(),
      displayName: result.displayName.trim() || result.email.trim(),
    });
    if (deps.syncManager) {
      void deps.syncManager.startAccount(id);
    }
    return toAccountSummary(created);
  });

  ipc.handle(IPC_CHANNELS.removeAccount, async (_event, accountId: string) => {
    await deps.syncManager?.stopAccount(accountId);
    deps.secrets?.delete(`account:${accountId}:password`);
    deps.secrets?.delete(`account:${accountId}:gmail-oauth`);
    deleteAccount(db, accountId);
  });

  ipc.handle(IPC_CHANNELS.triggerSync, async (_event, accountId?: string) => {
    if (!deps.syncManager) {
      return;
    }
    if (accountId) {
      await deps.syncManager.syncAccount(accountId);
    } else {
      for (const account of listAccounts(db)) {
        void deps.syncManager.syncAccount(account.id);
      }
    }
  });

  ipc.handle(IPC_CHANNELS.getSyncStatus, () => deps.syncManager?.getStatuses() ?? []);

  ipc.handle(IPC_CHANNELS.listInboxMessages, (_event, accountId?: string | null) =>
    listInboxMessages(db, accountId),
  );

  ipc.handle(IPC_CHANNELS.listInboxThreads, (_event, accountId?: string | null) =>
    listInboxThreads(db, accountId),
  );

  ipc.handle(IPC_CHANNELS.listStarredThreads, (_event, accountId?: string | null) =>
    listStarredThreads(db, accountId),
  );

  ipc.handle(IPC_CHANNELS.getThreadDetail, async (_event, threadId: number) => {
    if (!deps.syncManager) {
      return null;
    }
    return deps.syncManager.getThreadDetail(threadId);
  });

  ipc.handle(IPC_CHANNELS.moveSenderToBucket, (_event, input: MoveSenderInput) => {
    upsertStackOverride(db, input);
    const updatedThreads = classifyAllThreads(db);
    deps.onThreadsChanged?.('*');
    return { updatedThreads };
  });

  ipc.handle(IPC_CHANNELS.rerunClassifier, async () => {
    let updatedThreads = classifyAllThreads(db);
    let networkCalls = 0;
    let failedCalls = 0;
    let lastError: string | undefined;
    if (getAppSettings(db, deps.secrets).llmEnabled) {
      for (const account of listAccounts(db)) {
        const llmRes = await runLlmFallbackForAccount(db, deps.secrets, account.id, {
          maxNetworkCalls: 100,
        });
        updatedThreads += llmRes.updatedThreads;
        networkCalls += llmRes.networkCalls;
        if (llmRes.failedCalls) {
          failedCalls += llmRes.failedCalls;
          lastError = llmRes.lastError ?? lastError;
        }
      }
    }
    deps.onThreadsChanged?.('*');
    return {
      updatedThreads,
      networkCalls,
      ...(failedCalls > 0 ? { failedCalls, lastError } : {}),
    };
  });

  ipc.handle(IPC_CHANNELS.testAiClassifier, async () => {
    return testLlmClassifierConnection(db, deps.secrets);
  });

  ipc.handle(IPC_CHANNELS.archiveThreads, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.archiveThreads(threadIds);
  });

  ipc.handle(IPC_CHANNELS.starThreads, (_event, threadIds: number[], starred: boolean) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.starThreads(threadIds, starred);
  });

  ipc.handle(IPC_CHANNELS.markThreadsRead, (_event, threadIds: number[], read: boolean) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.markThreadsRead(threadIds, read);
  });

  ipc.handle(IPC_CHANNELS.trashThreads, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.trashThreads(threadIds);
  });

  ipc.handle(IPC_CHANNELS.archiveStack, (_event, stackKey: string, accountId?: string | null) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.archiveStack(stackKey, accountId);
  });

  ipc.handle(IPC_CHANNELS.markStackRead, (_event, stackKey: string, accountId?: string | null) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.markStackRead(stackKey, accountId);
  });

  ipc.handle(IPC_CHANNELS.undoAction, (_event, actionId: string) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.undo(actionId);
  });

  ipc.handle(IPC_CHANNELS.getOutboxCount, () => deps.outbox?.getPendingCount() ?? 0);

  ipc.handle(IPC_CHANNELS.listDrafts, (_event, accountId?: string | null) =>
    deps.compose ? deps.compose.listDrafts(accountId) : [],
  );

  ipc.handle(IPC_CHANNELS.saveDraft, (_event, input: ComposeDraftInput) => {
    if (!deps.compose) throw new Error('Compose service unavailable');
    return deps.compose.saveDraft(input);
  });

  ipc.handle(IPC_CHANNELS.deleteDraft, async (_event, draftId: number) => {
    await deps.compose?.deleteDraft(draftId);
  });

  ipc.handle(IPC_CHANNELS.sendMail, (_event, input: ComposeDraftInput) => {
    if (!deps.compose) throw new Error('Compose service unavailable');
    return deps.compose.sendMail(input);
  });

  ipc.handle(IPC_CHANNELS.pickAttachments, async () => {
    if (!deps.pickAttachments) return [];
    return deps.pickAttachments();
  });

  ipc.handle(
    IPC_CHANNELS.getReplyContext,
    (_event, messageId: number, mode: 'reply' | 'reply-all' | 'forward') => {
      if (!deps.compose) return null;
      return deps.compose.getReplyContext(messageId, mode);
    },
  );

  ipc.handle(IPC_CHANNELS.searchThreads, (_event, query: string, accountId?: string | null) => {
    return searchLocalThreads(deps.db, query, { accountId });
  });

  ipc.handle(
    IPC_CHANNELS.searchRemoteThreads,
    async (_event, query: string, accountId?: string | null) => {
      if (!deps.syncManager) {
        return { results: searchLocalThreads(deps.db, query, { accountId }), fetchedRemote: 0 };
      }
      return deps.syncManager.searchRemote(query, accountId);
    },
  );

  ipc.handle(IPC_CHANNELS.getSettings, () => {
    return getAppSettings(deps.db, deps.secrets);
  });

  ipc.handle(IPC_CHANNELS.updateSettings, (_event, input: UpdateAppSettingsInput) => {
    return updateAppSettings(deps.db, deps.secrets, input);
  });

  ipc.handle(IPC_CHANNELS.listAllowedImageSenders, () => {
    return listAllowedImageSenders(deps.db);
  });

  ipc.handle(IPC_CHANNELS.allowImageSender, (_event, address: string) => {
    return allowImageSender(deps.db, address);
  });

  ipc.handle(IPC_CHANNELS.revokeImageSender, (_event, address: string) => {
    return revokeImageSender(deps.db, address);
  });

  ipc.handle(IPC_CHANNELS.capturePaperCutContext, async () => {
    if (!deps.capturePaperCutContext) {
      return {
        appVersion: '0.1.0',
        electronVersion: process.versions.electron ?? 'unknown',
        osInfo: `${process.platform} (${process.arch})`,
        repo: getAppSettings(deps.db, deps.secrets).paperCutRepo,
        screenshotDataUrl: null,
      };
    }
    return deps.capturePaperCutContext();
  });

  ipc.handle(IPC_CHANNELS.submitPaperCutReport, async (_event, input: SubmitPaperCutInput) => {
    if (!deps.submitPaperCutReport) {
      return { ok: false, error: 'Paper-cut submission unavailable.' };
    }
    if (input.repo.trim()) {
      updateAppSettings(deps.db, deps.secrets, { paperCutRepo: input.repo.trim() });
    }
    return deps.submitPaperCutReport(input);
  });

  ipc.handle(IPC_CHANNELS.checkForUpdates, async () => {
    if (!deps.checkForUpdates) {
      return {
        currentVersion: '0.1.0',
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        dmgUrl: null,
        releaseNotes: null,
        checkedAt: Date.now(),
        error: 'Update check unavailable.',
      };
    }
    return deps.checkForUpdates();
  });

  ipc.handle(IPC_CHANNELS.openUpdateUrl, async (_event, url: string) => {
    if (!deps.openUpdateUrl) {
      return { ok: false, error: 'Unable to open browser.' };
    }
    return deps.openUpdateUrl(url);
  });

  ipc.handle(IPC_CHANNELS.getMessageDetail, async (_event, messageId: number) => {
    if (!deps.syncManager) {
      return null;
    }
    return deps.syncManager.getMessageDetail(messageId);
  });

  ipc.handle(IPC_CHANNELS.openAttachment, async (_event, attachmentId: number) => {
    if (!deps.syncManager || !deps.openPath) {
      return { ok: false, error: 'Attachment opening unavailable' };
    }
    try {
      const cached = await deps.syncManager.ensureAttachmentCached(attachmentId);
      if (isExecutableAttachment(cached.filename)) {
        return {
          ok: false,
          error: 'Executable or script attachments cannot be opened directly; use Save instead.',
        };
      }
      const errMsg = await deps.openPath(cached.path);
      return errMsg ? { ok: false, error: errMsg } : { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipc.handle(IPC_CHANNELS.saveAttachment, async (_event, attachmentId: number) => {
    if (!deps.syncManager || !deps.showSaveDialog) {
      return { ok: false, error: 'Attachment saving unavailable' };
    }
    try {
      const cached = await deps.syncManager.ensureAttachmentCached(attachmentId);
      const dest = await deps.showSaveDialog(cached.filename);
      if (!dest) {
        return { ok: false };
      }
      copyFileSync(cached.path, dest);
      return { ok: true, path: dest };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}
