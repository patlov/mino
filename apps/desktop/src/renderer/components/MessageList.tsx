import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_FLAG_COLOR,
  FLAG_COLOR_META,
  FLAG_COLORS,
  type FlagColor,
} from '../../shared/flags.js';
import type {
  ComposeMode,
  MailboxFolderView,
  StackGroupItem,
  StackRow,
  ThreadExtraction,
  ThreadListItem,
} from '../../shared/ipc.js';
import { formatSnoozeUntil, getSnoozePresets } from '../lib/snoozePresets.js';
import { type ActiveView, isFolderView, useMailStore } from '../store.js';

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
      count?: number;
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
  folderThreads?: Record<MailboxFolderView, ThreadListItem[]>;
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

type DateSectionKey = 'today' | 'yesterday' | 'this-week' | 'earlier';

const DATE_SECTION_LABELS: Record<DateSectionKey, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  'this-week': 'This week',
  earlier: 'Earlier',
};

function getDateSectionKey(timestampMs: number, now: Date): DateSectionKey {
  if (!timestampMs) return 'earlier';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (timestampMs >= startOfToday) return 'today';
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  if (timestampMs >= startOfYesterday) return 'yesterday';
  const startOfWeek = startOfToday - 7 * 24 * 60 * 60 * 1000;
  if (timestampMs >= startOfWeek) return 'this-week';
  return 'earlier';
}

export function buildInboxDisplayRows({
  activeView,
  searchQuery,
  searchResults,
  personalThreads,
  stackGroups,
  starredThreads,
  folderThreads,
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

  if (isFolderView(activeView)) {
    const list = folderThreads?.[activeView] ?? [];
    return list.map((thread) => ({
      key: `${activeView}:${thread.id}`,
      kind: 'thread' as const,
      thread,
      bucketLabel:
        activeView === 'archive' && thread.bucket !== 'personal'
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

  if (personalThreads.length > 0) {
    const now = new Date();
    const sectionCounts = new Map<DateSectionKey, number>();
    const threadSections = personalThreads.map((thread) => {
      const section = getDateSectionKey(thread.lastDate, now);
      sectionCounts.set(section, (sectionCounts.get(section) ?? 0) + 1);
      return { thread, section };
    });

    let lastSection: DateSectionKey | null = null;
    for (const { thread, section } of threadSections) {
      if (section !== lastSection) {
        rows.push({
          key: `date-divider:${section}`,
          kind: 'divider',
          label: DATE_SECTION_LABELS[section],
          count: sectionCounts.get(section),
        });
        lastSection = section;
      }
      rows.push({
        key: `personal:${thread.id}`,
        kind: 'thread',
        thread,
      });
    }
  }

  if (stackGroups.length > 0) {
    rows.push({
      key: 'stacks-divider',
      kind: 'divider',
      label: 'Stacks',
      count: stackGroups.length,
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
      return 78;
    case 'divider':
      return 34;
    case 'stack-collapsed':
      return 72;
    case 'stack-expanded-header':
      return 42;
    case 'stack-thread':
      return 78;
  }
}

function formatStackSenders(stack: StackGroupItem): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const thread of stack.threads) {
    const label = formatThreadSender(thread).split(',')[0]?.trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(label);
    if (names.length >= 3) break;
  }
  if (names.length > 0) {
    return names.join(', ');
  }
  return stack.latestSender.trim() || stack.latestSubject.trim() || '(No preview)';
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

function InlineExtractionChip({ extraction }: { extraction: ThreadExtraction }) {
  if (extraction.kind === 'otp') {
    const code = extraction.code?.trim();
    if (!code) {
      return null;
    }
    return (
      <span
        aria-hidden="true"
        className="pointer-events-none invisible inline-flex max-w-[175px] shrink-0 items-center truncate rounded-[4px] px-1.5 py-[3px] font-mono text-[10.5px] font-medium leading-none"
      >
        {code} · Copy
      </span>
    );
  }

  if (extraction.kind === 'invoice') {
    return (
      <span
        title={extraction.label}
        className="inline-flex max-w-[175px] shrink-0 items-center truncate rounded-[4px] bg-black/[0.045] px-1.5 py-[3px] tabular-nums text-[10.5px] font-medium leading-none text-neutral-700 ring-1 ring-inset ring-black/[0.07] dark:bg-white/[0.06] dark:text-[#C5C7D0] dark:ring-white/[0.09]"
      >
        {extraction.label}
      </span>
    );
  }

  if (extraction.kind === 'delivery') {
    const isDelivered = extraction.status?.toLowerCase() === 'delivered';
    return (
      <span
        title={extraction.label}
        className={`inline-flex max-w-[175px] shrink-0 items-center truncate rounded-[4px] px-1.5 py-[3px] text-[10.5px] font-medium leading-none ring-1 ring-inset ${
          isDelivered
            ? 'bg-emerald-500/[0.09] text-emerald-700 ring-emerald-500/20 dark:bg-emerald-400/[0.12] dark:text-emerald-300 dark:ring-emerald-400/20'
            : 'bg-sky-500/[0.09] text-sky-700 ring-sky-500/20 dark:bg-sky-400/[0.12] dark:text-sky-300 dark:ring-sky-400/20'
        }`}
      >
        {extraction.label}
      </span>
    );
  }

  return (
    <span
      title={extraction.label}
      className="inline-flex max-w-[175px] shrink-0 items-center truncate rounded-[4px] bg-amber-500/[0.1] px-1.5 py-[3px] text-[10.5px] font-medium leading-none text-amber-800 ring-1 ring-inset ring-amber-500/22 dark:bg-amber-400/[0.12] dark:text-amber-300 dark:ring-amber-400/22"
    >
      {extraction.label}
    </span>
  );
}

interface ThreadRowContentProps {
  thread: ThreadListItem;
  isSelected: boolean;
  isFocused: boolean;
  isMultiSelected: boolean;
  hasAnyMultiSelect: boolean;
  indented?: boolean;
  bucketLabel?: string;
  snoozedUntilLabel?: string;
  onSelect: (threadId: number, event: React.MouseEvent) => void;
  onToggleMultiSelect: (threadId: number, shiftKey: boolean) => void;
  onContextMenu: (thread: ThreadListItem, event: React.MouseEvent) => void;
  onQuickArchive: (threadId: number) => void;
  onQuickStar: (threadId: number, starred: boolean) => void;
  onCopyCode: (code: string) => void;
}

function ThreadRowButton({
  thread,
  isSelected,
  isFocused,
  isMultiSelected,
  hasAnyMultiSelect,
  indented = false,
  bucketLabel,
  snoozedUntilLabel,
  onSelect,
  onToggleMultiSelect,
  onContextMenu,
  onQuickArchive,
  onQuickStar,
  onCopyCode,
}: ThreadRowContentProps) {
  const isUnread = thread.unreadCount > 0;
  const sender = formatThreadSender(thread);
  const otpCode =
    thread.extraction?.kind === 'otp' ? (thread.extraction.code?.trim() ?? null) : null;

  // Pino/Linear selection: flat quiet fill (NO card shadow/ring — only Stacks are elevated cards)
  const cardSurfaceClass = isMultiSelected
    ? 'bg-accent/[0.09] ring-1 ring-accent/30 dark:bg-accent/[0.17] dark:ring-accent/35'
    : isSelected
      ? 'bg-black/[0.06] dark:bg-white/[0.08]'
      : isFocused
        ? 'bg-black/[0.03] ring-1 ring-inset ring-accent/40 dark:bg-white/[0.045] dark:ring-accent/45'
        : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]';

  const showCheckboxAlways = isMultiSelected || hasAnyMultiSelect;

  return (
    <div className={`h-full w-full py-0.5 ${indented ? 'pr-2 pl-5' : 'px-2'}`}>
      <div
        data-focused={isFocused ? 'true' : undefined}
        className={`group relative flex h-full w-full items-stretch rounded-[8px] transition-all duration-100 ${cardSurfaceClass}`}
      >
        {indented && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 -left-2.5 w-px bg-black/[0.08] dark:bg-white/[0.09]"
          />
        )}

        {/* Fixed 28px left gutter keeps every sender name aligned on the exact same vertical axis */}
        <div className="flex w-7 shrink-0 items-start justify-center pt-[13px]">
          <label
            title="Select (X · Shift/⌘-click)"
            className="relative flex h-4 w-4 cursor-pointer items-center justify-center rounded"
          >
            <input
              type="checkbox"
              checked={isMultiSelected}
              onClick={(e) => {
                if (e.shiftKey) {
                  e.preventDefault();
                  onToggleMultiSelect(thread.id, true);
                }
              }}
              onChange={() => onToggleMultiSelect(thread.id, false)}
              onContextMenu={(e) => onContextMenu(thread, e)}
              aria-label={`Select conversation: ${thread.subject || '(No subject)'}`}
              className="peer sr-only"
            />
            {!showCheckboxAlways && isUnread && (
              <span className="h-[6px] w-[6px] rounded-full bg-[#5E6AD2] group-hover:hidden group-focus-within:hidden dark:bg-[#717CE6]" />
            )}
            <span
              className={`flex h-3.5 w-3.5 items-center justify-center rounded-[4px] border transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-[#5E6AD2] ${
                isMultiSelected
                  ? 'border-[#5E6AD2] bg-[#5E6AD2] text-white dark:border-[#717CE6] dark:bg-[#717CE6]'
                  : showCheckboxAlways
                    ? 'border-black/20 bg-white hover:border-black/35 dark:border-white/20 dark:bg-[#141518] dark:hover:border-white/35'
                    : 'hidden border-black/20 bg-white group-hover:flex group-focus-within:flex hover:border-black/35 dark:border-white/20 dark:bg-[#141518] dark:hover:border-white/35'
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
          onClick={(e) => onSelect(thread.id, e)}
          onContextMenu={(e) => onContextMenu(thread, e)}
          aria-current={isSelected ? 'true' : undefined}
          className="flex min-w-0 flex-1 items-start py-2 pr-3 text-left outline-none"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                {showCheckboxAlways && isUnread && (
                  <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-[#5E6AD2] dark:bg-[#717CE6]" />
                )}
                <span
                  className={`truncate text-[13px] leading-[18px] tracking-[-0.011em] ${
                    isUnread
                      ? 'font-semibold text-neutral-950 dark:text-[#F4F5F8]'
                      : 'font-medium text-neutral-800 dark:text-[#D5D7DE]'
                  }`}
                >
                  {sender}
                </span>
                {thread.messageCount > 1 && (
                  <span className="shrink-0 tabular-nums rounded bg-black/[0.055] px-1 text-[10.5px] font-medium leading-[15px] text-neutral-600 dark:bg-white/[0.08] dark:text-[#9A9CA5]">
                    {thread.messageCount}
                  </span>
                )}
                {bucketLabel && (
                  <span className="shrink-0 rounded bg-black/[0.055] px-1.5 text-[10px] font-medium leading-[15px] text-neutral-600 dark:bg-white/[0.08] dark:text-[#9A9CA5]">
                    {bucketLabel}
                  </span>
                )}
                {snoozedUntilLabel && (
                  <span
                    data-testid="snooze-until-badge"
                    title={`Snoozed until ${snoozedUntilLabel}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/[0.11] px-1.5 text-[10px] font-medium leading-[15px] text-amber-800 ring-1 ring-inset ring-amber-500/20 dark:bg-amber-400/[0.14] dark:text-amber-300 dark:ring-amber-400/25"
                  >
                    {snoozedUntilLabel}
                  </span>
                )}
              </div>

              <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-[11px] text-neutral-500 group-hover:hidden group-focus-within:hidden dark:text-[#8E9099]">
                {thread.hasAttachments && <PaperclipIcon />}
                {thread.isStarred &&
                  (() => {
                    const color = thread.flagColor ?? DEFAULT_FLAG_COLOR;
                    const meta = FLAG_COLOR_META[color];
                    return (
                      <span
                        role="img"
                        aria-label={`Flagged (${meta.label})`}
                        title={`Flagged (${meta.label})`}
                        style={{ color: meta.dotHex }}
                        className="inline-flex items-center"
                      >
                        <svg
                          aria-hidden="true"
                          className="h-3 w-3"
                          viewBox="0 0 16 16"
                          fill="currentColor"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M3.5 13.75V2.75" />
                          <path d="M3.5 3.25h8.25l-1.5 2.75 1.5 2.75H3.5" />
                        </svg>
                      </span>
                    );
                  })()}
                <span>{formatShortDate(thread.lastDate)}</span>
              </span>
            </div>

            <div
              className={`mt-0.5 truncate text-[12.5px] leading-[17px] tracking-[-0.008em] ${
                isUnread
                  ? 'font-medium text-neutral-900 dark:text-[#EDEDEF]'
                  : 'text-neutral-700 dark:text-[#C5C7D0]'
              }`}
            >
              {thread.subject || '(No subject)'}
            </div>

            <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[12px] leading-[17px] text-neutral-500 dark:text-[#8E9099]">
                {thread.snippet || '\u00A0'}
              </span>
              {thread.extraction && <InlineExtractionChip extraction={thread.extraction} />}
            </div>
          </div>
        </button>

        {otpCode && (
          <button
            type="button"
            title={`Copy code ${otpCode}`}
            onClick={(e) => {
              e.stopPropagation();
              onCopyCode(otpCode);
            }}
            className="absolute top-[47px] right-3 z-10 inline-flex max-w-[175px] shrink-0 cursor-pointer items-center truncate rounded-[4px] bg-[#5E6AD2]/10 px-1.5 py-[3px] font-mono text-[10.5px] font-medium leading-none text-[#4752B8] ring-1 ring-inset ring-[#5E6AD2]/20 transition-colors hover:bg-[#5E6AD2]/18 dark:bg-[#717CE6]/16 dark:text-[#A9B1FA] dark:ring-[#717CE6]/30 dark:hover:bg-[#717CE6]/25"
          >
            {otpCode} · Copy
          </button>
        )}

        {/* Quiet Linear hover & focus-within quick-actions */}
        <div className="pointer-events-none absolute top-1.5 right-2 hidden items-center gap-0.5 rounded-[6px] bg-white/95 p-0.5 shadow-xs ring-1 ring-black/[0.07] group-hover:pointer-events-auto group-hover:flex group-focus-within:pointer-events-auto group-focus-within:flex dark:bg-[#23252B]/95 dark:ring-white/[0.1]">
          <button
            type="button"
            title="Archive (E)"
            aria-label="Archive conversation"
            onClick={(e) => {
              e.stopPropagation();
              onQuickArchive(thread.id);
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-neutral-500 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2" y="2.75" width="12" height="3" rx="0.75" />
              <path d="M3.25 5.75v6.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1v-6.5" />
              <path d="M6.5 8.75h3" />
            </svg>
          </button>
          <button
            type="button"
            title={thread.isStarred ? 'Remove flag (S)' : 'Flag (S)'}
            aria-label={thread.isStarred ? 'Remove flag' : 'Flag conversation'}
            onClick={(e) => {
              e.stopPropagation();
              onQuickStar(thread.id, !thread.isStarred);
            }}
            style={
              thread.isStarred
                ? { color: FLAG_COLOR_META[thread.flagColor ?? DEFAULT_FLAG_COLOR].dotHex }
                : undefined
            }
            className={`flex h-6 w-6 items-center justify-center rounded-[4px] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ${
              thread.isStarred
                ? ''
                : 'text-neutral-500 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-white'
            }`}
          >
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5"
              viewBox="0 0 16 16"
              fill={thread.isStarred ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3.5 13.75V2.75" />
              <path d="M3.5 3.25h8.25l-1.5 2.75 1.5 2.75H3.5" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface MessageListProps {
  width?: number;
}

export function MessageList({ width = 390 }: MessageListProps) {
  const accounts = useMailStore((s) => s.accounts);
  const stacksMeta = useMailStore((s) => s.stacksMeta);
  const personalThreads = useMailStore((s) => s.personalThreads);
  const stackGroups = useMailStore((s) => s.stackGroups);
  const starredThreads = useMailStore((s) => s.starredThreads);
  const folderThreads = useMailStore((s) => s.folderThreads);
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
  const collapseStack = useMailStore((s) => s.collapseStack);
  const toggleMultiSelect = useMailStore((s) => s.toggleMultiSelect);
  const setMultiSelectedThreads = useMailStore((s) => s.setMultiSelectedThreads);
  const clearMultiSelect = useMailStore((s) => s.clearMultiSelect);
  const archiveThreads = useMailStore((s) => s.archiveThreads);
  const starThreads = useMailStore((s) => s.starThreads);
  const markThreadsRead = useMailStore((s) => s.markThreadsRead);
  const trashThreads = useMailStore((s) => s.trashThreads);
  const markThreadsSpam = useMailStore((s) => s.markThreadsSpam);
  const restoreThreadsToInbox = useMailStore((s) => s.restoreThreadsToInbox);
  const snoozeThreads = useMailStore((s) => s.snoozeThreads);
  const unsnoozeThreads = useMailStore((s) => s.unsnoozeThreads);
  const emptyFolder = useMailStore((s) => s.emptyFolder);
  const moveSenderToBucket = useMailStore((s) => s.moveSenderToBucket);
  const openReplyComposer = useMailStore((s) => s.openReplyComposer);
  const archiveStack = useMailStore((s) => s.archiveStack);
  const markStackRead = useMailStore((s) => s.markStackRead);
  const setSearchQuery = useMailStore((s) => s.setSearchQuery);
  const runRemoteSearch = useMailStore((s) => s.runRemoteSearch);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const showToast = useMailStore((s) => s.showToast);

  const handleCopyCode = (code: string) => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    showToast(`Copied code ${code}`, undefined, false);
  };

  const parentRef = useRef<HTMLDivElement>(null);
  const selectionAnchorIdRef = useRef<number | null>(null);
  const batchMoveMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [showBatchMoveMenu, setShowBatchMoveMenu] = useState(false);
  const [confirmingEmptyView, setConfirmingEmptyView] = useState<'trash' | 'spam' | null>(null);
  const [flagColorFilter, setFlagColorFilter] = useState<FlagColor | 'all'>('all');
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    thread: ThreadListItem;
  } | null>(null);

  useEffect(() => {
    if (confirmingEmptyView !== null && confirmingEmptyView !== activeView) {
      setConfirmingEmptyView(null);
    }
    if (activeView !== 'starred' && flagColorFilter !== 'all') {
      setFlagColorFilter('all');
    }
  }, [activeView, confirmingEmptyView, flagColorFilter]);

  const flagColorCounts = useMemo(() => {
    const counts: Partial<Record<FlagColor, number>> = {};
    for (const thread of starredThreads) {
      const color = thread.flagColor ?? DEFAULT_FLAG_COLOR;
      counts[color] = (counts[color] ?? 0) + 1;
    }
    return counts;
  }, [starredThreads]);

  const filteredStarredThreads = useMemo(
    () =>
      flagColorFilter === 'all'
        ? starredThreads
        : starredThreads.filter((t) => (t.flagColor ?? DEFAULT_FLAG_COLOR) === flagColorFilter),
    [starredThreads, flagColorFilter],
  );

  const displayRows = useMemo<DisplayRow[]>(
    () =>
      buildInboxDisplayRows({
        activeView,
        searchQuery,
        searchResults,
        personalThreads,
        stackGroups,
        starredThreads: filteredStarredThreads,
        folderThreads,
        expandedStackKey,
        stacksMeta,
      }),
    [
      activeView,
      searchQuery,
      searchResults,
      personalThreads,
      stackGroups,
      filteredStarredThreads,
      folderThreads,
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
    for (const list of Object.values(folderThreads)) {
      for (const thread of list) {
        byId.set(thread.id, thread);
      }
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
  }, [
    selectedThreadIds,
    personalThreads,
    stackGroups,
    starredThreads,
    folderThreads,
    searchResults,
  ]);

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

  const getNextFocusKeyAfter = (removedKey: string): string | null => {
    const navigable = displayRows.filter((r) => r.kind !== 'divider');
    const idx = navigable.findIndex((r) => r.key === removedKey);
    if (idx < 0) return focusedRowKey;
    return navigable[idx + 1]?.key ?? navigable[idx - 1]?.key ?? null;
  };

  const handleQuickArchiveThread = (rowKey: string, threadId: number) => {
    if (focusedRowKey === rowKey) {
      setFocusedRowKey(getNextFocusKeyAfter(rowKey));
    }
    void archiveThreads([threadId]);
  };

  const handleQuickArchiveStack = (rowKey: string, stackKey: string) => {
    if (focusedRowKey === rowKey) {
      setFocusedRowKey(getNextFocusKeyAfter(rowKey));
    }
    void archiveStack(stackKey);
  };

  useEffect(() => {
    if (!contextMenu && !showBatchMoveMenu) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (contextMenuRef.current && target && contextMenuRef.current.contains(target)) {
        return;
      }
      if (batchMoveMenuRef.current && target && batchMoveMenuRef.current.contains(target)) {
        return;
      }
      setContextMenu(null);
      setShowBatchMoveMenu(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setShowBatchMoveMenu(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu, showBatchMoveMenu]);

  useEffect(() => {
    if (selectedThreadIds.length === 0) {
      setShowBatchMoveMenu(false);
    }
  }, [selectedThreadIds.length]);

  const threadById = useMemo(() => {
    const byId = new Map<number, ThreadListItem>();
    for (const t of personalThreads) byId.set(t.id, t);
    for (const g of stackGroups) {
      for (const t of g.threads) byId.set(t.id, t);
    }
    for (const t of starredThreads) byId.set(t.id, t);
    for (const list of Object.values(folderThreads)) {
      for (const t of list) byId.set(t.id, t);
    }
    for (const t of searchResults) byId.set(t.id, t);
    return byId;
  }, [personalThreads, stackGroups, starredThreads, folderThreads, searchResults]);

  const visibleThreadIds = useMemo(
    () =>
      displayRows
        .map((r) => getRowThread(r))
        .filter((t): t is ThreadListItem => t !== null)
        .map((t) => t.id),
    [displayRows],
  );

  const personalUnreadCount = useMemo(
    () => personalThreads.filter((t) => t.unreadCount > 0).length,
    [personalThreads],
  );

  const moveTargetStacks = useMemo(() => {
    const targets: Array<{ key: string; title: string }> = [{ key: 'personal', title: 'Personal' }];
    const seen = new Set<string>(['personal']);
    for (const stack of stacksMeta) {
      if (!seen.has(stack.key)) {
        seen.add(stack.key);
        targets.push({ key: stack.key, title: stack.title });
      }
    }
    for (const group of stackGroups) {
      if (!seen.has(group.key)) {
        seen.add(group.key);
        targets.push({ key: group.key, title: group.title });
      }
    }
    return targets;
  }, [stacksMeta, stackGroups]);

  const selectRangeTo = (targetThreadId: number) => {
    const anchorId =
      selectionAnchorIdRef.current ??
      selectedThreadIds[selectedThreadIds.length - 1] ??
      selectedThreadId;
    if (anchorId === null) {
      selectionAnchorIdRef.current = targetThreadId;
      setMultiSelectedThreads([targetThreadId]);
      return;
    }
    const anchorIdx = visibleThreadIds.indexOf(anchorId);
    const targetIdx = visibleThreadIds.indexOf(targetThreadId);
    if (anchorIdx < 0 || targetIdx < 0) {
      selectionAnchorIdRef.current = targetThreadId;
      toggleMultiSelect(targetThreadId);
      return;
    }
    const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
    const rangeIds = visibleThreadIds.slice(start, end + 1);
    setMultiSelectedThreads(rangeIds);
  };

  const handleThreadClick = (rowKey: string, threadId: number, event: React.MouseEvent) => {
    setFocusedRowKey(rowKey);
    if (event.shiftKey) {
      event.preventDefault();
      selectRangeTo(threadId);
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      if (
        selectedThreadIds.length === 0 &&
        selectedThreadId !== null &&
        selectedThreadId !== threadId
      ) {
        setMultiSelectedThreads([selectedThreadId, threadId]);
      } else {
        toggleMultiSelect(threadId);
      }
      selectionAnchorIdRef.current = threadId;
      return;
    }
    selectionAnchorIdRef.current = threadId;
    if (selectedThreadIds.length > 0) {
      clearMultiSelect();
    }
    void selectThread(threadId);
  };

  const handleCheckboxToggle = (rowKey: string, threadId: number, shiftKey: boolean) => {
    setFocusedRowKey(rowKey);
    if (shiftKey) {
      selectRangeTo(threadId);
      return;
    }
    selectionAnchorIdRef.current = threadId;
    toggleMultiSelect(threadId);
  };

  const handleThreadContextMenu = (
    rowKey: string,
    thread: ThreadListItem,
    event: React.MouseEvent,
  ) => {
    event.preventDefault();
    setFocusedRowKey(rowKey);
    setShowBatchMoveMenu(false);
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      thread,
    });
  };

  const handleMoveThreadsToBucket = async (threadIds: number[], bucket: string) => {
    const senderAddrs = new Set<string>();
    for (const id of threadIds) {
      const t = threadById.get(id);
      const addr = t?.fromAddr.trim().toLowerCase();
      if (addr) senderAddrs.add(addr);
    }
    for (const addr of senderAddrs) {
      await moveSenderToBucket({ matchKind: 'address', matchValue: addr, bucket });
    }
    clearMultiSelect();
    setShowBatchMoveMenu(false);
    setContextMenu(null);
  };

  const handleContextReply = async (threadId: number, mode: Exclude<ComposeMode, 'new'>) => {
    setContextMenu(null);
    await selectThread(threadId);
    const detail = await window.mail.getThreadDetail(threadId);
    const latestMsg = detail?.messages[detail.messages.length - 1];
    if (latestMsg) {
      await openReplyComposer(latestMsg.id, mode);
    }
  };

  const contextTargetIds = contextMenu
    ? selectedIdSet.has(contextMenu.thread.id) && selectedThreadIds.length > 1
      ? selectedThreadIds
      : [contextMenu.thread.id]
    : [];
  const contextTargetThreads = contextTargetIds
    .map((id) => threadById.get(id))
    .filter((t): t is ThreadListItem => t !== undefined);
  const contextHasUnread = contextTargetThreads.some((t) => t.unreadCount > 0);
  const contextAllStarred =
    contextTargetThreads.length > 0 && contextTargetThreads.every((t) => t.isStarred);
  const contextCount = contextTargetIds.length;

  return (
    <aside
      style={{ width }}
      className="relative flex shrink-0 flex-col border-r border-hairline bg-chrome select-none"
    >
      {selectedThreadIds.length > 0 && (
        <div
          role="toolbar"
          aria-label="Batch actions"
          className="relative flex shrink-0 items-center justify-between gap-1.5 border-b border-[#5E6AD2]/20 bg-[#5E6AD2]/[0.08] px-2.5 py-1.5 text-[11.5px] dark:border-[#717CE6]/25 dark:bg-[#717CE6]/[0.14]"
        >
          <span className="shrink-0 tabular-nums font-semibold text-[#4752B8] dark:text-[#A9B1FA]">
            {selectedThreadIds.length} selected
          </span>
          <div className="flex items-center gap-0.5">
            {activeView === 'spam' ? (
              <button
                type="button"
                onClick={() => void restoreThreadsToInbox(selectedThreadIds)}
                title="Not junk — move to Inbox"
                className="rounded-[5px] px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#E4E5E9] dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                Not junk
              </button>
            ) : activeView === 'snoozed' ? (
              <button
                type="button"
                onClick={() => void unsnoozeThreads(selectedThreadIds)}
                title="Unsnooze selected to Inbox"
                className="rounded-[5px] px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#E4E5E9] dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                Unsnooze
              </button>
            ) : activeView === 'trash' || activeView === 'archive' ? (
              <button
                type="button"
                onClick={() => void restoreThreadsToInbox(selectedThreadIds)}
                title="Restore selected to Inbox"
                className="rounded-[5px] px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#E4E5E9] dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                Restore
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void archiveThreads(selectedThreadIds)}
                title="Archive selected (E)"
                className="rounded-[5px] px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#E4E5E9] dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                Archive
              </button>
            )}
            <button
              type="button"
              onClick={() => void markThreadsRead(selectedThreadIds, batchSelectionMeta.hasUnread)}
              title="Toggle read status (U)"
              className="rounded-[5px] px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#E4E5E9] dark:hover:bg-white/[0.09] dark:hover:text-white"
            >
              {batchSelectionMeta.hasUnread ? 'Read' : 'Unread'}
            </button>
            {activeView !== 'trash' && activeView !== 'spam' && (
              <div ref={batchMoveMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={showBatchMoveMenu}
                  onClick={() => setShowBatchMoveMenu((prev) => !prev)}
                  title="Move selected senders to another stack"
                  className="rounded-[5px] px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#E4E5E9] dark:hover:bg-white/[0.09] dark:hover:text-white"
                >
                  Move ▾
                </button>
                {showBatchMoveMenu && (
                  <div
                    role="menu"
                    aria-label="Move selected threads to stack"
                    className="absolute top-full right-0 z-40 mt-1 w-44 rounded-lg bg-white p-1 shadow-lg ring-1 ring-black/[0.08] dark:bg-[#1E2026] dark:ring-white/[0.12]"
                  >
                    {moveTargetStacks.map((target) => (
                      <button
                        key={target.key}
                        type="button"
                        role="menuitem"
                        onClick={() =>
                          void handleMoveThreadsToBucket(selectedThreadIds, target.key)
                        }
                        className="flex w-full items-center rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-[#D5D7DE] dark:hover:bg-white/[0.08] dark:hover:text-white"
                      >
                        {target.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {activeView !== 'trash' && (
              <button
                type="button"
                onClick={() => void trashThreads(selectedThreadIds)}
                title="Delete selected (#)"
                className="rounded-[5px] px-1.5 py-0.5 font-medium text-red-600 transition-colors hover:bg-red-500/10 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-500/15 dark:hover:text-red-300"
              >
                Delete
              </button>
            )}
            <button
              type="button"
              onClick={clearMultiSelect}
              title="Clear selection (Esc)"
              className="ml-0.5 rounded-[5px] px-1 py-0.5 font-medium text-neutral-500 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.09] dark:hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {isFolderView(activeView) && (
        <div
          data-testid={`folder-banner-${activeView}`}
          className="flex shrink-0 flex-col gap-2 border-b border-black/[0.065] px-3.5 py-2 dark:border-white/[0.07]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-semibold text-neutral-900 dark:text-[#EDEDEF]">
                  {activeView === 'sent'
                    ? 'Sent'
                    : activeView === 'archive'
                      ? 'Archive'
                      : activeView === 'snoozed'
                        ? 'Snoozed'
                        : activeView === 'spam'
                          ? 'Junk'
                          : 'Trash'}
                </span>
                <span className="tabular-nums text-[11px] text-neutral-400 dark:text-[#7E818B]">
                  {folderThreads[activeView].length}
                </span>
              </div>
              {(activeView === 'spam' || activeView === 'trash' || activeView === 'snoozed') && (
                <p className="mt-0.5 truncate text-[11px] text-neutral-500 dark:text-[#8E9099]">
                  {activeView === 'spam'
                    ? 'Remote images stay blocked · excluded from Inbox & Search'
                    : activeView === 'snoozed'
                      ? 'Returns to Inbox automatically when due'
                      : 'Deleted mail · restore any conversation back to Inbox'}
                </p>
              )}
            </div>
            {(activeView === 'trash' || activeView === 'spam') &&
              folderThreads[activeView].length > 0 &&
              confirmingEmptyView !== activeView && (
                <button
                  type="button"
                  data-testid="empty-folder-btn"
                  onClick={() => setConfirmingEmptyView(activeView)}
                  className="shrink-0 rounded-[5px] px-2 py-1 text-[11.5px] font-medium text-red-600 transition-colors hover:bg-red-500/10 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-500/15 dark:hover:text-red-300"
                >
                  {activeView === 'trash' ? 'Empty Trash' : 'Empty Junk'}
                </button>
              )}
          </div>
          {(activeView === 'trash' || activeView === 'spam') &&
            folderThreads[activeView].length > 0 &&
            confirmingEmptyView === activeView && (
              <div className="flex items-center justify-between gap-2 rounded-[6px] bg-red-500/[0.08] px-2.5 py-1.5 ring-1 ring-red-500/20 dark:bg-red-500/[0.12] dark:ring-red-500/25">
                <span className="tabular-nums text-[11.5px] font-medium text-red-600 dark:text-red-300">
                  Delete {folderThreads[activeView].length} permanently?
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmingEmptyView(null)}
                    className="rounded-[5px] px-2 py-0.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:text-[#B4B6C0] dark:hover:bg-white/[0.08] dark:hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="empty-folder-confirm"
                    onClick={() => {
                      const targetFolder = activeView;
                      setConfirmingEmptyView(null);
                      void emptyFolder(targetFolder);
                    }}
                    className="rounded-[5px] bg-red-600 px-2.5 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-400"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
        </div>
      )}

      {activeView === 'starred' && (
        <div
          data-testid="flagged-filter-bar"
          className="flex shrink-0 flex-col gap-1.5 border-b border-black/[0.065] px-3 py-2 dark:border-white/[0.07]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold tracking-[-0.01em] text-neutral-900 dark:text-[#EDEDEF]">
              Flagged
            </span>
            <span className="tabular-nums text-[11px] text-neutral-400 dark:text-[#6B6E78]">
              {filteredStarredThreads.length}
            </span>
          </div>
          {starredThreads.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="flagged-filter-all"
                onClick={() => setFlagColorFilter('all')}
                className={`inline-flex h-5 items-center rounded-[5px] px-1.5 text-[10.5px] font-medium transition-colors ${
                  flagColorFilter === 'all'
                    ? 'bg-black/[0.08] text-neutral-900 dark:bg-white/[0.12] dark:text-white'
                    : 'text-neutral-500 hover:bg-black/[0.045] hover:text-neutral-800 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#E4E5E9]'
                }`}
              >
                All
              </button>
              {FLAG_COLORS.filter(
                (c) => (flagColorCounts[c] ?? 0) > 0 || flagColorFilter === c,
              ).map((color) => {
                const meta = FLAG_COLOR_META[color];
                const count = flagColorCounts[color] ?? 0;
                const active = flagColorFilter === color;
                return (
                  <button
                    key={color}
                    type="button"
                    data-testid={`flagged-filter-${color}`}
                    onClick={() => setFlagColorFilter(active ? 'all' : color)}
                    title={`Filter ${meta.label} flags`}
                    className={`inline-flex h-5 items-center gap-1 rounded-[5px] px-1.5 text-[10.5px] font-medium tabular-nums transition-colors ${
                      active
                        ? 'bg-black/[0.08] text-neutral-900 dark:bg-white/[0.12] dark:text-white'
                        : 'text-neutral-500 hover:bg-black/[0.045] hover:text-neutral-800 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#E4E5E9]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: meta.dotHex }}
                    />
                    <span>{meta.label}</span>
                    <span className="opacity-65">{count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeView === 'search' && (
        <div className="shrink-0 border-b border-black/[0.065] px-2.5 py-2.5 dark:border-white/[0.07]">
          <div className="relative flex items-center">
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-neutral-400 dark:text-[#6B6E78]"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="7.25" cy="7.25" r="4.5" />
              <path d="m10.75 10.75 3 3" />
            </svg>
            <input
              type="search"
              data-search-input="true"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search mail… (from:, subject:, has:attachment, in:receipts)"
              aria-label="Search threads"
              className="h-8 w-full rounded-[7px] bg-white pr-2.5 pl-8 text-[12.5px] text-neutral-900 shadow-[0_1px_1.5px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.08] placeholder:text-neutral-400 outline-none transition-all focus:ring-[#5E6AD2]/60 dark:bg-[#17181C] dark:text-[#EDEDEF] dark:shadow-none dark:ring-white/[0.09] dark:placeholder:text-[#63666F] dark:focus:ring-[#717CE6]/70"
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1">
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
                className="rounded-[5px] bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-500 ring-1 ring-black/[0.06] transition-colors hover:text-neutral-900 hover:ring-black/[0.14] dark:bg-white/[0.04] dark:text-[#8E9099] dark:ring-white/[0.07] dark:hover:bg-white/[0.08] dark:hover:text-[#EDEDEF]"
              >
                {op}
              </button>
            ))}
          </div>
          {searchQuery.trim() && (
            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-neutral-500 dark:text-[#8E9099]">
              <span className="tabular-nums">
                {searchLoading
                  ? 'Searching…'
                  : `${searchResults.length} local match${searchResults.length === 1 ? '' : 'es'}`}
              </span>
              <button
                type="button"
                disabled={remoteSearchLoading}
                onClick={() => void runRemoteSearch()}
                className="font-medium text-[#5E6AD2] transition-colors hover:text-[#4752B8] disabled:opacity-50 dark:text-[#8B95F6] dark:hover:text-[#A9B1FA]"
              >
                {remoteSearchLoading ? 'Searching server…' : 'Search older mail on server'}
              </button>
            </div>
          )}
          {remoteSearchStatus && (
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#8E9099]">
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
              ? flagColorFilter === 'all'
                ? 'No flagged conversations'
                : `No ${FLAG_COLOR_META[flagColorFilter].label.toLowerCase()} flagged conversations`
              : activeView === 'sent'
                ? 'No sent conversations'
                : activeView === 'archive'
                  ? 'Archive is empty'
                  : activeView === 'snoozed'
                    ? 'No snoozed conversations'
                    : activeView === 'spam'
                      ? 'Junk is empty'
                      : activeView === 'trash'
                        ? 'Trash is empty'
                        : activeView === 'search' && searchQuery.trim()
                          ? searchLoading
                            ? 'Searching…'
                            : 'No local matches'
                          : 'Your inbox is empty'}
          </p>
          <p className="mt-1 text-[13px] text-neutral-500 dark:text-neutral-400">
            {activeView === 'search' && searchQuery.trim()
              ? 'Try another keyword, operator, or search mail older than your local sync window.'
              : activeView === 'snoozed'
                ? "Snooze a thread to hide it until you're ready to deal with it."
                : activeView === 'spam'
                  ? 'Messages marked as junk or synced from your provider’s spam folder appear here.'
                  : activeView === 'trash'
                    ? 'Deleted conversations appear here so you can review or restore them.'
                    : activeView === 'sent'
                      ? 'Messages you send will appear here.'
                      : activeView === 'archive'
                        ? 'Archived conversations are tucked away here out of your inbox.'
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
                    className="flex items-center justify-between px-4 pt-2"
                  >
                    <span className="text-[11px] font-medium tracking-[0.02em] text-neutral-400 dark:text-[#6B6E78]">
                      {row.label}
                    </span>
                    {typeof row.count === 'number' && (
                      <span className="tabular-nums text-[10.5px] text-neutral-400/80 dark:text-[#575A64]">
                        {row.count}
                      </span>
                    )}
                  </div>
                );
              }

              if (row.kind === 'stack-collapsed') {
                const { stack } = row;
                const hasUnread = stack.unreadCount > 0;
                const senderSummary = formatStackSenders(stack);

                return (
                  <div key={row.key} style={rowStyle} className="px-2 py-1">
                    <div className="group relative h-full w-full pb-1">
                      {/* Distinct Pino peeking stacked card edge underneath (visible in light & dark) */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-2.5 bottom-0 h-2.5 rounded-b-[7px] bg-white/70 ring-1 ring-black/[0.07] dark:bg-[#191B20] dark:ring-white/[0.1]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setFocusedRowKey(row.key);
                          toggleStack(stack.key);
                        }}
                        aria-expanded="false"
                        data-focused={isFocused ? 'true' : undefined}
                        className={`relative z-10 flex h-full w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-all duration-100 ${
                          isFocused
                            ? 'bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-accent/45 dark:bg-[#1E2026] dark:ring-accent/55'
                            : 'bg-white shadow-[0_1px_2px_rgba(0,0,0,0.045)] ring-1 ring-black/[0.07] hover:ring-black/[0.12] dark:bg-[#18191E] dark:shadow-none dark:ring-white/[0.09] dark:hover:bg-[#1E2026] dark:hover:ring-white/[0.14]'
                        }`}
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] bg-[#F3F4F6] text-neutral-600 dark:bg-white/[0.07] dark:text-[#C5C7D0]">
                          <StackIcon icon={stack.icon} />
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`truncate text-[13px] leading-[18px] tracking-[-0.011em] ${
                                  hasUnread
                                    ? 'font-semibold text-neutral-950 dark:text-[#F4F5F8]'
                                    : 'font-medium text-neutral-800 dark:text-[#D5D7DE]'
                                }`}
                              >
                                {stack.title}
                              </span>
                              {hasUnread ? (
                                <span
                                  title={`${stack.unreadCount} unread of ${stack.threadCount}`}
                                  className="shrink-0 tabular-nums rounded-full bg-accent/12 px-1.5 text-[10.5px] font-semibold leading-[16px] text-accent dark:bg-accent/20 dark:text-[#A5AEFF]"
                                >
                                  {stack.unreadCount}
                                </span>
                              ) : (
                                <span className="shrink-0 tabular-nums text-[11px] text-neutral-500 dark:text-[#8E9099]">
                                  {stack.threadCount}
                                </span>
                              )}
                            </div>

                            <span className="shrink-0 tabular-nums text-[11px] text-neutral-500 group-hover:hidden group-focus-within:hidden dark:text-[#8E9099]">
                              {formatShortDate(stack.lastDate)}
                            </span>
                          </div>

                          <div className="mt-0.5 truncate text-[12px] leading-[16px] text-neutral-500 dark:text-[#8E9099]">
                            {senderSummary}
                          </div>
                        </div>
                      </button>

                      {/* Quiet hover/focus Archive pill (no chevron swap trap) */}
                      <div className="pointer-events-none absolute top-2 right-2 z-20 hidden items-center gap-1 group-hover:pointer-events-auto group-hover:flex group-focus-within:pointer-events-auto group-focus-within:flex">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleQuickArchiveStack(row.key, stack.key);
                          }}
                          title={`Archive all ${stack.threadCount} in ${stack.title} (E)`}
                          className="inline-flex items-center gap-1 rounded-[5px] bg-chrome px-2 py-0.5 text-[11px] font-medium text-neutral-700 ring-1 ring-black/[0.09] transition-colors hover:bg-neutral-200/80 hover:text-neutral-950 dark:bg-[#25272F] dark:text-[#D5D7DE] dark:ring-white/[0.12] dark:hover:bg-white/[0.14] dark:hover:text-white"
                        >
                          Archive all
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              if (row.kind === 'stack-expanded-header') {
                const { stack } = row;
                const hasUnread = stack.unreadCount > 0;

                return (
                  <div key={row.key} style={rowStyle} className="px-2 pt-1.5 pb-0.5">
                    <div
                      data-focused={isFocused ? 'true' : undefined}
                      className={`flex h-full w-full items-center justify-between gap-2 rounded-[8px] bg-black/[0.04] px-2.5 dark:bg-white/[0.045] ${
                        isFocused ? 'ring-1 ring-[#5E6AD2]/45 dark:ring-[#717CE6]/55' : ''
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
                        className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left transition-colors hover:opacity-85"
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] bg-white text-neutral-700 shadow-2xs ring-1 ring-black/[0.07] dark:bg-[#23252B] dark:text-[#D5D7DE] dark:ring-white/[0.08]">
                          <StackIcon icon={stack.icon} />
                        </span>
                        <span className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-neutral-900 dark:text-[#EDEDEF]">
                          {stack.title}
                        </span>
                        <span className="shrink-0 tabular-nums text-[11px] text-neutral-400 dark:text-[#6B6E78]">
                          {stack.threadCount}
                        </span>
                        {hasUnread && (
                          <span className="shrink-0 tabular-nums rounded-full bg-[#5E6AD2]/12 px-1.5 text-[10px] font-semibold leading-[15px] text-[#5E6AD2] dark:bg-[#717CE6]/20 dark:text-[#9CA5FA]">
                            {stack.unreadCount} unread
                          </span>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => void markStackRead(stack.key)}
                          disabled={!hasUnread}
                          title={`Mark all in ${stack.title} read`}
                          className="rounded-[5px] px-2 py-0.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 disabled:cursor-default disabled:opacity-35 dark:text-[#9A9CA5] dark:hover:bg-white/[0.08] dark:hover:text-white"
                        >
                          Mark read
                        </button>
                        <button
                          type="button"
                          onClick={() => void archiveStack(stack.key)}
                          title={`Archive all in ${stack.title} (E)`}
                          className="rounded-[5px] px-2 py-0.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-[#9A9CA5] dark:hover:bg-white/[0.08] dark:hover:text-white"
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
                          className="rounded-[5px] p-1 text-neutral-500 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.08] dark:hover:text-white"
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
                      onSelect={(id, ev) => handleThreadClick(row.key, id, ev)}
                      onToggleMultiSelect={(id, shiftKey) =>
                        handleCheckboxToggle(row.key, id, shiftKey)
                      }
                      onContextMenu={(thread, ev) => handleThreadContextMenu(row.key, thread, ev)}
                      onQuickArchive={(id) => handleQuickArchiveThread(row.key, id)}
                      onQuickStar={(id, starred) => void starThreads([id], starred)}
                      onCopyCode={handleCopyCode}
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
                    snoozedUntilLabel={
                      activeView === 'snoozed' && row.thread.snoozedUntil
                        ? formatSnoozeUntil(row.thread.snoozedUntil)
                        : undefined
                    }
                    onSelect={(id, ev) => handleThreadClick(row.key, id, ev)}
                    onToggleMultiSelect={(id, shiftKey) =>
                      handleCheckboxToggle(row.key, id, shiftKey)
                    }
                    onContextMenu={(thread, ev) => handleThreadContextMenu(row.key, thread, ev)}
                    onQuickArchive={(id) => handleQuickArchiveThread(row.key, id)}
                    onQuickStar={(id, starred) => void starThreads([id], starred)}
                    onCopyCode={handleCopyCode}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Unified Stacks dock: Personal is the default stack, followed by automated stacks with unread badges */}
      {accounts.length > 0 &&
        (activeView === 'inbox' || (activeView === 'search' && !searchQuery.trim())) &&
        (personalThreads.length > 0 || stackGroups.length > 0) && (
          <nav
            aria-label="Stacks overview"
            className="shrink-0 border-t border-hairline bg-chrome/95 px-2 py-1.5 backdrop-blur-xs"
          >
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button
                type="button"
                onClick={() => {
                  if (expandedStackKey !== null) {
                    collapseStack();
                  }
                  if (personalThreads.length > 0) {
                    setFocusedRowKey(`personal:${personalThreads[0].id}`);
                  }
                  requestAnimationFrame(() => {
                    parentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                  });
                }}
                title={`Personal — ${personalThreads.length} conversations${
                  personalUnreadCount > 0 ? ` (${personalUnreadCount} unread)` : ''
                }`}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors ${
                  expandedStackKey === null
                    ? 'bg-accent/14 text-accent ring-1 ring-accent/35 dark:bg-accent/22 dark:text-[#A9B1FA] dark:ring-accent/45'
                    : 'bg-white text-neutral-700 ring-1 ring-black/[0.07] hover:bg-neutral-50 hover:text-neutral-950 dark:bg-[#191B20] dark:text-[#C5C7D0] dark:ring-white/[0.09] dark:hover:bg-[#22242C] dark:hover:text-[#F4F5F8]'
                }`}
              >
                {personalUnreadCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent dark:bg-[#8B95F6]"
                  />
                )}
                <span>Personal</span>
                <span
                  className={`tabular-nums text-[10px] ${
                    personalUnreadCount > 0
                      ? 'font-semibold text-accent dark:text-[#A5AEFF]'
                      : 'text-neutral-400 dark:text-[#7E818B]'
                  }`}
                >
                  {personalUnreadCount > 0 ? personalUnreadCount : personalThreads.length}
                </span>
              </button>

              {stackGroups.map((stack) => {
                const isExpanded = expandedStackKey === stack.key;
                const hasUnread = stack.unreadCount > 0;
                return (
                  <button
                    key={stack.key}
                    type="button"
                    onClick={() => {
                      const rowKey = `stack:${stack.key}`;
                      setFocusedRowKey(rowKey);
                      if (isExpanded) {
                        collapseStack();
                        requestAnimationFrame(() => {
                          parentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                        });
                      } else {
                        toggleStack(stack.key);
                        const targetIndex = displayRows.findIndex((r) => r.key === rowKey);
                        if (targetIndex >= 0) {
                          requestAnimationFrame(() => {
                            virtualizer.scrollToIndex(targetIndex, { align: 'start' });
                          });
                        }
                      }
                    }}
                    title={`${stack.title} — ${stack.threadCount} conversations${
                      hasUnread ? ` (${stack.unreadCount} unread)` : ''
                    }`}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors ${
                      isExpanded
                        ? 'bg-accent/14 text-accent ring-1 ring-accent/35 dark:bg-accent/22 dark:text-[#A9B1FA] dark:ring-accent/45'
                        : hasUnread
                          ? 'bg-white text-neutral-900 ring-1 ring-accent/30 hover:bg-neutral-50 dark:bg-[#191B20] dark:text-[#F4F5F8] dark:ring-accent/35 dark:hover:bg-[#22242C]'
                          : 'bg-white text-neutral-700 ring-1 ring-black/[0.07] hover:bg-neutral-50 hover:text-neutral-950 dark:bg-[#191B20] dark:text-[#C5C7D0] dark:ring-white/[0.09] dark:hover:bg-[#22242C] dark:hover:text-[#F4F5F8]'
                    }`}
                  >
                    {hasUnread && (
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent dark:bg-[#8B95F6]"
                      />
                    )}
                    <StackIcon icon={stack.icon} />
                    <span>{stack.title}</span>
                    <span
                      className={`tabular-nums text-[10px] ${
                        hasUnread
                          ? 'font-semibold text-accent dark:text-[#A5AEFF]'
                          : 'text-neutral-400 dark:text-[#7E818B]'
                      }`}
                    >
                      {hasUnread ? stack.unreadCount : stack.threadCount}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}

      {/* Right-click context menu on threads */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          role="menu"
          aria-label="Thread actions"
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 256)),
            top: Math.max(8, Math.min(contextMenu.y, Math.max(8, window.innerHeight - 560))),
          }}
          className="fixed z-50 max-h-[calc(100vh-16px)] w-60 overflow-y-auto rounded-[9px] bg-white p-1 text-[12.5px] shadow-[0_12px_36px_rgba(0,0,0,0.18)] ring-1 ring-black/[0.08] dark:bg-[#1E2026] dark:shadow-[0_16px_44px_rgba(0,0,0,0.65)] dark:ring-white/[0.12]"
        >
          {contextCount === 1 && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleContextReply(contextMenu.thread.id, 'reply')}
                className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-neutral-800 transition-colors hover:bg-black/[0.05] dark:text-[#E4E5E9] dark:hover:bg-white/[0.08]"
              >
                <span>Reply</span>
                <kbd className="font-mono text-[10.5px] text-neutral-400">R</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleContextReply(contextMenu.thread.id, 'reply-all')}
                className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-neutral-800 transition-colors hover:bg-black/[0.05] dark:text-[#E4E5E9] dark:hover:bg-white/[0.08]"
              >
                <span>Reply all</span>
                <kbd className="font-mono text-[10.5px] text-neutral-400">A</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleContextReply(contextMenu.thread.id, 'forward')}
                className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-neutral-800 transition-colors hover:bg-black/[0.05] dark:text-[#E4E5E9] dark:hover:bg-white/[0.08]"
              >
                <span>Forward</span>
                <kbd className="font-mono text-[10.5px] text-neutral-400">F</kbd>
              </button>
              <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
            </>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              void markThreadsRead(contextTargetIds, contextHasUnread);
            }}
            className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-neutral-800 transition-colors hover:bg-black/[0.05] dark:text-[#E4E5E9] dark:hover:bg-white/[0.08]"
          >
            <span>
              {contextHasUnread
                ? contextCount > 1
                  ? `Mark ${contextCount} as read`
                  : 'Mark as read'
                : contextCount > 1
                  ? `Mark ${contextCount} as unread`
                  : 'Mark as unread'}
            </span>
            <kbd className="font-mono text-[10.5px] text-neutral-400">U</kbd>
          </button>
          <div
            data-testid="context-flag-picker"
            className="flex items-center justify-between gap-1.5 rounded-[5px] px-2.5 py-1.5"
          >
            <span className="shrink-0 text-neutral-700 dark:text-[#C5C7D0]">Flag</span>
            <div className="flex shrink-0 items-center gap-0.5">
              {FLAG_COLORS.map((color) => {
                const meta = FLAG_COLOR_META[color];
                return (
                  <button
                    key={color}
                    type="button"
                    role="menuitem"
                    data-testid={`context-flag-${color}`}
                    aria-label={`Flag ${meta.label}`}
                    title={`Flag ${meta.label}`}
                    onClick={() => {
                      setContextMenu(null);
                      void starThreads(contextTargetIds, true, color);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-115 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5E6AD2]"
                  >
                    <span
                      className="h-3 w-3 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                      style={{ backgroundColor: meta.dotHex }}
                    />
                  </button>
                );
              })}
              {contextAllStarred && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="context-flag-clear"
                  aria-label="Remove flag"
                  title="Remove flag (S)"
                  onClick={() => {
                    setContextMenu(null);
                    void starThreads(contextTargetIds, false, null);
                  }}
                  className="ml-0.5 flex h-5 w-5 items-center justify-center rounded-[4px] text-neutral-400 transition-colors hover:bg-black/[0.06] hover:text-neutral-800 dark:text-[#7E818B] dark:hover:bg-white/[0.1] dark:hover:text-white"
                >
                  ×
                </button>
              )}
            </div>
          </div>
          {activeView === 'spam' ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                void restoreThreadsToInbox(contextTargetIds);
              }}
              className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left font-medium text-[#4752B8] transition-colors hover:bg-[#5E6AD2]/10 dark:text-[#9CA5FA] dark:hover:bg-[#717CE6]/15"
            >
              <span>
                {contextCount > 1
                  ? `Not junk (${contextCount}) → Inbox`
                  : 'Not junk → Move to Inbox'}
              </span>
            </button>
          ) : activeView === 'snoozed' ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                void unsnoozeThreads(contextTargetIds);
              }}
              className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left font-medium text-[#4752B8] transition-colors hover:bg-[#5E6AD2]/10 dark:text-[#9CA5FA] dark:hover:bg-[#717CE6]/15"
            >
              <span>{contextCount > 1 ? `Unsnooze ${contextCount} to Inbox` : 'Unsnooze'}</span>
            </button>
          ) : activeView === 'trash' || activeView === 'archive' ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                void restoreThreadsToInbox(contextTargetIds);
              }}
              className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left font-medium text-[#4752B8] transition-colors hover:bg-[#5E6AD2]/10 dark:text-[#9CA5FA] dark:hover:bg-[#717CE6]/15"
            >
              <span>
                {contextCount > 1 ? `Restore ${contextCount} to Inbox` : 'Restore to Inbox'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                void archiveThreads(contextTargetIds);
              }}
              className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-neutral-800 transition-colors hover:bg-black/[0.05] dark:text-[#E4E5E9] dark:hover:bg-white/[0.08]"
            >
              <span>{contextCount > 1 ? `Archive ${contextCount}` : 'Archive'}</span>
              <kbd className="font-mono text-[10.5px] text-neutral-400">E</kbd>
            </button>
          )}

          {activeView !== 'trash' && activeView !== 'spam' && activeView !== 'snoozed' && (
            <>
              <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
              <div className="px-2.5 py-1 text-[10.5px] font-medium tracking-wide text-neutral-400 uppercase dark:text-[#7E818B]">
                Snooze
              </div>
              {getSnoozePresets()
                .filter(
                  (preset) =>
                    preset.id === 'later-today' ||
                    preset.id === 'tomorrow' ||
                    preset.id === 'next-week',
                )
                .map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      void snoozeThreads(contextTargetIds, preset.getTimestamp());
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-[5px] px-2.5 py-1 text-left text-[12px] text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-[#D5D7DE] dark:hover:bg-white/[0.08] dark:hover:text-white"
                  >
                    <span className="truncate">{preset.label}</span>
                    <span className="shrink-0 tabular-nums text-[10.5px] text-neutral-400 dark:text-[#7E818B]">
                      {preset.sublabel}
                    </span>
                  </button>
                ))}
            </>
          )}

          {activeView !== 'spam' && activeView !== 'trash' && (
            <>
              <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
              <div className="px-2.5 py-1 text-[10.5px] font-medium tracking-wide text-neutral-400 uppercase dark:text-[#7E818B]">
                Move {contextCount > 1 ? `${contextCount} senders` : 'sender'} to
              </div>
              {moveTargetStacks.map((target) => {
                const isCurrent = contextCount === 1 && contextMenu.thread.bucket === target.key;
                return (
                  <button
                    key={target.key}
                    type="button"
                    role="menuitem"
                    disabled={isCurrent}
                    onClick={() => void handleMoveThreadsToBucket(contextTargetIds, target.key)}
                    className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1 text-left text-[12px] text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 disabled:opacity-40 dark:text-[#D5D7DE] dark:hover:bg-white/[0.08] dark:hover:text-white"
                  >
                    <span>{target.title}</span>
                    {isCurrent && <span className="text-[10.5px] text-neutral-400">Current</span>}
                  </button>
                );
              })}
            </>
          )}

          {activeView !== 'trash' && (
            <>
              <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
              {activeView !== 'spam' && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    void markThreadsSpam(contextTargetIds);
                  }}
                  className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-amber-700 transition-colors hover:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/15"
                >
                  <span>{contextCount > 1 ? `Mark ${contextCount} as junk` : 'Mark as junk'}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  void trashThreads(contextTargetIds);
                }}
                className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400 dark:hover:bg-red-500/15"
              >
                <span>{contextCount > 1 ? `Delete ${contextCount}` : 'Delete'}</span>
                <kbd className="font-mono text-[10.5px] text-red-400/80">#</kbd>
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
