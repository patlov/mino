import { useEffect, useMemo, useRef, useState } from 'react';
import type { ThreadListItem } from '../../shared/ipc.js';
import { useMailStore } from '../store.js';
import { buildInboxDisplayRows, getRowStack, getRowThread } from './MessageList.js';

interface PaletteCommand {
  id: string;
  label: string;
  keywords?: string;
  shortcut?: string[];
  disabled?: boolean;
  danger?: boolean;
  run: () => void | Promise<void>;
}

function fuzzyMatchScore(text: string, query: string): number {
  const haystack = text.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return 1;
  }

  const exactIdx = haystack.indexOf(needle);
  if (exactIdx >= 0) {
    return 1000 - exactIdx;
  }

  let needleIdx = 0;
  let score = 0;
  let consecutive = 0;
  for (let i = 0; i < haystack.length && needleIdx < needle.length; i += 1) {
    if (haystack[i] === needle[needleIdx]) {
      needleIdx += 1;
      consecutive += 1;
      score += consecutive * 2;
    } else {
      consecutive = 0;
    }
  }
  return needleIdx === needle.length ? score : 0;
}

export function CommandPalette() {
  const showCommandPalette = useMailStore((s) => s.showCommandPalette);
  const setShowCommandPalette = useMailStore((s) => s.setShowCommandPalette);
  const activeView = useMailStore((s) => s.activeView);
  const searchQuery = useMailStore((s) => s.searchQuery);
  const searchResults = useMailStore((s) => s.searchResults);
  const personalThreads = useMailStore((s) => s.personalThreads);
  const stackGroups = useMailStore((s) => s.stackGroups);
  const starredThreads = useMailStore((s) => s.starredThreads);
  const stacksMeta = useMailStore((s) => s.stacksMeta);
  const expandedStackKey = useMailStore((s) => s.expandedStackKey);
  const focusedRowKey = useMailStore((s) => s.focusedRowKey);
  const selectedThreadId = useMailStore((s) => s.selectedThreadId);
  const selectedThreadIds = useMailStore((s) => s.selectedThreadIds);
  const threadDetails = useMailStore((s) => s.threadDetails);
  const toast = useMailStore((s) => s.toast);

  const setActiveView = useMailStore((s) => s.setActiveView);
  const selectThread = useMailStore((s) => s.selectThread);
  const collapseStack = useMailStore((s) => s.collapseStack);
  const requestMovePopover = useMailStore((s) => s.requestMovePopover);
  const openNewComposer = useMailStore((s) => s.openNewComposer);
  const openReplyComposer = useMailStore((s) => s.openReplyComposer);
  const archiveThreads = useMailStore((s) => s.archiveThreads);
  const starThreads = useMailStore((s) => s.starThreads);
  const markThreadsRead = useMailStore((s) => s.markThreadsRead);
  const trashThreads = useMailStore((s) => s.trashThreads);
  const archiveStack = useMailStore((s) => s.archiveStack);
  const undoLastAction = useMailStore((s) => s.undoLastAction);
  const rerunClassifier = useMailStore((s) => s.rerunClassifier);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const setShowSettingsModal = useMailStore((s) => s.setShowSettingsModal);
  const openPaperCutModal = useMailStore((s) => s.openPaperCutModal);
  const showToast = useMailStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showCommandPalette) {
      return;
    }
    setQuery('');
    setActiveIndex(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [showCommandPalette]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const displayRows = buildInboxDisplayRows({
      activeView,
      searchQuery,
      searchResults,
      personalThreads,
      stackGroups,
      starredThreads,
      expandedStackKey,
      stacksMeta,
    });

    const focusedRow = focusedRowKey
      ? (displayRows.find((r) => r.key === focusedRowKey) ?? null)
      : null;
    const focusedStack = focusedRow ? getRowStack(focusedRow) : null;
    const focusedThread = focusedRow ? getRowThread(focusedRow) : null;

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

    const selectedThread = selectedThreadId !== null ? (byId.get(selectedThreadId) ?? null) : null;
    const singleTargetThread = focusedThread ?? selectedThread;
    const targetThreadIds =
      selectedThreadIds.length > 0
        ? selectedThreadIds
        : singleTargetThread
          ? [singleTargetThread.id]
          : [];
    const targetThreads = targetThreadIds
      .map((id) => byId.get(id))
      .filter((t): t is ThreadListItem => t !== undefined);

    const allStarred = targetThreads.length > 0 && targetThreads.every((t) => t.isStarred);
    const anyUnread = targetThreads.some((t) => t.unreadCount > 0);
    const hasUndoableToast = Boolean(
      toast?.undoable && toast.actionId && Date.now() < toast.expiresAt,
    );

    const list: PaletteCommand[] = [];

    const replyTargetDetail = singleTargetThread
      ? threadDetails[singleTargetThread.id]
      : selectedThreadId !== null
        ? threadDetails[selectedThreadId]
        : undefined;
    const latestMessageId =
      replyTargetDetail && replyTargetDetail.messages.length > 0
        ? replyTargetDetail.messages[replyTargetDetail.messages.length - 1].id
        : (singleTargetThread?.latestMessageId ?? null);

    list.push(
      {
        id: 'compose-new',
        label: 'Compose new message',
        keywords: 'compose new mail write draft email',
        shortcut: ['C'],
        run: () => openNewComposer(),
      },
      {
        id: 'reply',
        label: 'Reply',
        keywords: 'reply respond message email',
        shortcut: ['R'],
        disabled: latestMessageId === null,
        run: () => {
          if (latestMessageId !== null) {
            return openReplyComposer(latestMessageId, 'reply');
          }
          return undefined;
        },
      },
      {
        id: 'reply-all',
        label: 'Reply all',
        keywords: 'reply all respond everyone cc',
        shortcut: ['A'],
        disabled: latestMessageId === null,
        run: () => {
          if (latestMessageId !== null) {
            return openReplyComposer(latestMessageId, 'reply-all');
          }
          return undefined;
        },
      },
      {
        id: 'forward',
        label: 'Forward',
        keywords: 'forward send share email',
        shortcut: ['F'],
        disabled: latestMessageId === null,
        run: () => {
          if (latestMessageId !== null) {
            return openReplyComposer(latestMessageId, 'forward');
          }
          return undefined;
        },
      },
    );

    if (selectedThreadIds.length > 0) {
      list.push({
        id: 'archive',
        label: `Archive ${selectedThreadIds.length} selected conversations`,
        keywords: 'archive thread stack done',
        shortcut: ['E'],
        run: () => archiveThreads(selectedThreadIds),
      });
    } else if (focusedStack) {
      list.push({
        id: 'archive',
        label: `Archive ${focusedStack.title} stack`,
        keywords: 'archive stack done',
        shortcut: ['E'],
        run: () => archiveStack(focusedStack.key),
      });
    } else {
      list.push({
        id: 'archive',
        label: 'Archive selected thread / stack',
        keywords: 'archive thread stack done',
        shortcut: ['E'],
        disabled: targetThreadIds.length === 0,
        run: () => archiveThreads(targetThreadIds),
      });
    }

    list.push({
      id: 'star',
      label: allStarred ? 'Unstar selected thread' : 'Star selected thread',
      keywords: 'star unstar favorite flag',
      shortcut: ['S'],
      disabled: targetThreadIds.length === 0,
      run: () => starThreads(targetThreadIds, !allStarred),
    });

    list.push({
      id: 'read',
      label: anyUnread ? 'Mark read' : 'Mark unread',
      keywords: 'mark read unread toggle seen',
      shortcut: ['U'],
      disabled: targetThreadIds.length === 0,
      run: () => markThreadsRead(targetThreadIds, anyUnread),
    });

    list.push({
      id: 'trash',
      label:
        selectedThreadIds.length > 1
          ? `Delete ${selectedThreadIds.length} selected threads`
          : 'Delete selected thread',
      keywords: 'delete trash remove bin',
      shortcut: ['#'],
      disabled: targetThreadIds.length === 0,
      danger: true,
      run: () => trashThreads(targetThreadIds),
    });

    list.push({
      id: 'move',
      label: 'Move sender to…',
      keywords: 'move sender bucket stack classify rule',
      shortcut: ['M'],
      disabled: selectedThreadId === null && singleTargetThread === null,
      run: async () => {
        if (selectedThreadId === null && singleTargetThread !== null) {
          await selectThread(singleTargetThread.id);
        }
        requestMovePopover();
      },
    });

    if (hasUndoableToast && toast) {
      list.push({
        id: 'undo',
        label: `Undo last action (${toast.label})`,
        keywords: 'undo revert cancel last action',
        shortcut: ['Z'],
        run: () => undoLastAction(),
      });
    }

    list.push(
      {
        id: 'go-inbox',
        label: 'Go to Inbox',
        keywords: 'navigate view inbox mail',
        shortcut: ['G', 'I'],
        run: () => setActiveView('inbox'),
      },
      {
        id: 'go-starred',
        label: 'Go to Starred',
        keywords: 'navigate view starred favorites',
        shortcut: ['G', 'S'],
        run: () => setActiveView('starred'),
      },
      {
        id: 'search-mail',
        label: 'Search mail',
        keywords: 'find filter query search',
        shortcut: ['/'],
        run: () => {
          setActiveView('search');
          window.requestAnimationFrame(() => {
            const searchInput = document.querySelector<HTMLInputElement>('[data-search-input]');
            searchInput?.focus();
            searchInput?.select();
          });
        },
      },
      {
        id: 'sync-all',
        label: 'Sync all accounts now',
        keywords: 'sync refresh fetch mail accounts',
        run: async () => {
          await window.mail.triggerSync();
          showToast('Syncing all accounts…', undefined, false);
        },
      },
      {
        id: 'rerun-classifier',
        label: 'Re-run stack classifier',
        keywords: 'classify buckets stacks rules sort',
        run: async () => {
          await rerunClassifier();
          showToast('Re-ran stack classifier', undefined, false);
        },
      },
      {
        id: 'connect-account',
        label: 'Connect account (Gmail / IMAP)',
        keywords: 'add account gmail imap proton bridge login',
        run: () => setShowAccountModal(true),
      },
      {
        id: 'open-settings',
        label: 'Open settings',
        keywords: 'settings preferences sync window llm ai remote images allowlist',
        shortcut: ['⌘', ','],
        run: () => setShowSettingsModal(true),
      },
      {
        id: 'report-paper-cut',
        label: 'Report paper cut…',
        keywords: 'feedback bug issue github screenshot report',
        run: () => void openPaperCutModal(),
      },
      {
        id: 'collapse-stack',
        label: 'Collapse expanded stack',
        keywords: 'collapse close stack group',
        shortcut: ['Esc'],
        disabled: expandedStackKey === null,
        run: () => collapseStack(),
      },
    );

    return list;
  }, [
    activeView,
    searchQuery,
    searchResults,
    personalThreads,
    stackGroups,
    starredThreads,
    stacksMeta,
    expandedStackKey,
    focusedRowKey,
    selectedThreadId,
    selectedThreadIds,
    threadDetails,
    toast,
    openNewComposer,
    openReplyComposer,
    archiveThreads,
    archiveStack,
    starThreads,
    markThreadsRead,
    trashThreads,
    selectThread,
    requestMovePopover,
    undoLastAction,
    setActiveView,
    rerunClassifier,
    setShowAccountModal,
    setShowSettingsModal,
    openPaperCutModal,
    collapseStack,
    showToast,
  ]);

  const filteredCommands = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return commands;
    }
    const scored: Array<{ command: PaletteCommand; score: number }> = [];
    for (const command of commands) {
      const haystack = `${command.label} ${command.keywords ?? ''} ${(command.shortcut ?? []).join(' ')}`;
      const score = fuzzyMatchScore(haystack, trimmed);
      if (score > 0) {
        scored.push({ command, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((entry) => entry.command);
  }, [commands, query]);

  const safeActiveIndex =
    filteredCommands.length === 0 ? 0 : Math.min(activeIndex, filteredCommands.length - 1);

  useEffect(() => {
    if (!showCommandPalette || !listRef.current) {
      return;
    }
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-palette-idx="${safeActiveIndex}"]`,
    );
    el?.scrollIntoView({ block: 'nearest' });
  }, [safeActiveIndex, showCommandPalette]);

  if (!showCommandPalette) {
    return null;
  }

  function close() {
    setShowCommandPalette(false);
  }

  function executeCommand(command: PaletteCommand | undefined) {
    if (!command || command.disabled) {
      return;
    }
    setShowCommandPalette(false);
    void command.run();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filteredCommands.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredCommands.length);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filteredCommands.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length);
      }
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      executeCommand(filteredCommands[safeActiveIndex]);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[14vh]">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close command palette"
        onClick={close}
        className="fixed inset-0 bg-neutral-950/35 backdrop-blur-[1px]"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative z-10 flex w-full max-w-[540px] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
      >
        <div className="flex items-center gap-2.5 border-b border-neutral-200 px-3.5 py-2.5 dark:border-neutral-800">
          <svg
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-neutral-400 dark:text-neutral-500"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onKeyDown={handleKeyDown}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Type a command or search actions…"
            aria-label="Search commands"
            className="h-7 min-w-0 flex-1 bg-transparent text-[14px] text-neutral-900 placeholder:text-neutral-400 outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
          />
          <kbd className="shrink-0 rounded border border-neutral-200 bg-neutral-100 px-1.5 py-0.5 font-mono text-[10.5px] text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400">
            Esc
          </kbd>
        </div>

        <div ref={listRef} role="listbox" className="max-h-[360px] overflow-y-auto p-1.5">
          {filteredCommands.length === 0 ? (
            <div className="px-3 py-8 text-center text-[13px] text-neutral-400 dark:text-neutral-500">
              No matching commands
            </div>
          ) : (
            filteredCommands.map((command, idx) => {
              const isActive = idx === safeActiveIndex;
              return (
                <button
                  key={command.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  aria-disabled={command.disabled || undefined}
                  data-palette-idx={idx}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeCommand(command)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-[13px] transition-colors ${
                    command.disabled
                      ? isActive
                        ? 'cursor-default bg-neutral-100/70 text-neutral-400 dark:bg-neutral-800/50 dark:text-neutral-500'
                        : 'cursor-default text-neutral-400 dark:text-neutral-500'
                      : isActive
                        ? command.danger
                          ? 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                          : 'bg-blue-50 text-blue-950 dark:bg-blue-950/60 dark:text-blue-100'
                        : command.danger
                          ? 'text-red-600 hover:bg-neutral-100 dark:text-red-400 dark:hover:bg-neutral-800'
                          : 'text-neutral-800 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800'
                  }`}
                >
                  <span className="truncate font-medium">{command.label}</span>

                  {command.shortcut && command.shortcut.length > 0 && (
                    <span className="flex shrink-0 items-center gap-1">
                      {command.shortcut.map((key) => (
                        <kbd
                          key={key}
                          className="min-w-[20px] rounded border border-neutral-200 bg-neutral-100 px-1.5 py-0.5 text-center font-mono text-[10.5px] leading-none text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
