import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import type { IpcMain } from 'electron';
import {
  type AccountSummary,
  type AutodiscoverResult,
  type CalendarRsvpStatus,
  type ClassifierProgress,
  type ComposeAttachmentInput,
  type ComposeDraftInput,
  type ConnectionTestResult,
  type FlagColor,
  type ImapAccountInput,
  type InstallUpdateResult,
  IPC_CHANNELS,
  type MailboxFolderView,
  type MoveSenderInput,
  type PaperCutContext,
  type SubmitPaperCutInput,
  type SubmitPaperCutResult,
  type UpdateAppSettingsInput,
  type UpdateCheckResult,
} from '../shared/ipc.js';
import { askInbox, draftReply } from './agent/assistant.js';
import { extractAllThreadsIntelligence } from './agent/extractor.js';
import {
  createAgentRule,
  deleteAgentRule,
  listAgentRules,
  previewAgentRule,
  runAgentRule,
  toggleAgentRule,
} from './agent/rules.js';
import { isExecutableAttachment } from './attachments.js';
import { buildIcsReply } from './calendar/ics.js';
import { runLlmFallbackForAccount, testLlmClassifierConnection } from './classify/llm.js';
import type { ComposeService } from './compose/service.js';
import type { MailDatabase } from './db/index.js';
import {
  classifyAllThreads,
  deleteAccount,
  getAccount,
  getHealth,
  getMessageRow,
  insertAccount,
  listAccounts,
  listFolderThreads,
  listInboxMessages,
  listInboxThreads,
  listStacks,
  listStarredThreads,
  mergeMessageHeaders,
  searchContacts,
  updateAccountSignature,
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
import { executeUnsubscribe, parseUnsubscribeHeaders } from './unsubscribe.js';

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
  connectMicrosoft?: (clientIdOverride?: string) => Promise<{
    email: string;
    displayName: string;
    secretPayload: string;
  }>;
  openPath?: (filePath: string) => Promise<string>;
  openExternal?: (url: string) => Promise<void>;
  printThread?: (threadId: number) => Promise<{ ok: boolean }>;
  showSaveDialog?: (defaultFilename: string) => Promise<string | null>;
  capturePaperCutContext?: () => Promise<PaperCutContext>;
  submitPaperCutReport?: (input: SubmitPaperCutInput) => Promise<SubmitPaperCutResult>;
  checkForUpdates?: () => Promise<UpdateCheckResult>;
  installUpdate?: () => Promise<InstallUpdateResult>;
  openUpdateUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onThreadsChanged?: (accountId: string) => void;
  onClassifierProgress?: (progress: ClassifierProgress) => void;
}

function toAccountSummary(account: AccountSummary): AccountSummary {
  return {
    id: account.id,
    kind: account.kind,
    email: account.email,
    displayName: account.displayName,
    signature: account.signature ?? '',
    unreadCount: account.unreadCount ?? 0,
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

  ipc.handle(IPC_CHANNELS.connectMicrosoftAccount, async (_event, clientIdOverride?: string) => {
    if (!deps.secrets || !deps.connectMicrosoft) {
      throw new Error('Microsoft OAuth is not configured');
    }
    const result = await deps.connectMicrosoft(clientIdOverride);
    const id = randomUUID();
    deps.secrets.set(`account:${id}:microsoft-oauth`, result.secretPayload);
    const created = insertAccount(db, {
      id,
      kind: 'microsoft',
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
    deps.secrets?.delete(`account:${accountId}:microsoft-oauth`);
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

  ipc.handle(
    IPC_CHANNELS.listFolderThreads,
    (_event, folder: MailboxFolderView, accountId?: string | null) =>
      listFolderThreads(db, folder, accountId),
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

  let activeClassifierAbort: AbortController | null = null;

  ipc.handle(IPC_CHANNELS.cancelClassifier, () => {
    if (activeClassifierAbort) {
      activeClassifierAbort.abort();
      return { cancelled: true };
    }
    return { cancelled: false };
  });

  ipc.handle(IPC_CHANNELS.rerunClassifier, async () => {
    if (activeClassifierAbort) {
      activeClassifierAbort.abort();
    }
    const controller = new AbortController();
    activeClassifierAbort = controller;

    deps.onClassifierProgress?.({
      running: true,
      phase: 'rules',
      processed: 0,
      total: 0,
      updatedThreads: 0,
      networkCalls: 0,
    });
    const ruleUpdated = classifyAllThreads(db);
    let updatedThreads = ruleUpdated;
    let networkCalls = 0;
    let failedCalls = 0;
    let lastError: string | undefined;
    let totalProcessed = 0;
    let totalEligible = 0;
    let cancelled = false;

    try {
      if (getAppSettings(db, deps.secrets).llmEnabled && !controller.signal.aborted) {
        let lastBroadcastedUpdates = updatedThreads;
        for (const account of listAccounts(db)) {
          if (controller.signal.aborted) {
            cancelled = true;
            break;
          }
          const baseUpdated = updatedThreads;
          const baseCalls = networkCalls;
          const baseProcessed = totalProcessed;
          const baseTotal = totalEligible;
          let accountProcessed = 0;
          let accountTotal = 0;
          const llmRes = await runLlmFallbackForAccount(db, deps.secrets, account.id, {
            maxNetworkCalls: 100,
            signal: controller.signal,
            onProgress: (p) => {
              accountProcessed = p.processed;
              accountTotal = p.total;
              const liveUpdated = baseUpdated + p.updatedThreads;
              deps.onClassifierProgress?.({
                running: true,
                phase: 'ai',
                processed: baseProcessed + p.processed,
                total: baseTotal + p.total,
                updatedThreads: liveUpdated,
                networkCalls: baseCalls + p.networkCalls,
                currentSender: p.currentSender,
                failedCalls: failedCalls + (p.failedCalls ?? 0),
                lastError: p.lastError ?? lastError,
              });
              if (liveUpdated - lastBroadcastedUpdates >= 5) {
                lastBroadcastedUpdates = liveUpdated;
                deps.onThreadsChanged?.(account.id);
              }
            },
          });
          updatedThreads += llmRes.updatedThreads;
          networkCalls += llmRes.networkCalls;
          totalProcessed += accountProcessed;
          totalEligible += accountTotal;
          if (llmRes.cancelled) {
            cancelled = true;
          }
          if (llmRes.failedCalls) {
            failedCalls += llmRes.failedCalls;
            lastError = llmRes.lastError ?? lastError;
          }
        }
      }
    } finally {
      if (activeClassifierAbort === controller) {
        activeClassifierAbort = null;
      }
    }

    deps.onThreadsChanged?.('*');
    deps.onClassifierProgress?.({
      running: false,
      phase: 'done',
      processed: cancelled ? totalProcessed : totalEligible,
      total: totalEligible,
      updatedThreads,
      networkCalls,
      ...(failedCalls > 0 ? { failedCalls, lastError } : {}),
      ...(cancelled ? { cancelled: true } : {}),
    });
    return {
      updatedThreads,
      networkCalls,
      ...(failedCalls > 0 ? { failedCalls, lastError } : {}),
      ...(cancelled ? { cancelled: true } : {}),
    };
  });

  ipc.handle(IPC_CHANNELS.testAiClassifier, async () => {
    return testLlmClassifierConnection(db, deps.secrets);
  });

  ipc.handle(IPC_CHANNELS.archiveThreads, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.archiveThreads(threadIds);
  });

  ipc.handle(
    IPC_CHANNELS.starThreads,
    (_event, threadIds: number[], starred: boolean, flagColor?: FlagColor | null) => {
      if (!deps.outbox) throw new Error('Outbox service unavailable');
      return deps.outbox.starThreads(threadIds, starred, flagColor);
    },
  );

  ipc.handle(
    IPC_CHANNELS.flagMessage,
    (_event, messageId: number, flagged: boolean, flagColor?: FlagColor | null) => {
      if (!deps.outbox) throw new Error('Outbox service unavailable');
      return deps.outbox.flagMessage(messageId, flagged, flagColor);
    },
  );

  ipc.handle(IPC_CHANNELS.markThreadsRead, (_event, threadIds: number[], read: boolean) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.markThreadsRead(threadIds, read);
  });

  ipc.handle(IPC_CHANNELS.trashThreads, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.trashThreads(threadIds);
  });

  ipc.handle(IPC_CHANNELS.markThreadsSpam, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.markThreadsSpam(threadIds);
  });

  ipc.handle(IPC_CHANNELS.restoreThreadsToInbox, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.restoreThreadsToInbox(threadIds);
  });

  ipc.handle(IPC_CHANNELS.snoozeThreads, (_event, threadIds: number[], untilMs: number) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.snoozeThreads(threadIds, untilMs);
  });

  ipc.handle(IPC_CHANNELS.unsnoozeThreads, (_event, threadIds: number[]) => {
    if (!deps.outbox) throw new Error('Outbox service unavailable');
    return deps.outbox.unsnoozeThreads(threadIds);
  });

  ipc.handle(
    IPC_CHANNELS.emptyFolder,
    (_event, folder: 'trash' | 'spam', accountId?: string | null) => {
      if (!deps.outbox) throw new Error('Outbox service unavailable');
      return deps.outbox.emptyFolder(folder, accountId);
    },
  );

  ipc.handle(
    IPC_CHANNELS.updateAccountSignature,
    (_event, accountId: string, signature: string) => {
      const updated = updateAccountSignature(db, accountId, signature);
      return updated ? toAccountSummary(updated) : null;
    },
  );

  ipc.handle(IPC_CHANNELS.searchContacts, (_event, query: string, limit?: number) => {
    return searchContacts(db, query ?? '', limit ?? 8);
  });

  ipc.handle(IPC_CHANNELS.unsubscribeMessage, async (_event, messageId: number) => {
    const row = getMessageRow(db, messageId);
    if (!row?.headers_json) {
      return { ok: false, method: 'none' as const, message: 'No unsubscribe header found' };
    }
    let headers: Record<string, string | string[]> = {};
    try {
      headers = JSON.parse(row.headers_json) as Record<string, string | string[]>;
    } catch {
      return { ok: false, method: 'none' as const, message: 'Invalid message headers' };
    }
    let info = parseUnsubscribeHeaders(headers);
    if (!info) {
      return { ok: false, method: 'none' as const, message: 'No unsubscribe link available' };
    }

    // Backfill List-Unsubscribe-Post on already-synced emails so RFC 8058 1-click works silently
    // even for messages synced before v0.4.2.
    const hasPostHeader = Object.keys(headers).some(
      (key) => key.toLowerCase() === 'list-unsubscribe-post',
    );
    if (!info.oneClick && !hasPostHeader && deps.syncManager) {
      const provider = deps.syncManager.getProviderForAccount(row.account_id);
      if (provider?.fetchUnsubscribeHeaders) {
        try {
          await provider.connect();
          const fetched = await provider.fetchUnsubscribeHeaders(row.remote_id);
          if (Object.keys(fetched).length > 0) {
            headers = mergeMessageHeaders(db, messageId, fetched);
            info = parseUnsubscribeHeaders(headers) ?? info;
          }
        } catch {
          // Best-effort header backfill; proceed with stored headers if offline.
        }
      }
    }

    return executeUnsubscribe(info, {
      openExternal: async (url) => {
        if (deps.openExternal) {
          await deps.openExternal(url);
        }
      },
      sendMailto: deps.compose
        ? async ({ to, subject, body }) => {
            await deps.compose?.sendUnsubscribeEmail({
              accountId: row.account_id,
              to,
              subject,
              bodyText: body,
            });
          }
        : undefined,
    });
  });

  ipc.handle(
    IPC_CHANNELS.respondCalendarInvite,
    async (_event, input: { messageId: number; status: CalendarRsvpStatus }) => {
      if (!deps.syncManager || !deps.compose) {
        return { ok: false, message: 'Calendar RSVP service unavailable' };
      }
      const detail = await deps.syncManager.getMessageDetail(input.messageId);
      const invite = detail?.calendarInvite;
      if (!detail || !invite) {
        return { ok: false, message: 'No calendar invite found in this message' };
      }
      const account = getAccount(db, detail.accountId);
      if (!account) {
        return { ok: false, message: 'Account not found' };
      }
      const organizerEmail = invite.organizerEmail || detail.fromAddr;
      if (!organizerEmail) {
        return { ok: false, message: 'Organizer email address is missing' };
      }
      const statusLabel =
        input.status === 'ACCEPTED'
          ? 'Accepted'
          : input.status === 'TENTATIVE'
            ? 'Tentative'
            : 'Declined';
      const icsReplyContent = buildIcsReply({
        invite,
        attendeeEmail: account.email,
        attendeeName: account.displayName || undefined,
        status: input.status,
      });
      const rawRow = getMessageRow(db, input.messageId);
      let references: string[] = [];
      if (rawRow?.references_json) {
        try {
          const parsed = JSON.parse(rawRow.references_json);
          if (Array.isArray(parsed)) references = parsed as string[];
        } catch {
          references = [];
        }
      }
      if (rawRow?.rfc_message_id && !references.includes(rawRow.rfc_message_id)) {
        references = [...references, rawRow.rfc_message_id];
      }
      await deps.compose.sendCalendarRsvp({
        accountId: account.id,
        to: organizerEmail,
        subject: `${statusLabel}: ${invite.summary}`,
        bodyText: `${account.displayName || account.email} ${statusLabel.toLowerCase()} your invitation to "${invite.summary}".`,
        icsReplyContent,
        inReplyTo: rawRow?.rfc_message_id ?? null,
        references,
        threadId: detail.threadId,
      });
      return { ok: true, message: `Sent ${statusLabel} RSVP to ${organizerEmail}` };
    },
  );

  ipc.handle(IPC_CHANNELS.printThread, async (_event, threadId: number) => {
    if (!deps.printThread) {
      return { ok: false };
    }
    return deps.printThread(threadId);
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

  ipc.handle(IPC_CHANNELS.installUpdate, async () => {
    if (!deps.installUpdate) {
      return { ok: false, error: 'In-app update installation is unavailable.' };
    }
    return deps.installUpdate();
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

  ipc.handle(IPC_CHANNELS.extractAllThreads, () => {
    const extracted = extractAllThreadsIntelligence(db);
    deps.onThreadsChanged?.('*');
    return { extracted };
  });

  ipc.handle(IPC_CHANNELS.listAgentRules, () => listAgentRules(db));

  ipc.handle(IPC_CHANNELS.previewAgentRule, (_event, prompt: string) =>
    previewAgentRule(db, prompt),
  );

  ipc.handle(IPC_CHANNELS.createAgentRule, (_event, prompt: string) => createAgentRule(db, prompt));

  ipc.handle(IPC_CHANNELS.toggleAgentRule, (_event, ruleId: number, enabled: boolean) =>
    toggleAgentRule(db, ruleId, enabled),
  );

  ipc.handle(IPC_CHANNELS.deleteAgentRule, (_event, ruleId: number) => {
    deleteAgentRule(db, ruleId);
  });

  ipc.handle(IPC_CHANNELS.runAgentRule, (_event, ruleId: number) =>
    runAgentRule(db, ruleId, {
      outbox: deps.outbox,
      onThreadsChanged: deps.onThreadsChanged,
    }),
  );

  ipc.handle(IPC_CHANNELS.askInbox, (_event, question: string, accountId?: string | null) =>
    askInbox(db, deps.secrets, question, { accountId }),
  );

  ipc.handle(IPC_CHANNELS.draftReply, (_event, threadId: number, instruction?: string) =>
    draftReply(db, deps.secrets, threadId, { instruction }),
  );
}
