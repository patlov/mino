import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef } from 'react';
import type { MessageListItem } from '../../shared/ipc.js';
import { useMailStore } from '../store.js';

const ROW_HEIGHT = 76;

function formatShortDate(timestampMs: number): string {
  if (!timestampMs) {
    return '';
  }
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) {
    return 'Yesterday';
  }

  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function PaperclipIcon() {
  return (
    <svg
      aria-label="Has attachments"
      className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13.5 7.5 7.75 13.25a3.5 3.5 0 0 1-4.95-4.95l6.1-6.1a2.25 2.25 0 0 1 3.18 3.18l-6.1 6.1a1 1 0 0 1-1.41-1.41L10.1 4.5" />
    </svg>
  );
}

export function MessageList() {
  const accounts = useMailStore((s) => s.accounts);
  const messages = useMailStore((s) => s.messages);
  const activeView = useMailStore((s) => s.activeView);
  const searchQuery = useMailStore((s) => s.searchQuery);
  const selectedMessageId = useMailStore((s) => s.selectedMessageId);
  const selectMessage = useMailStore((s) => s.selectMessage);
  const setSearchQuery = useMailStore((s) => s.setSearchQuery);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);

  const parentRef = useRef<HTMLDivElement>(null);

  const filteredMessages = useMemo<MessageListItem[]>(() => {
    if (activeView === 'starred') {
      return messages.filter((m) => m.isStarred);
    }
    if (activeView === 'search') {
      const q = searchQuery.trim().toLowerCase();
      if (!q) {
        return messages;
      }
      return messages.filter(
        (m) =>
          m.subject.toLowerCase().includes(q) ||
          m.fromName.toLowerCase().includes(q) ||
          m.fromAddr.toLowerCase().includes(q) ||
          m.snippet.toLowerCase().includes(q),
      );
    }
    return messages;
  }, [messages, activeView, searchQuery]);

  const virtualizer = useVirtualizer({
    count: filteredMessages.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });

  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
      {activeView === 'search' && (
        <div className="shrink-0 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search sender, subject, or preview…"
            aria-label="Search messages"
            className="h-8 w-full rounded-md border border-neutral-200 bg-neutral-50 px-2.5 text-[13px] text-neutral-900 placeholder:text-neutral-400 outline-none transition-colors focus:border-blue-500 focus:bg-white dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder:text-neutral-500 dark:focus:border-blue-500 dark:focus:bg-neutral-950"
          />
        </div>
      )}

      {accounts.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
          <p className="text-[14px] font-medium text-neutral-900 dark:text-neutral-100">
            No accounts connected
          </p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-500 dark:text-neutral-400">
            Connect an IMAP account or Proton Mail Bridge to start reading your mail locally.
          </p>
          <button
            type="button"
            onClick={() => setShowAccountModal(true)}
            className="mt-4 inline-flex h-8 items-center rounded-md bg-neutral-900 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Connect IMAP account
          </button>
        </div>
      ) : filteredMessages.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
          <p className="text-[14px] font-medium text-neutral-800 dark:text-neutral-200">
            {activeView === 'starred'
              ? 'No starred messages'
              : activeView === 'search' && searchQuery.trim()
                ? 'No matching messages'
                : 'Your inbox is empty'}
          </p>
          <p className="mt-1 text-[13px] text-neutral-500 dark:text-neutral-400">
            {activeView === 'search' && searchQuery.trim()
              ? 'Try a different sender, subject, or keyword.'
              : 'New messages will appear here automatically.'}
          </p>
        </div>
      ) : (
        <div ref={parentRef} className="flex-1 overflow-y-auto">
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const msg = filteredMessages[virtualRow.index];
              const isSelected = msg.id === selectedMessageId;
              const sender = msg.fromName.trim() || msg.fromAddr;

              return (
                <div
                  key={msg.id}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void selectMessage(msg.id)}
                    aria-current={isSelected ? 'true' : undefined}
                    className={`flex h-full w-full items-start gap-2.5 border-b border-neutral-100 px-3.5 py-2.5 text-left transition-colors dark:border-neutral-800/80 ${
                      isSelected
                        ? 'bg-blue-50/90 dark:bg-blue-950/40'
                        : 'hover:bg-neutral-50 dark:hover:bg-neutral-900/70'
                    }`}
                  >
                    <span className="mt-1.5 flex h-2 w-2 shrink-0 items-center justify-center">
                      {!msg.isRead && <span className="h-2 w-2 rounded-full bg-blue-500" />}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`truncate text-[13.5px] leading-5 ${
                            !msg.isRead
                              ? 'font-semibold text-neutral-950 dark:text-white'
                              : 'font-medium text-neutral-800 dark:text-neutral-200'
                          }`}
                        >
                          {sender}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-neutral-400 dark:text-neutral-500">
                          {msg.hasAttachments && <PaperclipIcon />}
                          {msg.isStarred && (
                            <span role="img" aria-label="Starred" className="text-amber-500">
                              ★
                            </span>
                          )}
                          <span>{formatShortDate(msg.date)}</span>
                        </span>
                      </div>

                      <div
                        className={`truncate text-[13px] leading-5 ${
                          !msg.isRead
                            ? 'font-medium text-neutral-900 dark:text-neutral-100'
                            : 'text-neutral-700 dark:text-neutral-300'
                        }`}
                      >
                        {msg.subject || '(No subject)'}
                      </div>

                      <div className="truncate text-[12.5px] leading-5 text-neutral-500 dark:text-neutral-400">
                        {msg.snippet || '\u00A0'}
                      </div>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
