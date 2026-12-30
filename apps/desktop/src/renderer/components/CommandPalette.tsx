import { useEffect, useMemo, useRef, useState } from 'react';
import type { ThreadListItem } from '../../shared/ipc.js';
import { getSnoozePresets } from '../lib/snoozePresets.js';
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
  const folderThreads = useMailStore((s) => s.folderThreads);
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
  const markThreadsSpam = useMailStore((s) => s.markThreadsSpam);
  const restoreThreadsToInbox = useMailStore((s) => s.restoreThreadsToInbox);
  const snoozeThreads = useMailStore((s) => s.snoozeThreads);
  const unsnoozeThreads = useMailStore((s) => s.unsnoozeThreads);
  const emptyFolder = useMailStore((s) => s.emptyFolder);
  const printThread = useMailStore((s) => s.printThread);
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
  const pointerMovedRef = useRef(false);

  useEffect(() => {
    if (!showCommandPalette) {
      return;
    }
    pointerMovedRef.current = false;
    setQuery('');
    setActiveIndex(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [showCommandPalette]);

  const contextLabel = useMemo(() => {
    if (selectedThreadIds.length > 1) {
      return `${selectedThreadIds.length} conversations selected`;
    }
    const lookupId = selectedThreadIds[0] ?? selectedThreadId;
    if (lookupId === null) {
      return null;
    }
    const all = [
      ...personalThreads,
      ...stackGroups.flatMap((g) => g.threads),
      ...starredThreads,
      ...folderThreads.sent,
      ...folderThreads.archive,
      ...folderThreads.snoozed,
      ...folderThreads.spam,
      ...folderThreads.trash,
      ...searchResults,
    ];
    const match = all.find((t) => t.id === lookupId);
    return match ? match.subject || '(No subject)' : null;
  }, [
    selectedThreadIds,
    selectedThreadId,
    personalThreads,
    stackGroups,
    starredThreads,
    folderThreads,
    searchResults,
  ]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const displayRows = buildInboxDisplayRows({
      activeView,
      searchQuery,
      searchResults,
      personalThreads,
      stackGroups,
      starredThreads,
      folderThreads,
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
    for (const list of Object.values(folderThreads)) {
      for (const thread of list) {
        byId.set(thread.id, thread);
      }
    }
    for (const thread of searchResults) {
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
      label: allStarred ? 'Remove flag from selected thread' : 'Flag selected thread',
      keywords: 'flag unflag color star unstar favorite',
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

    if (targetThreadIds.length > 0 && activeView !== 'trash' && activeView !== 'spam') {
      list.push({
        id: 'snooze-tomorrow',
        label: 'Snooze until tomorrow',
        keywords: 'snooze later remind wake tomorrow morning defer',
        shortcut: ['H'],
        run: () => {
          const tomorrowPreset = getSnoozePresets()[1];
          if (tomorrowPreset) {
            return snoozeThreads(targetThreadIds, tomorrowPreset.getTimestamp());
          }
          return undefined;
        },
      });
    }

    if (activeView === 'snoozed' && targetThreadIds.length > 0) {
      list.push({
        id: 'unsnooze-inbox',
        label: 'Unsnooze to Inbox',
        keywords: 'unsnooze wake restore move inbox',
        run: () => unsnoozeThreads(targetThreadIds),
      });
    }

    const printTargetId = singleTargetThread?.id ?? selectedThreadId;
    if (printTargetId !== null) {
      list.push({
        id: 'print-thread',
        label: 'Print conversation / Save PDF',
        keywords: 'print pdf save export conversation thread',
        shortcut: ['⌘', 'P'],
        run: () => printThread(printTargetId),
      });
    }

    if (activeView === 'spam') {
      list.push({
        id: 'not-junk',
        label:
          selectedThreadIds.length > 1
            ? `Not junk — move ${selectedThreadIds.length} threads to Inbox`
            : 'Not junk — move to Inbox',
        keywords: 'not junk spam unspam restore inbox',
        disabled: targetThreadIds.length === 0,
        run: () => restoreThreadsToInbox(targetThreadIds),
      });
    } else if (activeView === 'trash' || activeView === 'archive') {
      list.push({
        id: 'restore-inbox',
        label:
          selectedThreadIds.length > 1
            ? `Restore ${selectedThreadIds.length} threads to Inbox`
            : 'Restore to Inbox',
        keywords: 'restore untrash unarchive move back inbox',
        disabled: targetThreadIds.length === 0,
        run: () => restoreThreadsToInbox(targetThreadIds),
      });
    }

    if (activeView !== 'spam' && activeView !== 'trash') {
      list.push({
        id: 'mark-junk',
        label:
          selectedThreadIds.length > 1
            ? `Mark ${selectedThreadIds.length} threads as junk`
            : 'Mark as junk',
        keywords: 'junk spam report phishing unsolicited',
        disabled: targetThreadIds.length === 0,
        run: () => markThreadsSpam(targetThreadIds),
      });
    }

    list.push({
      id: 'trash',
      label:
        selectedThreadIds.length > 1
          ? `Delete ${selectedThreadIds.length} selected threads`
          : 'Delete selected thread',
      keywords: 'delete trash remove bin',
      shortcut: ['#'],
      disabled: targetThreadIds.length === 0 || activeView === 'trash',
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

    if (folderThreads.trash.length > 0) {
      list.push({
        id: 'empty-trash',
        label: 'Empty Trash',
        keywords: 'empty trash delete permanently purge clear bin',
        danger: true,
        run: () => {
          const count = folderThreads.trash.length;
          if (
            window.confirm(
              `Permanently delete ${count} conversation${count === 1 ? '' : 's'} in Trash? This cannot be undone.`,
            )
          ) {
            return emptyFolder('trash');
          }
          return undefined;
        },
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
        label: 'Go to Flagged',
        keywords: 'navigate view flagged flags starred favorites',
        shortcut: ['G', 'F'],
        run: () => setActiveView('starred'),
      },
      {
        id: 'go-sent',
        label: 'Go to Sent',
        keywords: 'navigate view sent outbox outgoing mail',
        shortcut: ['G', 'T'],
        run: () => setActiveView('sent'),
      },
      {
        id: 'go-archive',
        label: 'Go to Archive',
        keywords: 'navigate view archive all mail archived',
        shortcut: ['G', 'A'],
        run: () => setActiveView('archive'),
      },
      {
        id: 'go-snoozed',
        label: 'Go to Snoozed',
        keywords: 'navigate view snoozed later remind wake',
        shortcut: ['G', 'Z'],
        run: () => setActiveView('snoozed'),
      },
      {
        id: 'go-junk',
        label: 'Go to Junk',
        keywords: 'navigate view junk spam bulk',
        shortcut: ['G', 'J'],
        run: () => setActiveView('spam'),
      },
      {
        id: 'go-trash',
        label: 'Go to Trash',
        keywords: 'navigate view trash deleted bin papierkorb',
        shortcut: ['G', 'D'],
        run: () => setActiveView('trash'),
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
    folderThreads,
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
    markThreadsSpam,
    restoreThreadsToInbox,
    snoozeThreads,
    unsnoozeThreads,
    emptyFolder,
    printThread,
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
      return [...commands].sort(
        (a, b) => Number(Boolean(a.disabled)) - Number(Boolean(b.disabled)),
      );
    }
    const scored: Array<{ command: PaletteCommand; score: number }> = [];
    for (const command of commands) {
      const haystack = `${command.label} ${command.keywords ?? ''} ${(command.shortcut ?? []).join(' ')}`;
      const score = fuzzyMatchScore(haystack, trimmed);
      if (score > 0) {
        scored.push({ command, score });
      }
    }
    scored.sort((a, b) => {
      const disabledDiff =
        Number(Boolean(a.command.disabled)) - Number(Boolean(b.command.disabled));
      if (disabledDiff !== 0) {
        return disabledDiff;
      }
      return b.score - a.score;
    });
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
        className="fixed inset-0 bg-black/35 backdrop-blur-[2px]"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseMove={() => {
          pointerMovedRef.current = true;
        }}
        className="animate-modal-in relative z-10 flex w-full max-w-[540px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_20px_60px_rgba(0,0,0,0.2)] ring-1 ring-black/[0.08] dark:bg-[#18191D] dark:shadow-[0_24px_70px_rgba(0,0,0,0.65)] dark:ring-white/[0.1]"
      >
        {contextLabel && (
          <div className="flex items-center gap-2 border-b border-black/[0.05] px-3.5 py-2 dark:border-white/[0.06]">
            <span className="max-w-full truncate rounded-[5px] bg-black/[0.05] px-2 py-0.5 text-[11.5px] font-medium text-neutral-700 dark:bg-white/[0.07] dark:text-[#C5C7D0]">
              {contextLabel}
            </span>
          </div>
        )}
        <div className="flex items-center gap-2.5 border-b border-black/[0.06] px-3.5 py-2.5 dark:border-white/[0.07]">
          <svg
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-neutral-400 dark:text-[#6B6E78]"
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
            className="h-7 min-w-0 flex-1 bg-transparent text-[13.5px] text-neutral-900 placeholder:text-neutral-400 outline-none dark:text-[#EDEDEF] dark:placeholder:text-[#63666F]"
          />
          <kbd className="shrink-0 rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.07] dark:text-[#8E9099]">
            Esc
          </kbd>
        </div>

        <div ref={listRef} role="listbox" className="max-h-[360px] overflow-y-auto p-1.5">
          {filteredCommands.length === 0 ? (
            <div className="px-3 py-8 text-center text-[13px] text-neutral-400 dark:text-[#6B6E78]">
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
                  onMouseEnter={() => {
                    if (pointerMovedRef.current) {
                      setActiveIndex(idx);
                    }
                  }}
                  onClick={() => executeCommand(command)}
                  className={`flex h-9 w-full items-center justify-between gap-3 rounded-[7px] px-3 text-left text-[13px] tracking-[-0.01em] transition-colors ${
                    command.disabled
                      ? isActive
                        ? 'cursor-default bg-black/[0.04] text-neutral-400 dark:bg-white/[0.04] dark:text-[#5F626C]'
                        : 'cursor-default text-neutral-400 dark:text-[#5F626C]'
                      : isActive
                        ? command.danger
                          ? 'bg-red-500/12 text-red-700 dark:bg-red-500/18 dark:text-red-300'
                          : 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.08] dark:text-[#F4F5F8]'
                        : 'text-neutral-700 hover:bg-black/[0.04] dark:text-[#C5C7D0] dark:hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="truncate font-medium">{command.label}</span>

                  {command.shortcut && command.shortcut.length > 0 && (
                    <span className="flex shrink-0 items-center gap-1">
                      {command.shortcut.map((key) => (
                        <kbd
                          key={key}
                          className="min-w-[20px] rounded bg-black/[0.05] px-1.5 py-0.5 text-center font-mono text-[10px] leading-none text-neutral-500 dark:bg-white/[0.07] dark:text-[#9A9CA5]"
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
