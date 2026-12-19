import { BrowserWindow, Notification } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc';
import type { MailDatabase } from './db';

export interface NotificationPayload {
  threadId: number;
  title: string;
  body: string;
}

export type NotifierFn = (payload: NotificationPayload, onClick: () => void) => void;

function defaultElectronNotifier(payload: NotificationPayload, onClick: () => void): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: payload.title,
    body: payload.body,
    silent: false,
  });
  notification.on('click', onClick);
  notification.show();
}

/**
 * Fires native OS notifications ONLY for newly synced unread inbox mail
 * whose thread is classified as `personal` (never for newsletters or other stacks).
 */
export class NotificationService {
  private readonly notifiedMessageIds = new Set<number>();
  private readonly notifier: NotifierFn;
  private readonly onFocusThread?: (threadId: number) => void;

  constructor(opts: { notifier?: NotifierFn; onFocusThread?: (threadId: number) => void } = {}) {
    this.notifier = opts.notifier ?? defaultElectronNotifier;
    this.onFocusThread = opts.onFocusThread;
  }

  /**
   * Inspect newly inserted message IDs from an incremental sync and emit native
   * notifications exclusively for unread inbox threads classified as `personal`.
   * Returns the list of notifications emitted (useful for tests & telemetry).
   */
  notifyForNewMessages(db: MailDatabase, newMessageIds: number[]): NotificationPayload[] {
    if (newMessageIds.length === 0) return [];

    const freshIds = newMessageIds.filter((id) => !this.notifiedMessageIds.has(id));
    if (freshIds.length === 0) return [];

    const placeholders = freshIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT
          m.id AS messageId,
          m.thread_id AS threadId,
          m.from_name AS fromName,
          m.from_addr AS fromAddr,
          m.subject AS subject,
          m.snippet AS snippet,
          m.is_read AS isRead,
          m.in_inbox AS inInbox,
          t.bucket AS bucket
        FROM messages m
        JOIN threads t ON t.id = m.thread_id
        WHERE m.id IN (${placeholders})
        ORDER BY m.date DESC, m.id DESC`,
      )
      .all(...freshIds) as Array<{
      messageId: number;
      threadId: number;
      fromName: string;
      fromAddr: string;
      subject: string;
      snippet: string;
      isRead: number;
      inInbox: number;
      bucket: string;
    }>;

    // Group per thread so multiple messages in one personal thread produce one notification.
    const seenThreads = new Set<number>();
    const emitted: NotificationPayload[] = [];

    for (const row of rows) {
      this.notifiedMessageIds.add(row.messageId);

      // Strict personal-only gate: never notify for newsletters, notifications, receipts,
      // marketing, social, other, archived mail, or already-read mail.
      if (row.bucket !== 'personal') continue;
      if (row.isRead !== 0) continue;
      if (row.inInbox !== 1) continue;
      if (seenThreads.has(row.threadId)) continue;
      seenThreads.add(row.threadId);

      const senderLabel = row.fromName?.trim() || row.fromAddr?.trim() || 'New message';
      const subjectLabel = row.subject?.trim() || '(No subject)';
      const payload: NotificationPayload = {
        threadId: row.threadId,
        title: senderLabel,
        body: row.snippet ? `${subjectLabel} — ${row.snippet}` : subjectLabel,
      };

      this.notifier(payload, () => {
        if (this.onFocusThread) {
          this.onFocusThread(row.threadId);
          return;
        }
        const win = BrowserWindow.getAllWindows()[0];
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.focus();
          win.webContents.send(IPC_CHANNELS.focusThreadRequested, row.threadId);
        }
      });

      emitted.push(payload);
    }

    // Keep memory bounded across long-running sessions.
    if (this.notifiedMessageIds.size > 5000) {
      const recent = Array.from(this.notifiedMessageIds).slice(-2500);
      this.notifiedMessageIds.clear();
      for (const id of recent) this.notifiedMessageIds.add(id);
    }

    return emitted;
  }
}
