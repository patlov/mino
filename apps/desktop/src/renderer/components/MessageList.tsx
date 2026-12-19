import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef } from 'react';
import type { StackGroupItem, StackRow, ThreadListItem } from '../../shared/ipc.js';
import { type ActiveView, useMailStore } from '../store.js';

export type DisplayRow =
  | {
      key: string;
      kind: 'thread';
      thread: ThreadListItem;
      bucketLabel?: string;
    }
  | {
      key: string;
      kind: 'divider';
      label: string;
    }
  | {
      key: string;
      kind: 'stack-collapsed';
      stack: StackGroupItem;
    }
  | {
      key: string;
      kind: 'stack-expanded-header';
      stack: StackGroupItem;
    }
  | {
      key: string;
      kind: 'stack-thread';
      stackKey: string;
      thread: ThreadListItem;
    };

export interface BuildInboxDisplayRowsInput {
  activeView: ActiveView;
  searchQuery: string;
  searchResults?: ThreadListItem[];
  personalThreads: ThreadListItem[];
  stackGroups: StackGroupItem[];
  starredThreads: ThreadListItem[];
  expandedStackKey: string | null;
  stacksMeta: StackRow[];
}

export function isFocusableRow(row: DisplayRow): boolean {
  return row.kind !== 'divider';
}

export function getRowThread(row: DisplayRow): ThreadListItem | null {
  if (row.kind === 'thread' || row.kind === 'stack-thread') {
    return row.thread;
  }
  return null;
}

export function getRowStack(row: DisplayRow): StackGroupItem | null {
  if (row.kind === 'stack-collapsed' || row.kind === 'stack-expanded-header') {
    return row.stack;
  }
  return null;
}

export function buildInboxDisplayRows({
  activeView,
  searchQuery,
  searchResults,
  personalThreads,
  stackGroups,
  starredThreads,
  expandedStackKey,
  stacksMeta,
}: BuildInboxDisplayRowsInput): DisplayRow[] {
  const stackTitleByKey = new Map<string, string>();
  for (const stack of stacksMeta) {
    stackTitleByKey.set(stack.key, stack.title);
  }
  for (const group of stackGroups) {
    stackTitleByKey.set(group.key, group.title);
  }

  if (activeView === 'starred') {
    return starredThreads.map((thread) => ({
      key: `starred:${thread.id}`,
      kind: 'thread' as const,
      thread,
      bucketLabel:
        thread.bucket !== 'personal'
          ? (stackTitleByKey.get(thread.bucket) ?? thread.bucket)
          : undefined,
    }));
  }

  if (activeView === 'search') {
    const q = searchQuery.trim();
    if (q) {
      return (searchResults ?? []).map((thread) => ({
        key: `search:${thread.id}`,
        kind: 'thread' as const,
        thread,
        bucketLabel:
          thread.bucket !== 'personal'
            ? (stackTitleByKey.get(thread.bucket) ?? thread.bucket)
            : undefined,
      }));
    }
  }

  // Stacked Inbox view (also used when Search has an empty query)
  const rows: DisplayRow[] = [];

  for (const thread of personalThreads) {
    rows.push({
      key: `personal:${thread.id}`,
      kind: 'thread',
      thread,
    });
  }

  if (personalThreads.length > 0 && stackGroups.length > 0) {
    rows.push({
      key: 'stacks-divider',
      kind: 'divider',
      label: 'Stacks',
    });
  }

  for (const stack of stackGroups) {
    const isExpanded = expandedStackKey === stack.key;
    if (isExpanded) {
      rows.push({
        key: `stack:${stack.key}`,
        kind: 'stack-expanded-header',
        stack,
      });
      for (const thread of stack.threads) {
        rows.push({
          key: `stack-thread:${stack.key}:${thread.id}`,
          kind: 'stack-thread',
          stackKey: stack.key,
          thread,
        });
      }
    } else {
      rows.push({
        key: `stack:${stack.key}`,
        kind: 'stack-collapsed',
        stack,
      });
    }
  }

  return rows;
}

function getRowHeight(row: DisplayRow): number {
  switch (row.kind) {
    case 'thread':
      return 76;
    case 'divider':
      return 30;
    case 'stack-collapsed':
      return 66;
    case 'stack-expanded-header':
      return 42;
    case 'stack-thread':
      return 74;
  }
}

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

function formatThreadSender(thread: ThreadListItem): string {
  if (thread.participants.length > 1) {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const participant of thread.participants) {
      const display = participant.name.trim() || participant.address.trim();
      if (!display) continue;
      const key = display.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(display);
      if (names.length === 3) break;
    }
    if (names.length > 0) {
      return names.join(', ');
    }
  }
  return thread.fromName.trim() || thread.fromAddr || '(Unknown sender)';
}

function PaperclipIcon() {
  return (
    <svg
      aria-hidden="true"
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

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={`h-3.5 w-3.5 shrink-0 text-neutral-400 transition-transform duration-150 dark:text-neutral-500 ${
        expanded ? 'rotate-180' : ''
      }`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

function StackIcon({ icon }: { icon: string }) {
  const cls = 'h-3.5 w-3.5 shrink-0';
  switch (icon) {
    case 'newspaper':
      return (
        <svg
          aria-hidden="true"
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="2.25" y="2.75" width="9.5" height="10.5" rx="1.5" />
          <path d="M11.75 5.25h1.5a.75.75 0 0 1 .75.75v5.75a1.5 1.5 0 0 1-1.5 1.5h-.75" />
          <path d="M4.75 5.75h4.5M4.75 8.25h4.5M4.75 10.75h3" />
        </svg>
      );
    case 'bell':
      return (
        <svg
          aria-hidden="true"
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12.25 10.75H3.75c.85-.85 1.25-1.95 1.25-3.5a3 3 0 1 1 6 0c0 1.55.4 2.65 1.25 3.5Z" />
          <path d="M6.75 12.75a1.25 1.25 0 0 0 2.5 0" />
        </svg>
      );
    case 'receipt':
      return (
        <svg
          aria-hidden="true"
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3.5 2.5h9v11l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1v-11Z" />
          <path d="M5.75 5.75h4.5M5.75 8.25h3.5" />
        </svg>
      );
    case 'tag':
      return (
        <svg
          aria-hidden="true"
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7a1 1 0 0 1 .7.3l4.6 4.6a1 1 0 0 1 0 1.4l-4.7 4.7a1 1 0 0 1-1.4 0L2.8 8.9a1 1 0 0 1-.3-.7Z" />
          <circle cx="5.75" cy="5.75" r=".75" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'users':
      return (
        <svg
          aria-hidden="true"
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="6" cy="5.5" r="2" />
          <path d="M2.25 12.75a3.75 3.75 0 0 1 7.5 0" />
          <circle cx="11" cy="6" r="1.5" />
          <path d="M10.75 9.5a3 3 0 0 1 3 3.25" />
        </svg>
      );
    default:
      return (
        <svg
          aria-hidden="true"
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2.5 8.75 4 3.5h8l1.5 5.25v3.75a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V8.75Z" />
          <path d="M2.5 8.75h3.25l1 1.5h2.5l1-1.5h3.25" />
        </svg>
      );
  }
}

interface ThreadRowContentProps {
  thread: ThreadListItem;
  isSelected: boolean;
  isFocused: boolean;
  isMultiSelected: boolean;
  hasAnyMultiSelect: boolean;
  indented?: boolean;
  bucketLabel?: string;
  onSelect: (threadId: number) => void;
  onToggleMultiSelect: (threadId: number) => void;
}

function ThreadRowButton({
  thread,
  isSelected,
  isFocused,
  isMultiSelected,
  hasAnyMultiSelect,
  indented = false,
  bucketLabel,
  onSelect,
  onToggleMultiSelect,
}: ThreadRowContentProps) {
  const isUnread = thread.unreadCount > 0;
  const sender = formatThreadSender(thread);

  const rowBgClass = isSelected
    ? 'bg-blue-50/90 dark:bg-blue-950/40'
    : isMultiSelected
      ? 'bg-blue-50/50 dark:bg-blue-950/25'
      : isFocused
        ? 'bg-neutral-100/80 dark:bg-neutral-900/90'
        : indented
          ? 'bg-neutral-50/40 hover:bg-neutral-100/70 dark:bg-neutral-900/25 dark:hover:bg-neutral-900/70'
          : 'hover:bg-neutral-50 dark:hover:bg-neutral-900/70';

  const borderLeftClass = indented
    ? `pl-5 border-l-2 ${
        isSelected || isFocused
          ? 'border-l-blue-500 dark:border-l-blue-400'
          : 'border-l-neutral-200 dark:border-l-neutral-800'
      }`
    : 'pl-2.5';

  const focusRingClass = isFocused
    ? 'ring-1 ring-inset ring-blue-500/60 dark:ring-blue-400/60'
    : '';

  const showCheckboxAlways = isMultiSelected || hasAnyMultiSelect;

  return (
    <div
      data-focused={isFocused ? 'true' : undefined}
      className={`group flex h-full w-full items-stretch border-b border-neutral-100 transition-colors dark:border-neutral-800/80 ${borderLeftClass} ${rowBgClass} ${focusRingClass}`}
    >
      <div className="flex shrink-0 items-start pt-3 pr-1.5">
        <label
          title="Select (X)"
          className="relative flex h-4 w-4 cursor-pointer items-center justify-center rounded"
        >
          <input
            type="checkbox"
            checked={isMultiSelected}
            onChange={() => onToggleMultiSelect(thread.id)}
            aria-label={`Select conversation: ${thread.subject || '(No subject)'}`}
            className="peer sr-only"
          />
          {!showCheckboxAlways && isUnread && (
            <span className="h-2 w-2 rounded-full bg-blue-500 group-hover:hidden group-focus-within:hidden" />
          )}
          <span
            className={`flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-blue-500 ${
              isMultiSelected
                ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                : showCheckboxAlways
                  ? 'border-neutral-300 bg-white hover:border-neutral-400 dark:border-neutral-600 dark:bg-neutral-900 dark:hover:border-neutral-500'
                  : 'hidden border-neutral-300 bg-white group-hover:flex group-focus-within:flex hover:border-neutral-400 dark:border-neutral-600 dark:bg-neutral-900 dark:hover:border-neutral-500'
            }`}
          >
            {isMultiSelected && (
              <svg
                aria-hidden="true"
                className="h-2.5 w-2.5"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M2.5 6.25 4.75 8.5 9.5 3.5" />
              </svg>
            )}
          </span>
        </label>
      </div>

      <button
        type="button"
        onClick={() => onSelect(thread.id)}
        aria-current={isSelected ? 'true' : undefined}
        className="flex min-w-0 flex-1 items-start py-2.5 pr-3.5 text-left outline-none"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {showCheckboxAlways && isUnread && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
              )}
              <span
                className={`truncate text-[13.5px] leading-5 ${
                  isUnread
                    ? 'font-semibold text-neutral-950 dark:text-white'
                    : 'font-medium text-neutral-800 dark:text-neutral-200'
                }`}
              >
                {sender}
              </span>
              {thread.messageCount > 1 && (
                <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0 text-[11px] font-medium leading-4 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                  {thread.messageCount}
                </span>
              )}
              {bucketLabel && (
                <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0 text-[10.5px] font-medium leading-4 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                  {bucketLabel}
                </span>
              )}
            </div>

            <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-neutral-400 dark:text-neutral-500">
              {thread.hasAttachments && <PaperclipIcon />}
              {thread.isStarred && (
                <span role="img" aria-label="Starred" className="text-amber-500">
                  ★
                </span>
              )}
              <span>{formatShortDate(thread.lastDate)}</span>
            </span>
          </div>

          <div
            className={`truncate text-[13px] leading-5 ${
              isUnread
                ? 'font-medium text-neutral-900 dark:text-neutral-100'
                : 'text-neutral-700 dark:text-neutral-300'
            }`}
          >
            {thread.subject || '(No subject)'}
          </div>

          <div className="truncate text-[12.5px] leading-5 text-neutral-500 dark:text-neutral-400">
            {thread.snippet || '\u00A0'}
          </div>
        </div>
      </button>
    </div>
  );
}

export function MessageList() {
  const accounts = useMailStore((s) => s.accounts);
  const stacksMeta = useMailStore((s) => s.stacksMeta);
  const personalThreads = useMailStore((s) => s.personalThreads);
  const stackGroups = useMailStore((s) => s.stackGroups);
  const starredThreads = useMailStore((s) => s.starredThreads);
  const expandedStackKey = useMailStore((s) => s.expandedStackKey);
  const focusedRowKey = useMailStore((s) => s.focusedRowKey);
  const activeView = useMailStore((s) => s.activeView);
  const searchQuery = useMailStore((s) => s.searchQuery);
  const searchResults = useMailStore((s) => s.searchResults);
  const searchLoading = useMailStore((s) => s.searchLoading);
  const remoteSearchLoading = useMailStore((s) => s.remoteSearchLoading);
  const remoteSearchStatus = useMailStore((s) => s.remoteSearchStatus);
  const selectedThreadId = useMailStore((s) => s.selectedThreadId);
  const selectedThreadIds = useMailStore((s) => s.selectedThreadIds);
  const selectThread = useMailStore((s) => s.selectThread);
  const setFocusedRowKey = useMailStore((s) => s.setFocusedRowKey);
  const toggleStack = useMailStore((s) => s.toggleStack);
  const toggleMultiSelect = useMailStore((s) => s.toggleMultiSelect);
  const clearMultiSelect = useMailStore((s) => s.clearMultiSelect);
  const archiveThreads = useMailStore((s) => s.archiveThreads);
  const starThreads = useMailStore((s) => s.starThreads);
  const markThreadsRead = useMailStore((s) => s.markThreadsRead);
  const trashThreads = useMailStore((s) => s.trashThreads);
  const archiveStack = useMailStore((s) => s.archiveStack);
  const markStackRead = useMailStore((s) => s.markStackRead);
  const setSearchQuery = useMailStore((s) => s.setSearchQuery);
  const runRemoteSearch = useMailStore((s) => s.runRemoteSearch);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);

  const parentRef = useRef<HTMLDivElement>(null);

  const displayRows = useMemo<DisplayRow[]>(
    () =>
      buildInboxDisplayRows({
        activeView,
        searchQuery,
        searchResults,
        personalThreads,
        stackGroups,
        starredThreads,
        expandedStackKey,
        stacksMeta,
      }),
    [
      activeView,
      searchQuery,
      searchResults,
      personalThreads,
      stackGroups,
      starredThreads,
      expandedStackKey,
      stacksMeta,
    ],
  );

  const selectedIdSet = useMemo(() => new Set(selectedThreadIds), [selectedThreadIds]);

  const batchSelectionMeta = useMemo(() => {
    if (selectedThreadIds.length === 0) {
      return { allStarred: false, hasUnread: false };
    }
    const byId = new Map<number, ThreadListItem>();
    for (const thread of personalThreads) {
      byId.set(thread.id, thread);
    }
    for (const group of stackGroups) {
      for (const thread of group.threads) {
        byId.set(thread.id, thread);
      }
    }
    for (const thread of starredThreads) {
      byId.set(thread.id, thread);
    }
    for (const thread of searchResults) {
      byId.set(thread.id, thread);
    }
    const selectedThreads = selectedThreadIds
      .map((id) => byId.get(id))
      .filter((t): t is ThreadListItem => t !== undefined);
    const allStarred = selectedThreads.length > 0 && selectedThreads.every((t) => t.isStarred);
    const hasUnread = selectedThreads.some((t) => t.unreadCount > 0);
    return { allStarred, hasUnread };
  }, [selectedThreadIds, personalThreads, stackGroups, starredThreads, searchResults]);

  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => parentRef.current,
    getItemKey: (index) => displayRows[index].key,
    estimateSize: (index) => getRowHeight(displayRows[index]),
    overscan: 8,
  });

  // Re-measure when stack expansion or view changes because a stack row's height changes between collapsed (66px) and expanded header (42px).
  const measureSignature = `${expandedStackKey ?? ''}:${activeView}`;
  const prevMeasureSignatureRef = useRef(measureSignature);
  useEffect(() => {
    if (prevMeasureSignatureRef.current !== measureSignature) {
      prevMeasureSignatureRef.current = measureSignature;
      virtualizer.measure();
    }
  }, [measureSignature, virtualizer]);

  const prevFocusedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedRowKey || focusedRowKey === prevFocusedKeyRef.current) {
      prevFocusedKeyRef.current = focusedRowKey;
      return;
    }
    prevFocusedKeyRef.current = focusedRowKey;
    const idx = displayRows.findIndex((row) => row.key === focusedRowKey);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: 'auto' });
    }
  }, [focusedRowKey, displayRows, virtualizer]);

  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
      {selectedThreadIds.length > 0 && (
        <div
          role="toolbar"
          aria-label="Batch actions"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-blue-200/80 bg-blue-50/90 px-3 py-1.5 text-[12px] dark:border-blue-900/60 dark:bg-blue-950/50"
        >
          <span className="shrink-0 font-semibold text-blue-900 dark:text-blue-200">
            {selectedThreadIds.length} selected
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void archiveThreads(selectedThreadIds)}
              title="Archive selected (E)"
              className="rounded px-2 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-blue-100/80 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-blue-900/60 dark:hover:text-white"
            >
              Archive
            </button>
            <button
              type="button"
              onClick={() => void starThreads(selectedThreadIds, !batchSelectionMeta.allStarred)}
              title="Star selected (S)"
              className="rounded px-2 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-blue-100/80 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-blue-900/60 dark:hover:text-white"
            >
              {batchSelectionMeta.allStarred ? 'Unstar' : 'Star'}
            </button>
            <button
              type="button"
              onClick={() => void markThreadsRead(selectedThreadIds, batchSelectionMeta.hasUnread)}
              title="Toggle read status (U)"
              className="rounded px-2 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-blue-100/80 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-blue-900/60 dark:hover:text-white"
            >
              {batchSelectionMeta.hasUnread ? 'Read' : 'Unread'}
            </button>
            <button
              type="button"
              onClick={() => void trashThreads(selectedThreadIds)}
              title="Delete selected (#)"
              className="rounded px-2 py-0.5 font-medium text-red-600 transition-colors hover:bg-red-100/70 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/60 dark:hover:text-red-300"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={clearMultiSelect}
              title="Clear selection (Esc)"
              className="ml-0.5 rounded px-1.5 py-0.5 font-medium text-neutral-500 transition-colors hover:bg-blue-100/80 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-blue-900/60 dark:hover:text-neutral-100"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {activeView === 'search' && (
        <div className="shrink-0 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
          <input
            type="search"
            data-search-input="true"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search all mail… (from:, to:, subject:, has:attachment, in:receipts)"
            aria-label="Search threads"
            className="h-8 w-full rounded-md border border-neutral-200 bg-neutral-50 px-2.5 text-[13px] text-neutral-900 placeholder:text-neutral-400 outline-none transition-colors focus:border-blue-500 focus:bg-white dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder:text-neutral-500 dark:focus:border-blue-500 dark:focus:bg-neutral-950"
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {(
              [
                'from:',
                'to:',
                'subject:',
                'has:attachment',
                'in:receipts',
                'in:newsletters',
              ] as const
            ).map((op) => (
              <button
                key={op}
                type="button"
                onClick={() => {
                  const base = searchQuery.trim();
                  const next = base ? `${base} ${op}` : op;
                  setSearchQuery(next);
                  const input = document.querySelector<HTMLInputElement>(
                    '[data-search-input="true"]',
                  );
                  input?.focus();
                }}
                className="rounded border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:border-neutral-300 hover:bg-neutral-100 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400 dark:hover:border-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              >
                {op}
              </button>
            ))}
          </div>
          {searchQuery.trim() && (
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
              <span>
                {searchLoading
                  ? 'Searching…'
                  : `${searchResults.length} local match${searchResults.length === 1 ? '' : 'es'}`}
              </span>
              <button
                type="button"
                disabled={remoteSearchLoading}
                onClick={() => void runRemoteSearch()}
                className="font-medium text-blue-600 transition-colors hover:text-blue-700 disabled:opacity-50 dark:text-blue-400 dark:hover:text-blue-300"
              >
                {remoteSearchLoading ? 'Searching server…' : 'Search older mail on server'}
              </button>
            </div>
          )}
          {remoteSearchStatus && (
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
              {remoteSearchStatus}
            </p>
          )}
        </div>
      )}

      {accounts.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
          <p className="text-[14px] font-medium text-neutral-900 dark:text-neutral-100">
            No accounts connected
          </p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-500 dark:text-neutral-400">
            Connect Gmail, an IMAP account, or Proton Mail Bridge to start reading your mail
            locally.
          </p>
          <button
            type="button"
            onClick={() => setShowAccountModal(true)}
            className="mt-4 inline-flex h-8 items-center rounded-md bg-neutral-900 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Connect account
          </button>
        </div>
      ) : displayRows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
          <p className="text-[14px] font-medium text-neutral-800 dark:text-neutral-200">
            {activeView === 'starred'
              ? 'No starred conversations'
              : activeView === 'search' && searchQuery.trim()
                ? searchLoading
                  ? 'Searching…'
                  : 'No local matches'
                : 'Your inbox is empty'}
          </p>
          <p className="mt-1 text-[13px] text-neutral-500 dark:text-neutral-400">
            {activeView === 'search' && searchQuery.trim()
              ? 'Try another keyword, operator, or search mail older than your local sync window.'
              : 'New mail will appear here automatically.'}
          </p>
          {activeView === 'search' && searchQuery.trim() && !searchLoading && (
            <button
              type="button"
              disabled={remoteSearchLoading}
              onClick={() => void runRemoteSearch()}
              className="mt-3 inline-flex h-8 items-center rounded-md border border-neutral-200 bg-white px-3 text-[12px] font-medium text-neutral-800 shadow-xs transition-colors hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
            >
              {remoteSearchLoading ? 'Searching server…' : 'Search older mail on server'}
            </button>
          )}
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
              const row = displayRows[virtualRow.index];
              const isFocused = row.key === focusedRowKey;
              const rowStyle = {
                position: 'absolute' as const,
                top: 0,
                left: 0,
                width: '100%',
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
              };

              if (row.kind === 'divider') {
                return (
                  <div
                    key={row.key}
                    style={rowStyle}
                    className="flex items-center gap-2.5 border-b border-neutral-100 bg-neutral-50/70 px-3.5 dark:border-neutral-800/80 dark:bg-neutral-900/40"
                  >
                    <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                      {row.label}
                    </span>
                    <div className="h-px flex-1 bg-neutral-200/80 dark:bg-neutral-800" />
                  </div>
                );
              }

              if (row.kind === 'stack-collapsed') {
                const { stack } = row;
                const hasUnread = stack.unreadCount > 0;
                const previewParts = [stack.latestSender.trim(), stack.latestSubject.trim()].filter(
                  Boolean,
                );
                const previewLine =
                  previewParts.length > 0 ? previewParts.join(' · ') : '(No preview)';

                return (
                  <div key={row.key} style={rowStyle}>
                    <button
                      type="button"
                      onClick={() => {
                        setFocusedRowKey(row.key);
                        toggleStack(stack.key);
                      }}
                      aria-expanded="false"
                      data-focused={isFocused ? 'true' : undefined}
                      className={`flex h-full w-full items-center gap-3 border-b border-neutral-100 px-3.5 py-2.5 text-left transition-colors dark:border-neutral-800/80 ${
                        isFocused
                          ? 'bg-neutral-100/80 ring-1 ring-inset ring-blue-500/60 dark:bg-neutral-900/90 dark:ring-blue-400/60'
                          : 'hover:bg-neutral-50 dark:hover:bg-neutral-900/70'
                      }`}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                        <StackIcon icon={stack.icon} />
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`truncate text-[13.5px] leading-5 ${
                                hasUnread
                                  ? 'font-semibold text-neutral-950 dark:text-white'
                                  : 'font-medium text-neutral-800 dark:text-neutral-200'
                              }`}
                            >
                              {stack.title}
                            </span>
                            {hasUnread && (
                              <span className="shrink-0 rounded-full bg-blue-500/12 px-1.5 py-0 text-[11px] font-semibold leading-4 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400">
                                {stack.unreadCount}
                              </span>
                            )}
                            <span className="shrink-0 text-[11.5px] text-neutral-400 dark:text-neutral-500">
                              {stack.threadCount}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="text-[11.5px] text-neutral-400 dark:text-neutral-500">
                              {formatShortDate(stack.lastDate)}
                            </span>
                            <ChevronIcon expanded={false} />
                          </div>
                        </div>

                        <div className="mt-0.5 truncate text-[12.5px] leading-4 text-neutral-500 dark:text-neutral-400">
                          {previewLine}
                        </div>
                      </div>
                    </button>
                  </div>
                );
              }

              if (row.kind === 'stack-expanded-header') {
                const { stack } = row;
                const hasUnread = stack.unreadCount > 0;

                return (
                  <div key={row.key} style={rowStyle}>
                    <div
                      data-focused={isFocused ? 'true' : undefined}
                      className={`flex h-full w-full items-center justify-between gap-2 border-b border-neutral-200/80 bg-neutral-50/90 px-3 dark:border-neutral-800 dark:bg-neutral-900/80 ${
                        isFocused ? 'ring-1 ring-inset ring-blue-500/60 dark:ring-blue-400/60' : ''
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setFocusedRowKey(row.key);
                          toggleStack(stack.key);
                        }}
                        aria-expanded="true"
                        title={`Collapse ${stack.title} (Esc)`}
                        className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left transition-colors hover:opacity-80"
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white text-neutral-700 shadow-2xs ring-1 ring-neutral-200/80 dark:bg-neutral-800 dark:text-neutral-200 dark:ring-neutral-700">
                          <StackIcon icon={stack.icon} />
                        </span>
                        <span className="truncate text-[13px] font-semibold text-neutral-900 dark:text-neutral-100">
                          {stack.title}
                        </span>
                        <span className="shrink-0 text-[11.5px] text-neutral-400 dark:text-neutral-500">
                          {stack.threadCount}
                        </span>
                        {hasUnread && (
                          <span className="shrink-0 rounded-full bg-blue-500/12 px-1.5 py-0 text-[11px] font-semibold leading-4 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400">
                            {stack.unreadCount}
                          </span>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void markStackRead(stack.key)}
                          disabled={!hasUnread}
                          title={`Mark all in ${stack.title} read`}
                          className="rounded px-2 py-0.5 text-[11.5px] font-medium text-neutral-600 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 disabled:cursor-default disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                        >
                          Mark all read
                        </button>
                        <button
                          type="button"
                          onClick={() => void archiveStack(stack.key)}
                          title={`Archive all in ${stack.title} (E)`}
                          className="rounded px-2 py-0.5 text-[11.5px] font-medium text-neutral-600 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                        >
                          Archive all
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFocusedRowKey(row.key);
                            toggleStack(stack.key);
                          }}
                          aria-label={`Collapse ${stack.title}`}
                          title={`Collapse ${stack.title} (Esc)`}
                          className="rounded p-1 text-neutral-500 transition-colors hover:bg-neutral-200/70 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                        >
                          <ChevronIcon expanded={true} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              if (row.kind === 'stack-thread') {
                return (
                  <div key={row.key} style={rowStyle}>
                    <ThreadRowButton
                      thread={row.thread}
                      isSelected={row.thread.id === selectedThreadId}
                      isFocused={isFocused}
                      isMultiSelected={selectedIdSet.has(row.thread.id)}
                      hasAnyMultiSelect={selectedThreadIds.length > 0}
                      indented
                      onSelect={(id) => {
                        setFocusedRowKey(row.key);
                        void selectThread(id);
                      }}
                      onToggleMultiSelect={(id) => {
                        setFocusedRowKey(row.key);
                        toggleMultiSelect(id);
                      }}
                    />
                  </div>
                );
              }

              return (
                <div key={row.key} style={rowStyle}>
                  <ThreadRowButton
                    thread={row.thread}
                    isSelected={row.thread.id === selectedThreadId}
                    isFocused={isFocused}
                    isMultiSelected={selectedIdSet.has(row.thread.id)}
                    hasAnyMultiSelect={selectedThreadIds.length > 0}
                    bucketLabel={row.bucketLabel}
                    onSelect={(id) => {
                      setFocusedRowKey(row.key);
                      void selectThread(id);
                    }}
                    onToggleMultiSelect={(id) => {
                      setFocusedRowKey(row.key);
                      toggleMultiSelect(id);
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
