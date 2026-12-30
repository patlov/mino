import { randomUUID } from 'node:crypto';
import {
  DEFAULT_FLAG_COLOR,
  FLAG_COLOR_META,
  type FlagColor,
  isFlagColor,
} from '../../shared/flags.js';
import type { ActionResult, EmptyFolderResult } from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';
import {
  type ActionMessageSnapshot,
  countPendingOutboxOps,
  deleteOutboxOp,
  emptyFolderLocal,
  enqueueOutboxOp,
  ensureAccountFolderId,
  getMessageSnapshotById,
  getMessagesForThreads,
  listPendingOutboxOps,
  listStackInboxThreadIds,
  recomputeThreadsUnreadCounts,
  recordOutboxFailure,
  remapMessageRemoteIds,
  resetOutboxAttempts,
  setMessageFolder,
  snoozeThreadsLocal,
  unsnoozeThreadsLocal,
} from '../db/queries.js';
import type { MailProvider, OutboxOp } from '../providers/types.js';

interface QueuedOpRecord {
  outboxId: number;
  accountId: string;
  op: OutboxOp;
}

interface UndoEntry {
  actionId: string;
  label: string;
  expiresAt: number;
  snapshots: ActionMessageSnapshot[];
  queuedOps: QueuedOpRecord[];
  snoozeSnapshots?: Array<{ threadId: number; previousUntil: number | null }>;
}

export interface OutboxServiceOptions {
  undoWindowMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  maxAttempts?: number;
  onThreadsChanged?: (accountId: string) => void;
}

function groupByAccount(snapshots: ActionMessageSnapshot[]): Map<string, ActionMessageSnapshot[]> {
  const map = new Map<string, ActionMessageSnapshot[]>();
  for (const s of snapshots) {
    const list = map.get(s.accountId) ?? [];
    list.push(s);
    map.set(s.accountId, list);
  }
  return map;
}

function buildInverseOp(op: OutboxOp, restoreInbox?: boolean): OutboxOp | null {
  switch (op.type) {
    case 'archive':
      return { type: 'unarchive', remoteIds: op.remoteIds };
    case 'unarchive':
      return { type: 'archive', remoteIds: op.remoteIds };
    case 'star':
      return { type: 'star', remoteIds: op.remoteIds, starred: !op.starred };
    case 'read':
      return { type: 'read', remoteIds: op.remoteIds, read: !op.read };
    case 'trash':
      return { type: 'untrash', remoteIds: op.remoteIds, restoreInbox };
    case 'untrash':
      return { type: 'trash', remoteIds: op.remoteIds };
    case 'spam':
      return { type: 'unspam', remoteIds: op.remoteIds };
    case 'unspam':
      return { type: 'spam', remoteIds: op.remoteIds };
    case 'delete_permanently':
    case 'move':
      return null;
  }
}

export class OutboxActionService {
  private readonly undoWindowMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly maxAttempts: number;
  private readonly undoEntries = new Map<string, UndoEntry>();
  private readonly flushingAccounts = new Set<string>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly db: MailDatabase,
    private readonly getProvider: (accountId: string) => MailProvider | null,
    private readonly opts: OutboxServiceOptions = {},
  ) {
    this.undoWindowMs = opts.undoWindowMs ?? 10_000;
    this.retryBaseMs = opts.retryBaseMs ?? 2_000;
    this.retryMaxMs = opts.retryMaxMs ?? 300_000;
    this.maxAttempts = opts.maxAttempts ?? 12;
  }

  stop(): void {
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
  }

  getPendingCount(): number {
    return countPendingOutboxOps(this.db);
  }

  archiveThreads(threadIds: number[], labelOverride?: string): ActionResult {
    const snapshots = getMessagesForThreads(this.db, threadIds).filter((m) => m.inInbox === 1);
    const affectedThreads = new Set(snapshots.map((m) => m.threadId)).size;
    const label =
      labelOverride ??
      (affectedThreads === 1
        ? 'Archived conversation'
        : `Archived ${affectedThreads} conversations`);

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare('UPDATE messages SET in_inbox = 0 WHERE id = ?');
        const archiveFolderByAccount = new Map<string, number>();
        for (const m of txSnapshots) {
          stmt.run(m.id);
          if (m.folderRole === 'inbox') {
            let archiveFolderId = archiveFolderByAccount.get(m.accountId);
            if (archiveFolderId === undefined) {
              archiveFolderId = ensureAccountFolderId(this.db, m.accountId, 'archive');
              archiveFolderByAccount.set(m.accountId, archiveFolderId);
            }
            setMessageFolder(this.db, m.id, archiveFolderId);
          }
        }
      },
      (remoteIds) => ({ type: 'archive', remoteIds }),
    );
  }

  trashThreads(threadIds: number[]): ActionResult {
    const snapshots = getMessagesForThreads(this.db, threadIds);
    const affectedThreads = new Set(snapshots.map((m) => m.threadId)).size;
    const label =
      affectedThreads === 1 ? 'Deleted conversation' : `Deleted ${affectedThreads} conversations`;

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare(
          'UPDATE messages SET in_inbox = 0, is_starred = 0 WHERE id = ?',
        );
        const trashFolderByAccount = new Map<string, number>();
        for (const m of txSnapshots) {
          stmt.run(m.id);
          let trashFolderId = trashFolderByAccount.get(m.accountId);
          if (trashFolderId === undefined) {
            trashFolderId = ensureAccountFolderId(this.db, m.accountId, 'trash');
            trashFolderByAccount.set(m.accountId, trashFolderId);
          }
          setMessageFolder(this.db, m.id, trashFolderId);
        }
      },
      (remoteIds) => ({ type: 'trash', remoteIds }),
    );
  }

  markThreadsSpam(threadIds: number[]): ActionResult {
    const snapshots = getMessagesForThreads(this.db, threadIds).filter(
      (m) => m.folderRole !== 'spam',
    );
    const affectedThreads = new Set(snapshots.map((m) => m.threadId)).size;
    const label =
      affectedThreads <= 1 ? 'Marked as junk' : `Marked ${affectedThreads} conversations as junk`;

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare(
          'UPDATE messages SET in_inbox = 0, is_starred = 0 WHERE id = ?',
        );
        const spamFolderByAccount = new Map<string, number>();
        for (const m of txSnapshots) {
          stmt.run(m.id);
          let spamFolderId = spamFolderByAccount.get(m.accountId);
          if (spamFolderId === undefined) {
            spamFolderId = ensureAccountFolderId(this.db, m.accountId, 'spam');
            spamFolderByAccount.set(m.accountId, spamFolderId);
          }
          setMessageFolder(this.db, m.id, spamFolderId);
        }
      },
      (remoteIds) => ({ type: 'spam', remoteIds }),
    );
  }

  restoreThreadsToInbox(threadIds: number[]): ActionResult {
    const snapshots = getMessagesForThreads(this.db, threadIds).filter(
      (m) => m.inInbox === 0 || m.folderRole === 'trash' || m.folderRole === 'spam',
    );
    const label = 'Moved to Inbox';

    return this.executeMultiOpAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare('UPDATE messages SET in_inbox = 1 WHERE id = ?');
        const inboxFolderByAccount = new Map<string, number>();
        for (const m of txSnapshots) {
          stmt.run(m.id);
          let inboxFolderId = inboxFolderByAccount.get(m.accountId);
          if (inboxFolderId === undefined) {
            inboxFolderId = ensureAccountFolderId(this.db, m.accountId, 'inbox');
            inboxFolderByAccount.set(m.accountId, inboxFolderId);
          }
          setMessageFolder(this.db, m.id, inboxFolderId);
        }
      },
      (msgs) => {
        const spamIds: string[] = [];
        const trashIds: string[] = [];
        const archiveIds: string[] = [];
        for (const m of msgs) {
          if (m.folderRole === 'spam') {
            spamIds.push(m.remoteId);
          } else if (m.folderRole === 'trash') {
            trashIds.push(m.remoteId);
          } else {
            archiveIds.push(m.remoteId);
          }
        }
        const ops: OutboxOp[] = [];
        if (spamIds.length > 0) {
          ops.push({ type: 'unspam', remoteIds: spamIds });
        }
        if (trashIds.length > 0) {
          ops.push({ type: 'untrash', remoteIds: trashIds, restoreInbox: true });
        }
        if (archiveIds.length > 0) {
          ops.push({ type: 'unarchive', remoteIds: archiveIds });
        }
        return ops;
      },
    );
  }

  starThreads(threadIds: number[], starred: boolean, flagColor?: FlagColor | null): ActionResult {
    const resolvedColor: FlagColor | null = starred
      ? isFlagColor(flagColor)
        ? flagColor
        : DEFAULT_FLAG_COLOR
      : null;

    const snapshots = getMessagesForThreads(this.db, threadIds).filter((m) => {
      if ((m.isStarred === 1) !== starred) return true;
      if (starred) {
        const currentColor = isFlagColor(m.flagColor) ? m.flagColor : DEFAULT_FLAG_COLOR;
        return currentColor !== resolvedColor;
      }
      return false;
    });
    const affectedThreads = new Set(snapshots.map((m) => m.threadId)).size;
    const colorLabel =
      resolvedColor && flagColor ? ` (${FLAG_COLOR_META[resolvedColor].label})` : '';
    const verb = starred ? `Flagged` : 'Removed flag from';
    const label =
      affectedThreads <= 1
        ? `${verb} conversation${colorLabel}`
        : `${verb} ${affectedThreads} conversations${colorLabel}`;

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare(
          'UPDATE messages SET is_starred = ?, flag_color = ? WHERE id = ?',
        );
        for (const m of txSnapshots) stmt.run(starred ? 1 : 0, resolvedColor, m.id);
      },
      (remoteIds) => ({
        type: 'star',
        remoteIds,
        starred,
        flagColor: starred ? resolvedColor : null,
      }),
    );
  }

  flagMessage(messageId: number, flagged: boolean, flagColor?: FlagColor | null): ActionResult {
    const snap = getMessageSnapshotById(this.db, messageId);
    const resolvedColor: FlagColor | null = flagged
      ? isFlagColor(flagColor)
        ? flagColor
        : DEFAULT_FLAG_COLOR
      : null;

    const shouldUpdate =
      snap !== null &&
      ((snap.isStarred === 1) !== flagged ||
        (flagged &&
          (isFlagColor(snap.flagColor) ? snap.flagColor : DEFAULT_FLAG_COLOR) !== resolvedColor));
    const snapshots = shouldUpdate && snap ? [snap] : [];
    const colorLabel =
      resolvedColor && flagColor ? ` (${FLAG_COLOR_META[resolvedColor].label})` : '';
    const label = flagged ? `Flagged message${colorLabel}` : 'Removed flag from message';

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare(
          'UPDATE messages SET is_starred = ?, flag_color = ? WHERE id = ?',
        );
        for (const m of txSnapshots) stmt.run(flagged ? 1 : 0, resolvedColor, m.id);
      },
      (remoteIds) => ({
        type: 'star',
        remoteIds,
        starred: flagged,
        flagColor: flagged ? resolvedColor : null,
      }),
    );
  }

  markThreadsRead(threadIds: number[], read: boolean, labelOverride?: string): ActionResult {
    const snapshots = getMessagesForThreads(this.db, threadIds).filter(
      (m) => (m.isRead === 1) !== read,
    );
    const affectedThreads = new Set(snapshots.map((m) => m.threadId)).size;
    const verb = read ? 'Marked read' : 'Marked unread';
    const label = labelOverride ?? (affectedThreads <= 1 ? verb : `${verb} (${affectedThreads})`);

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare('UPDATE messages SET is_read = ? WHERE id = ?');
        for (const m of txSnapshots) stmt.run(read ? 1 : 0, m.id);
      },
      (remoteIds) => ({ type: 'read', remoteIds, read }),
    );
  }

  archiveStack(stackKey: string, accountId?: string | null): ActionResult {
    const threadIds = listStackInboxThreadIds(this.db, stackKey, accountId);
    const stackRow = this.db.prepare('SELECT title FROM stacks WHERE key = ?').get(stackKey) as
      | { title: string }
      | undefined;
    const title = stackRow?.title ?? stackKey;
    return this.archiveThreads(threadIds, `Archived ${title} (${threadIds.length})`);
  }

  markStackRead(stackKey: string, accountId?: string | null): ActionResult {
    const threadIds = listStackInboxThreadIds(this.db, stackKey, accountId);
    const stackRow = this.db.prepare('SELECT title FROM stacks WHERE key = ?').get(stackKey) as
      | { title: string }
      | undefined;
    const title = stackRow?.title ?? stackKey;
    return this.markThreadsRead(threadIds, true, `Marked ${title} read`);
  }

  snoozeThreads(threadIds: number[], untilMs: number): ActionResult {
    const uniqueIds = Array.from(new Set(threadIds));
    const actionId = randomUUID();
    if (uniqueIds.length === 0) {
      return { actionId, label: 'Snoozed', affectedThreads: 0, undoable: false };
    }

    const placeholders = uniqueIds.map(() => '?').join(',');
    const prevRows = this.db
      .prepare(
        `SELECT id, snoozed_until AS snoozedUntil FROM threads WHERE id IN (${placeholders})`,
      )
      .all(...uniqueIds) as Array<{ id: number; snoozedUntil: number | null }>;

    const affected = snoozeThreadsLocal(this.db, uniqueIds, untilMs);
    const formatted = new Date(untilMs).toLocaleString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    const label =
      affected <= 1
        ? `Snoozed until ${formatted}`
        : `Snoozed ${affected} conversations until ${formatted}`;

    this.pruneExpiredUndo();
    this.undoEntries.set(actionId, {
      actionId,
      label,
      expiresAt: Date.now() + this.undoWindowMs,
      snapshots: [],
      queuedOps: [],
      snoozeSnapshots: prevRows.map((r) => ({ threadId: r.id, previousUntil: r.snoozedUntil })),
    });
    this.opts.onThreadsChanged?.('*');
    return { actionId, label, affectedThreads: affected, undoable: affected > 0 };
  }

  unsnoozeThreads(threadIds: number[]): ActionResult {
    const uniqueIds = Array.from(new Set(threadIds));
    const actionId = randomUUID();
    if (uniqueIds.length === 0) {
      return { actionId, label: 'Unsnoozed', affectedThreads: 0, undoable: false };
    }

    const placeholders = uniqueIds.map(() => '?').join(',');
    const prevRows = this.db
      .prepare(
        `SELECT id, snoozed_until AS snoozedUntil FROM threads WHERE id IN (${placeholders})`,
      )
      .all(...uniqueIds) as Array<{ id: number; snoozedUntil: number | null }>;

    const affected = unsnoozeThreadsLocal(this.db, uniqueIds);
    const label =
      affected <= 1 ? 'Moved back to Inbox' : `Moved ${affected} snoozed conversations to Inbox`;

    this.pruneExpiredUndo();
    this.undoEntries.set(actionId, {
      actionId,
      label,
      expiresAt: Date.now() + this.undoWindowMs,
      snapshots: [],
      queuedOps: [],
      snoozeSnapshots: prevRows.map((r) => ({ threadId: r.id, previousUntil: r.snoozedUntil })),
    });
    this.opts.onThreadsChanged?.('*');
    return { actionId, label, affectedThreads: affected, undoable: affected > 0 };
  }

  emptyFolder(folder: 'trash' | 'spam', accountId?: string | null): EmptyFolderResult {
    const res = emptyFolderLocal(this.db, folder, accountId);
    if (res.deletedMessages > 0) {
      for (const [accId, remoteIds] of res.remoteIdsByAccount.entries()) {
        if (remoteIds.length > 0) {
          enqueueOutboxOp(this.db, accId, { type: 'delete_permanently', remoteIds });
          void this.flushAccount(accId);
        }
      }
      this.opts.onThreadsChanged?.(accountId ?? '*');
    }
    return {
      deletedThreads: res.deletedThreads,
      deletedMessages: res.deletedMessages,
    };
  }

  undo(actionId: string): { ok: boolean; label?: string } {
    this.pruneExpiredUndo();
    const entry = this.undoEntries.get(actionId);
    if (!entry) {
      return { ok: false };
    }
    this.undoEntries.delete(actionId);

    const touchedThreads = new Set<number>();
    const touchedAccounts = new Set<string>();

    const tx = this.db.transaction(() => {
      if (entry.snoozeSnapshots && entry.snoozeSnapshots.length > 0) {
        const restoreSnooze = this.db.prepare('UPDATE threads SET snoozed_until = ? WHERE id = ?');
        for (const s of entry.snoozeSnapshots) {
          restoreSnooze.run(s.previousUntil, s.threadId);
        }
      }
      const restore = this.db.prepare(
        'UPDATE messages SET in_inbox = ?, is_read = ?, is_starred = ?, flag_color = ? WHERE id = ?',
      );
      for (const snap of entry.snapshots) {
        restore.run(snap.inInbox, snap.isRead, snap.isStarred, snap.flagColor ?? null, snap.id);
        setMessageFolder(this.db, snap.id, snap.folderId);
        touchedThreads.add(snap.threadId);
        touchedAccounts.add(snap.accountId);
      }
      recomputeThreadsUnreadCounts(this.db, touchedThreads);

      for (const queued of entry.queuedOps) {
        // If still unsent in outbox, simply cancel it.
        const cancelled = deleteOutboxOp(this.db, queued.outboxId);
        if (!cancelled) {
          // Already sent to provider: enqueue the exact inverse op (preserving per-snapshot inbox state for trash).
          if (queued.op.type === 'trash') {
            const inboxIds: string[] = [];
            const archivedIds: string[] = [];
            for (const snap of entry.snapshots) {
              if (snap.accountId !== queued.accountId) continue;
              if (snap.inInbox === 1) inboxIds.push(snap.remoteId);
              else archivedIds.push(snap.remoteId);
            }
            if (inboxIds.length > 0) {
              enqueueOutboxOp(this.db, queued.accountId, {
                type: 'untrash',
                remoteIds: inboxIds,
                restoreInbox: true,
              });
              touchedAccounts.add(queued.accountId);
            }
            if (archivedIds.length > 0) {
              enqueueOutboxOp(this.db, queued.accountId, {
                type: 'untrash',
                remoteIds: archivedIds,
                restoreInbox: false,
              });
              touchedAccounts.add(queued.accountId);
            }
          } else {
            const inverse = buildInverseOp(queued.op);
            if (inverse) {
              enqueueOutboxOp(this.db, queued.accountId, inverse);
              touchedAccounts.add(queued.accountId);
            }
          }
        }
      }
    });
    tx();

    this.opts.onThreadsChanged?.('*');
    for (const accountId of touchedAccounts) {
      void this.flushAccount(accountId);
    }

    return { ok: true, label: entry.label };
  }

  async flushAll(): Promise<void> {
    const ops = listPendingOutboxOps(this.db);
    const accountIds = [...new Set(ops.map((o) => o.accountId))];
    await Promise.all(accountIds.map((id) => this.flushAccount(id)));
  }

  async resetAndFlushAccount(accountId: string): Promise<{ processed: number; failed: number }> {
    resetOutboxAttempts(this.db, accountId);
    return this.flushAccount(accountId);
  }

  async flushAccount(accountId: string): Promise<{ processed: number; failed: number }> {
    if (this.flushingAccounts.has(accountId)) {
      return { processed: 0, failed: 0 };
    }
    this.flushingAccounts.add(accountId);
    let processed = 0;
    let failed = 0;

    try {
      const provider = this.getProvider(accountId);
      if (!provider) {
        const count = listPendingOutboxOps(this.db, accountId).length;
        return { processed: 0, failed: count };
      }

      // Drain live rows so ops enqueued while flushing are also processed in FIFO order.
      while (true) {
        const pending = listPendingOutboxOps(this.db, accountId);
        const row = pending.find((r) => r.attempts < this.maxAttempts);
        if (!row) {
          failed += pending.filter((r) => r.attempts >= this.maxAttempts).length;
          break;
        }
        try {
          await provider.connect();
          const result = await provider.apply(row.op);
          deleteOutboxOp(this.db, row.id);
          if (result?.remoteIdMap && Object.keys(result.remoteIdMap).length > 0) {
            remapMessageRemoteIds(this.db, accountId, result.remoteIdMap);
            this.remapUndoRemoteIds(accountId, result.remoteIdMap);
          }
          processed += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          recordOutboxFailure(this.db, row.id, message);
          failed += 1;
          this.scheduleRetry(accountId, row.attempts + 1);
          // Preserve op ordering for this account when offline/failing.
          break;
        }
      }
    } finally {
      this.flushingAccounts.delete(accountId);
    }

    return { processed, failed };
  }

  private remapUndoRemoteIds(accountId: string, remoteIdMap: Record<string, string>): void {
    for (const entry of this.undoEntries.values()) {
      for (const snap of entry.snapshots) {
        if (snap.accountId === accountId && remoteIdMap[snap.remoteId]) {
          snap.remoteId = remoteIdMap[snap.remoteId] ?? snap.remoteId;
        }
      }
      for (const queued of entry.queuedOps) {
        if (queued.accountId !== accountId) continue;
        queued.op = {
          ...queued.op,
          remoteIds: queued.op.remoteIds.map((rid) => remoteIdMap[rid] ?? rid),
        };
      }
    }
  }

  private executeAction(
    label: string,
    snapshots: ActionMessageSnapshot[],
    mutateDb: (snapshots: ActionMessageSnapshot[]) => void,
    makeOp: (remoteIds: string[]) => OutboxOp,
  ): ActionResult {
    return this.executeMultiOpAction(label, snapshots, mutateDb, (msgs) => [
      makeOp(msgs.map((m) => m.remoteId)),
    ]);
  }

  private executeMultiOpAction(
    label: string,
    snapshots: ActionMessageSnapshot[],
    mutateDb: (snapshots: ActionMessageSnapshot[]) => void,
    makeOps: (msgs: ActionMessageSnapshot[]) => OutboxOp[],
  ): ActionResult {
    const actionId = randomUUID();
    const affectedThreads = new Set(snapshots.map((m) => m.threadId));

    if (snapshots.length === 0) {
      return { actionId, label, affectedThreads: 0, undoable: false };
    }

    const byAccount = groupByAccount(snapshots);
    const queuedOps: QueuedOpRecord[] = [];

    const tx = this.db.transaction(() => {
      mutateDb(snapshots);
      recomputeThreadsUnreadCounts(this.db, affectedThreads);
      for (const [accountId, msgs] of byAccount.entries()) {
        for (const op of makeOps(msgs)) {
          const outboxId = enqueueOutboxOp(this.db, accountId, op);
          queuedOps.push({ outboxId, accountId, op });
        }
      }
    });
    tx();

    this.pruneExpiredUndo();
    this.undoEntries.set(actionId, {
      actionId,
      label,
      expiresAt: Date.now() + this.undoWindowMs,
      snapshots,
      queuedOps,
    });

    this.opts.onThreadsChanged?.('*');
    for (const accountId of byAccount.keys()) {
      void this.flushAccount(accountId);
    }

    return {
      actionId,
      label,
      affectedThreads: affectedThreads.size,
      undoable: true,
    };
  }

  private scheduleRetry(accountId: string, nextAttempt: number): void {
    if (nextAttempt >= this.maxAttempts || this.retryTimers.has(accountId)) {
      return;
    }
    const delay = Math.min(this.retryBaseMs * 2 ** (nextAttempt - 1), this.retryMaxMs);
    const timer = setTimeout(() => {
      this.retryTimers.delete(accountId);
      void this.flushAccount(accountId);
    }, delay);
    this.retryTimers.set(accountId, timer);
  }

  private pruneExpiredUndo(): void {
    const now = Date.now();
    for (const [id, entry] of this.undoEntries.entries()) {
      if (entry.expiresAt <= now) {
        this.undoEntries.delete(id);
      }
    }
  }
}
