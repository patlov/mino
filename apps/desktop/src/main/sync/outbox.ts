import { randomUUID } from 'node:crypto';
import type { ActionResult } from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';
import {
  type ActionMessageSnapshot,
  countPendingOutboxOps,
  deleteOutboxOp,
  enqueueOutboxOp,
  getMessagesForThreads,
  listPendingOutboxOps,
  listStackInboxThreadIds,
  recomputeThreadsUnreadCounts,
  recordOutboxFailure,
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

function buildInverseOp(op: OutboxOp): OutboxOp | null {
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
      return { type: 'untrash', remoteIds: op.remoteIds };
    case 'untrash':
      return { type: 'trash', remoteIds: op.remoteIds };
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
        for (const m of txSnapshots) stmt.run(m.id);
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
        for (const m of txSnapshots) stmt.run(m.id);
      },
      (remoteIds) => ({ type: 'trash', remoteIds }),
    );
  }

  starThreads(threadIds: number[], starred: boolean): ActionResult {
    const snapshots = getMessagesForThreads(this.db, threadIds);
    const affectedThreads = new Set(snapshots.map((m) => m.threadId)).size;
    const verb = starred ? 'Starred' : 'Removed star from';
    const label =
      affectedThreads === 1 ? `${verb} conversation` : `${verb} ${affectedThreads} conversations`;

    return this.executeAction(
      label,
      snapshots,
      (txSnapshots) => {
        const stmt = this.db.prepare('UPDATE messages SET is_starred = ? WHERE id = ?');
        for (const m of txSnapshots) stmt.run(starred ? 1 : 0, m.id);
      },
      (remoteIds) => ({ type: 'star', remoteIds, starred }),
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
      const restore = this.db.prepare(
        'UPDATE messages SET in_inbox = ?, is_read = ?, is_starred = ? WHERE id = ?',
      );
      for (const snap of entry.snapshots) {
        restore.run(snap.inInbox, snap.isRead, snap.isStarred, snap.id);
        touchedThreads.add(snap.threadId);
        touchedAccounts.add(snap.accountId);
      }
      recomputeThreadsUnreadCounts(this.db, touchedThreads);

      for (const queued of entry.queuedOps) {
        // If still unsent in outbox, simply cancel it.
        const cancelled = deleteOutboxOp(this.db, queued.outboxId);
        if (!cancelled) {
          // Already sent to provider: enqueue the exact inverse op.
          const inverse = buildInverseOp(queued.op);
          if (inverse) {
            enqueueOutboxOp(this.db, queued.accountId, inverse);
            touchedAccounts.add(queued.accountId);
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

  async flushAccount(accountId: string): Promise<{ processed: number; failed: number }> {
    if (this.flushingAccounts.has(accountId)) {
      return { processed: 0, failed: 0 };
    }
    this.flushingAccounts.add(accountId);
    let processed = 0;
    let failed = 0;

    try {
      const pending = listPendingOutboxOps(this.db, accountId);
      if (pending.length === 0) {
        return { processed: 0, failed: 0 };
      }

      const provider = this.getProvider(accountId);
      if (!provider) {
        return { processed: 0, failed: pending.length };
      }

      for (const row of pending) {
        if (row.attempts >= this.maxAttempts) {
          failed += 1;
          continue;
        }
        try {
          await provider.connect();
          await provider.apply(row.op);
          deleteOutboxOp(this.db, row.id);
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

  private executeAction(
    label: string,
    snapshots: ActionMessageSnapshot[],
    mutateDb: (snapshots: ActionMessageSnapshot[]) => void,
    makeOp: (remoteIds: string[]) => OutboxOp,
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
        const op = makeOp(msgs.map((m) => m.remoteId));
        const outboxId = enqueueOutboxOp(this.db, accountId, op);
        queuedOps.push({ outboxId, accountId, op });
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
