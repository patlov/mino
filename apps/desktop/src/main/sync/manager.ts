import { existsSync, readFileSync } from 'node:fs';
import type {
  CalendarInviteInfo,
  MessageDetail,
  SyncStatus,
  ThreadDetail,
  ThreadListItem,
  UnsubscribeInfo,
} from '../../shared/ipc.js';
import { getThreadExtraction } from '../agent/extractor.js';
import { writeAttachmentToCache } from '../attachments.js';
import { parseIcsInvite } from '../calendar/ics.js';
import type { MailDatabase } from '../db/index.js';
import {
  classifyAccountThreads,
  clearFolderMessages,
  deleteMessageByRemoteId,
  getAccount,
  getAttachmentWithMessage,
  getMessageRow,
  getThreadRow,
  getUnfetchedTopInboxMessageIds,
  listAccounts,
  listMessageAttachments,
  listThreadMessageIds,
  pruneAccountMessagesExcept,
  rebuildImapThreads,
  refreshSenderStats,
  type StoredAccount,
  saveMessageBody,
  toMessageDetail,
  updateAccountSyncState,
  updateAttachmentLocalPath,
  updateMessageFlagsByRemoteId,
  upsertFolders,
  upsertMessagesBatch,
} from '../db/queries.js';
import type { MailProvider, Unsubscribe } from '../providers/types.js';
import {
  hydrateThreadItems,
  parseSearchQuery,
  resolveInFilters,
  searchLocalThreads,
} from '../search/index.js';
import { getStoredSyncWindowDays } from '../settings.js';
import { parseUnsubscribeHeaders } from '../unsubscribe.js';

export type ProviderFactory = (account: StoredAccount) => MailProvider | null;

export interface SyncManagerEvents {
  onThreadsChanged?: (accountId: string) => void;
  onSyncStatusChanged?: (status: SyncStatus) => void;
  onBeforeSync?: (accountId: string) => Promise<void> | void;
  onNewMessages?: (messageIds: number[]) => void;
  onAfterClassify?: (accountId: string) => void;
}

export class SyncManager {
  private readonly providers = new Map<string, MailProvider>();
  private readonly watchers = new Map<string, Unsubscribe>();
  private readonly statuses = new Map<string, SyncStatus>();
  private readonly inFlightSync = new Set<string>();
  private readonly pendingResync = new Set<string>();
  private readonly inFlightPrefetch = new Set<string>();
  private readonly inFlightBodyFetch = new Map<number, Promise<MessageDetail | null>>();
  private readonly cidCache = new Map<number, Record<string, string>>();
  private readonly sinceDays: number;

  constructor(
    private readonly db: MailDatabase,
    private readonly createProvider: ProviderFactory,
    private readonly attachmentCacheRoot: string,
    private readonly events: SyncManagerEvents = {},
    opts: { sinceDays?: number } = {},
  ) {
    this.sinceDays = opts.sinceDays ?? 90;
  }

  startAll(): void {
    for (const account of listAccounts(this.db)) {
      void this.startAccount(account.id);
    }
  }

  setAppFocused(focused: boolean): void {
    for (const provider of this.providers.values()) {
      const focusable = provider as MailProvider & { setFocused?: (f: boolean) => void };
      focusable.setFocused?.(focused);
    }
  }

  async startAccount(accountId: string): Promise<void> {
    const account = getAccount(this.db, accountId);
    if (!account) {
      return;
    }
    const provider = this.getOrCreateProvider(account);
    if (!provider) {
      return;
    }

    await this.syncAccount(accountId);

    if (!this.watchers.has(accountId)) {
      const unsubscribe = provider.watch(() => {
        void this.syncAccount(accountId);
      });
      this.watchers.set(accountId, unsubscribe);
    }
  }

  async stopAccount(accountId: string): Promise<void> {
    const unsub = this.watchers.get(accountId);
    if (unsub) {
      unsub();
      this.watchers.delete(accountId);
    }
    const provider = this.providers.get(accountId);
    if (provider) {
      this.providers.delete(accountId);
      try {
        await provider.disconnect();
      } catch {
        // Ignore teardown errors on already-closed connections.
      }
    }
    this.statuses.delete(accountId);
  }

  async stopAll(): Promise<void> {
    const ids = [...new Set([...this.providers.keys(), ...this.watchers.keys()])];
    await Promise.all(ids.map((id) => this.stopAccount(id)));
  }

  getStatuses(): SyncStatus[] {
    return listAccounts(this.db).map(
      (acc) =>
        this.statuses.get(acc.id) ?? {
          accountId: acc.id,
          state: 'idle',
          lastSyncedAt: null,
          error: null,
          syncedCount: 0,
        },
    );
  }

  async syncAccount(accountId: string): Promise<void> {
    if (this.inFlightSync.has(accountId)) {
      this.pendingResync.add(accountId);
      return;
    }
    const account = getAccount(this.db, accountId);
    if (!account) {
      return;
    }
    const provider = this.getOrCreateProvider(account);
    if (!provider) {
      return;
    }

    this.inFlightSync.add(accountId);
    const prev = this.statuses.get(accountId);
    this.setStatus({
      accountId,
      state: 'syncing',
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      error: null,
      syncedCount: prev?.syncedCount ?? 0,
    });

    try {
      await provider.connect();
      await this.events.onBeforeSync?.(accountId);
      const folders = await provider.listFolders();
      const folderIdMap = upsertFolders(this.db, accountId, folders);

      const hasExistingState =
        Boolean(account.syncState.historyId) ||
        Boolean(account.syncState.folders && Object.keys(account.syncState.folders).length > 0);

      let syncedCount = prev?.syncedCount ?? 0;
      const effectiveSinceDays = getStoredSyncWindowDays(this.db) ?? this.sinceDays;
      const syncWindowMinDate = Date.now() - effectiveSinceDays * 86_400_000;

      if (!hasExistingState) {
        const seenRemoteIds: string[] = [];
        const nextState = await provider.initialSync({ sinceDays: effectiveSinceDays }, (batch) => {
          for (const msg of batch) {
            seenRemoteIds.push(msg.remoteId);
          }
          syncedCount += upsertMessagesBatch(this.db, accountId, batch, folderIdMap);
          this.setStatus({
            accountId,
            state: 'syncing',
            lastSyncedAt: prev?.lastSyncedAt ?? null,
            error: null,
            syncedCount,
          });
          this.events.onThreadsChanged?.(accountId);
        });
        pruneAccountMessagesExcept(this.db, accountId, seenRemoteIds, syncWindowMinDate);
        this.finalizeAccountThreadsAndClassify(account);
        updateAccountSyncState(this.db, accountId, nextState);
        this.events.onThreadsChanged?.(accountId);
      } else {
        const { changes, state: nextState } = await provider.incrementalSync(account.syncState);
        const upsertRemoteIds = changes
          .filter(
            (c): c is Extract<typeof c, { type: 'upsert' }> =>
              c.type === 'upsert' && c.isNewArrival !== false,
          )
          .map((c) => c.message.remoteId);

        const existingRemoteIds = new Set<string>();
        if (upsertRemoteIds.length > 0) {
          const placeholders = upsertRemoteIds.map(() => '?').join(', ');
          const existingRows = this.db
            .prepare(
              `SELECT remote_id AS remoteId FROM messages WHERE account_id = ? AND remote_id IN (${placeholders})`,
            )
            .all(accountId, ...upsertRemoteIds) as Array<{ remoteId: string }>;
          for (const row of existingRows) {
            existingRemoteIds.add(row.remoteId);
          }
        }
        const genuinelyNewRemoteIds = upsertRemoteIds.filter((rid) => !existingRemoteIds.has(rid));

        for (const change of changes) {
          if (change.type === 'folder_resync') {
            if (change.folderRemoteId === '*') {
              syncedCount += upsertMessagesBatch(this.db, accountId, change.messages, folderIdMap);
              pruneAccountMessagesExcept(
                this.db,
                accountId,
                change.messages.map((m) => m.remoteId),
                syncWindowMinDate,
              );
            } else {
              clearFolderMessages(this.db, accountId, change.folderRemoteId);
              syncedCount += upsertMessagesBatch(this.db, accountId, change.messages, folderIdMap);
            }
          } else if (change.type === 'upsert') {
            syncedCount += upsertMessagesBatch(this.db, accountId, [change.message], folderIdMap);
          } else if (change.type === 'delete') {
            deleteMessageByRemoteId(this.db, accountId, change.remoteId);
          } else if (change.type === 'flags') {
            updateMessageFlagsByRemoteId(
              this.db,
              accountId,
              change.remoteId,
              change.isRead,
              change.isStarred,
              change.flags,
            );
          }
        }
        if (changes.length > 0) {
          this.finalizeAccountThreadsAndClassify(account);
        }
        updateAccountSyncState(this.db, accountId, nextState);
        if (changes.length > 0) {
          this.events.onThreadsChanged?.(accountId);
        }
        if (genuinelyNewRemoteIds.length > 0 && this.events.onNewMessages) {
          const placeholders = genuinelyNewRemoteIds.map(() => '?').join(', ');
          const newRows = this.db
            .prepare(
              `SELECT id FROM messages WHERE account_id = ? AND remote_id IN (${placeholders})`,
            )
            .all(accountId, ...genuinelyNewRemoteIds) as Array<{ id: number }>;
          if (newRows.length > 0) {
            this.events.onNewMessages(newRows.map((r) => r.id));
          }
        }
      }

      this.setStatus({
        accountId,
        state: 'idle',
        lastSyncedAt: Date.now(),
        error: null,
        syncedCount,
      });

      void this.prefetchTopInboxBodies(accountId);
    } catch (err) {
      this.setStatus({
        accountId,
        state: 'error',
        lastSyncedAt: prev?.lastSyncedAt ?? null,
        error: err instanceof Error ? err.message : String(err),
        syncedCount: prev?.syncedCount ?? 0,
      });
    } finally {
      this.inFlightSync.delete(accountId);
      if (this.pendingResync.delete(accountId) && this.providers.has(accountId)) {
        void this.syncAccount(accountId);
      }
    }
  }

  async getThreadDetail(threadId: number): Promise<ThreadDetail | null> {
    const thread = getThreadRow(this.db, threadId);
    if (!thread) {
      return null;
    }
    const msgIds = listThreadMessageIds(this.db, threadId);
    const messages: MessageDetail[] = [];
    for (const id of msgIds) {
      const detail = await this.getMessageDetail(id);
      if (detail) {
        messages.push(detail);
      }
    }
    let bucketReasons: string[] = [];
    try {
      bucketReasons = JSON.parse(thread.bucket_reasons_json) as string[];
    } catch {
      bucketReasons = [];
    }
    return {
      id: thread.id,
      accountId: thread.account_id,
      subject: thread.subject || '(No subject)',
      bucket: thread.bucket,
      bucketSource: thread.bucket_source,
      bucketReasons,
      messages,
      snoozedUntil: thread.snoozed_until ?? null,
      extraction: getThreadExtraction(this.db, thread.id),
    };
  }

  private finalizeAccountThreadsAndClassify(account: StoredAccount): void {
    if (account.kind === 'imap') {
      rebuildImapThreads(this.db, account.id);
    }
    refreshSenderStats(this.db, account.id, account.email);
    classifyAccountThreads(this.db, account.id);
    this.events.onAfterClassify?.(account.id);
  }

  async getMessageDetail(messageId: number): Promise<MessageDetail | null> {
    const existing = this.inFlightBodyFetch.get(messageId);
    if (existing) {
      return existing;
    }

    const promise = this.loadMessageDetail(messageId).finally(() => {
      this.inFlightBodyFetch.delete(messageId);
    });
    this.inFlightBodyFetch.set(messageId, promise);
    return promise;
  }

  private async loadMessageDetail(messageId: number): Promise<MessageDetail | null> {
    let row = getMessageRow(this.db, messageId);
    if (!row) {
      return null;
    }

    let cidMap = this.cidCache.get(messageId) ?? {};

    if (row.body_text === null && row.body_html === null) {
      const account = getAccount(this.db, row.account_id);
      const provider = account ? this.getOrCreateProvider(account) : null;
      if (provider) {
        await provider.connect();
        const parsed = await provider.fetchBody(row.remote_id);
        const localPathsByPartId: Record<string, string> = {};
        for (const att of parsed.attachments) {
          const isIcs =
            att.mime.toLowerCase().includes('text/calendar') ||
            att.filename.toLowerCase().endsWith('.ics');
          if ((att.contentId || isIcs) && att.content) {
            localPathsByPartId[att.partId] = writeAttachmentToCache(
              this.attachmentCacheRoot,
              row.account_id,
              messageId,
              `${att.partId}-${att.filename}`,
              att.content,
            );
          }
        }
        saveMessageBody(this.db, messageId, parsed, localPathsByPartId);
        cidMap = parsed.cidMap;
        this.cidCache.set(messageId, cidMap);
        row = getMessageRow(this.db, messageId) ?? row;
      }
    }

    const attachments = listMessageAttachments(this.db, messageId);
    if (Object.keys(cidMap).length === 0) {
      cidMap = this.loadCachedCidMap(attachments);
    }

    let unsubscribe: UnsubscribeInfo | null = null;
    if (row.headers_json) {
      try {
        const parsedHeaders = JSON.parse(row.headers_json) as Record<string, string | string[]>;
        unsubscribe = parseUnsubscribeHeaders(parsedHeaders);
      } catch {
        unsubscribe = null;
      }
    }

    let calendarInvite: CalendarInviteInfo | null = null;
    const icsAttachment = attachments.find(
      (a) =>
        a.mime.toLowerCase().includes('text/calendar') || a.filename.toLowerCase().endsWith('.ics'),
    );
    if (icsAttachment && icsAttachment.size < 256 * 1024) {
      try {
        const storedAtt = getAttachmentWithMessage(this.db, icsAttachment.id);
        let icsPath =
          storedAtt?.localPath && existsSync(storedAtt.localPath) ? storedAtt.localPath : null;
        if (!icsPath) {
          const cached = await this.ensureAttachmentCached(icsAttachment.id);
          icsPath = cached.path;
        }
        if (icsPath && existsSync(icsPath)) {
          const rawIcs = readFileSync(icsPath, 'utf8');
          const account = getAccount(this.db, row.account_id);
          calendarInvite = parseIcsInvite(rawIcs, {
            selfEmail: account?.email ?? null,
            attachmentId: icsAttachment.id,
          });
        }
      } catch {
        calendarInvite = null;
      }
    }

    return {
      ...toMessageDetail(row, attachments, cidMap),
      unsubscribe,
      calendarInvite,
    };
  }

  async ensureAttachmentCached(attachmentId: number): Promise<{ path: string; filename: string }> {
    const att = getAttachmentWithMessage(this.db, attachmentId);
    if (!att) {
      throw new Error(`Attachment ${attachmentId} not found`);
    }
    if (att.localPath && existsSync(att.localPath)) {
      return { path: att.localPath, filename: att.filename };
    }

    const account = getAccount(this.db, att.accountId);
    const provider = account ? this.getOrCreateProvider(account) : null;
    if (!provider) {
      throw new Error('Mail provider unavailable for account');
    }
    await provider.connect();
    const content = await provider.fetchAttachment(att.remoteId, att.partId);
    const localPath = writeAttachmentToCache(
      this.attachmentCacheRoot,
      att.accountId,
      att.messageId,
      att.filename,
      content,
    );
    updateAttachmentLocalPath(this.db, attachmentId, localPath);
    return { path: localPath, filename: att.filename };
  }

  private async prefetchTopInboxBodies(accountId: string): Promise<void> {
    if (this.inFlightPrefetch.has(accountId)) {
      return;
    }
    this.inFlightPrefetch.add(accountId);
    try {
      const ids = getUnfetchedTopInboxMessageIds(this.db, accountId, 50);
      for (const id of ids) {
        if (!this.providers.has(accountId)) {
          break;
        }
        try {
          await this.getMessageDetail(id);
        } catch {
          // Best-effort background prefetch; individual failures will retry on open.
        }
      }
    } finally {
      this.inFlightPrefetch.delete(accountId);
    }
  }

  private loadCachedCidMap(
    attachments: Array<{ id: number; contentId: string | null; mime: string }>,
  ): Record<string, string> {
    const map: Record<string, string> = {};
    for (const att of attachments) {
      if (!att.contentId) {
        continue;
      }
      const full = getAttachmentWithMessage(this.db, att.id);
      if (full?.localPath && existsSync(full.localPath)) {
        const b64 = readFileSync(full.localPath).toString('base64');
        map[att.contentId] = `data:${att.mime};base64,${b64}`;
      }
    }
    return map;
  }

  async searchRemote(
    query: string,
    accountId?: string | null,
  ): Promise<{ results: ThreadListItem[]; fetchedRemote: number; error?: string }> {
    const trimmed = query.trim();
    if (!trimmed) {
      return { results: [], fetchedRemote: 0 };
    }

    const parsed = parseSearchQuery(trimmed);
    const inResolved = resolveInFilters(this.db, parsed.inFilters);

    const accounts = accountId
      ? [getAccount(this.db, accountId)].filter((a): a is StoredAccount => a !== null)
      : listAccounts(this.db);

    let fetchedRemote = 0;
    const remoteMatchedThreadIds = new Set<number>();
    const errors: string[] = [];

    for (const account of accounts) {
      const provider = this.getOrCreateProvider(account);
      if (!provider?.searchRemote) continue;
      try {
        const messages = await provider.searchRemote(trimmed, { limit: 50 });
        if (messages.length > 0) {
          const folders = await provider.listFolders();
          const folderIdMap = upsertFolders(this.db, account.id, folders);
          upsertMessagesBatch(this.db, account.id, messages, folderIdMap);
          this.finalizeAccountThreadsAndClassify(account);
          fetchedRemote += messages.length;
          this.events.onThreadsChanged?.(account.id);

          const remoteIds = messages.map((m) => m.remoteId);
          const placeholders = remoteIds.map(() => '?').join(', ');
          const rows = this.db
            .prepare(
              `SELECT DISTINCT thread_id AS threadId FROM messages WHERE account_id = ? AND remote_id IN (${placeholders}) AND thread_id IS NOT NULL`,
            )
            .all(account.id, ...remoteIds) as Array<{ threadId: number }>;
          for (const row of rows) {
            remoteMatchedThreadIds.add(row.threadId);
          }
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    const localResults = searchLocalThreads(this.db, trimmed, { accountId });
    const seenIds = new Set(localResults.map((t) => t.id));
    let extraRemoteItems: ThreadListItem[] = [];

    // Only append remote hits not yet matched by local FTS5 when the query includes free-text terms
    // (which may have matched un-downloaded full bodies on the server) AND they satisfy all structural filters.
    if (parsed.terms.length > 0 && !inResolved.unknownBucket && remoteMatchedThreadIds.size > 0) {
      const candidateIds = Array.from(remoteMatchedThreadIds).filter((id) => !seenIds.has(id));
      if (candidateIds.length > 0) {
        const clauses: string[] = [`t.id IN (${candidateIds.map(() => '?').join(', ')})`];
        const params: unknown[] = [...candidateIds];
        if (accountId) {
          clauses.push('t.account_id = ?');
          params.push(accountId);
        }
        if (inResolved.bucket) {
          clauses.push('t.bucket = ?');
          params.push(inResolved.bucket);
        }
        if (parsed.hasAttachment) {
          clauses.push(
            'EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.has_attachments = 1)',
          );
        }
        if (inResolved.requireInbox) {
          clauses.push(
            'EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1)',
          );
        }
        if (inResolved.requireStarred) {
          clauses.push(
            'EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.is_starred = 1)',
          );
        }
        const filteredRows = this.db
          .prepare(`SELECT t.id FROM threads t WHERE ${clauses.join(' AND ')}`)
          .all(...params) as Array<{ id: number }>;
        if (filteredRows.length > 0) {
          extraRemoteItems = hydrateThreadItems(
            this.db,
            filteredRows.map((r) => r.id),
          );
        }
      }
    }

    const merged = [...localResults, ...extraRemoteItems].sort(
      (a, b) => b.lastDate - a.lastDate || b.id - a.id,
    );

    return {
      results: merged,
      fetchedRemote,
      error: errors.length > 0 && fetchedRemote === 0 ? errors[0] : undefined,
    };
  }

  getProviderForAccount(accountId: string): MailProvider | null {
    const account = getAccount(this.db, accountId);
    if (!account) {
      return null;
    }
    return this.getOrCreateProvider(account);
  }

  private getOrCreateProvider(account: StoredAccount): MailProvider | null {
    const existing = this.providers.get(account.id);
    if (existing) {
      return existing;
    }
    const created = this.createProvider(account);
    if (created) {
      this.providers.set(account.id, created);
    }
    return created;
  }

  private setStatus(status: SyncStatus): void {
    this.statuses.set(status.accountId, status);
    this.events.onSyncStatusChanged?.(status);
  }
}
