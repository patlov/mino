import { useEffect, useRef, useState } from 'react';
import type { ThreadListItem } from '../shared/ipc.js';
import { AccountSetupModal } from './components/AccountSetupModal.js';
import { AgentModal } from './components/AgentModal.js';
import { CommandPalette } from './components/CommandPalette.js';
import { Composer } from './components/Composer.js';
import {
  buildInboxDisplayRows,
  getRowStack,
  getRowThread,
  isFocusableRow,
  MessageList,
} from './components/MessageList.js';
import { PaperCutModal } from './components/PaperCutModal.js';
import { ReaderPane } from './components/ReaderPane.js';
import { SettingsModal } from './components/SettingsModal.js';
import { TopBar } from './components/TopBar.js';
import { UndoToast } from './components/UndoToast.js';
import { getSnoozePresets } from './lib/snoozePresets.js';
import { type MailStoreState, useMailStore } from './store.js';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase();
    if (type === 'checkbox' || type === 'radio' || type === 'button' || type === 'submit') {
      return false;
    }
    return true;
  }
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

function buildThreadMap(state: MailStoreState): Map<number, ThreadListItem> {
  const byId = new Map<number, ThreadListItem>();
  for (const thread of state.personalThreads) {
    byId.set(thread.id, thread);
  }
  for (const group of state.stackGroups) {
    for (const thread of group.threads) {
      byId.set(thread.id, thread);
    }
  }
  for (const thread of state.starredThreads) {
    byId.set(thread.id, thread);
  }
  for (const list of Object.values(state.folderThreads)) {
    for (const thread of list) {
      byId.set(thread.id, thread);
    }
  }
  for (const thread of state.searchResults) {
    byId.set(thread.id, thread);
  }
  return byId;
}

const LIST_WIDTH_STORAGE_KEY = 'stack-mail:list-width';
const DEFAULT_LIST_WIDTH = 390;
const MIN_LIST_WIDTH = 320;
const MAX_LIST_WIDTH = 520;

function readSavedListWidth(): number {
  try {
    const raw = window.localStorage.getItem(LIST_WIDTH_STORAGE_KEY);
    const parsed = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(parsed) && parsed >= MIN_LIST_WIDTH && parsed <= MAX_LIST_WIDTH) {
      return Math.round(parsed);
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_LIST_WIDTH;
}

export function App() {
  const bootstrap = useMailStore((s) => s.bootstrap);
  const refreshInbox = useMailStore((s) => s.refreshInbox);
  const updateSyncStatus = useMailStore((s) => s.updateSyncStatus);
  const setClassifierProgress = useMailStore((s) => s.setClassifierProgress);
  const setUpdateProgress = useMailStore((s) => s.setUpdateProgress);
  const setHoveredLinkUrl = useMailStore((s) => s.setHoveredLinkUrl);
  const bootError = useMailStore((s) => s.bootError);
  const composer = useMailStore((s) => s.composer);

  const gPrefixUntilRef = useRef<number>(0);
  const [listWidth, setListWidth] = useState<number>(readSavedListWidth);
  const [isResizing, setIsResizing] = useState(false);

  const handleResizeStart = (e: React.MouseEvent<HTMLHRElement>) => {
    e.preventDefault();
    setIsResizing(true);
    const startX = e.clientX;
    const startWidth = listWidth;

    const handleMove = (moveEvent: MouseEvent) => {
      const next = Math.min(
        MAX_LIST_WIDTH,
        Math.max(MIN_LIST_WIDTH, startWidth + (moveEvent.clientX - startX)),
      );
      setListWidth(next);
    };

    const handleUp = (upEvent: MouseEvent) => {
      const finalWidth = Math.min(
        MAX_LIST_WIDTH,
        Math.max(MIN_LIST_WIDTH, startWidth + (upEvent.clientX - startX)),
      );
      setListWidth(finalWidth);
      setIsResizing(false);
      try {
        window.localStorage.setItem(LIST_WIDTH_STORAGE_KEY, String(Math.round(finalWidth)));
      } catch {
        // Ignore storage errors
      }
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  };

  useEffect(() => {
    void bootstrap();

    const unsubThreads = window.mail.onThreadsChanged(() => {
      void refreshInbox();
    });
    const unsubSyncStatus = window.mail.onSyncStatusChanged((status) => {
      updateSyncStatus(status);
    });
    const unsubClassifierProgress = window.mail.onClassifierProgress((progress) => {
      setClassifierProgress(progress);
    });
    const unsubUpdateAvailable = window.mail.onUpdateAvailable((info) => {
      useMailStore.getState().receiveBackgroundUpdate(info);
    });
    const unsubOpenUpdatePrompt = window.mail.onOpenUpdatePromptRequested((info) => {
      useMailStore.getState().openUpdatePrompt(info);
    });
    const unsubUpdateProgress = window.mail.onUpdateProgress((progress) => {
      setUpdateProgress(progress);
    });
    const unsubLinkHover = window.mail.onLinkHoverChanged((url) => {
      setHoveredLinkUrl(url);
    });
    const unsubFocusThread = window.mail.onFocusThreadRequested((threadId) => {
      void (async () => {
        const st = useMailStore.getState();
        // If filtered to a different account than the notified thread, switch to unified inbox first.
        if (st.selectedAccountId !== null) {
          const detail = await window.mail.getThreadDetail(threadId);
          if (detail && detail.accountId !== st.selectedAccountId) {
            await st.selectAccount(null);
          }
        }
        useMailStore.getState().setActiveView('inbox');
        await useMailStore.getState().selectThread(threadId);
      })();
    });

    const unsubMailto = window.mail.onMailtoRequested((payload) => {
      useMailStore.getState().openMailtoComposer(payload);
    });

    const handleOnline = () => {
      void useMailStore.getState().checkForUpdates();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('online', handleOnline);
      unsubThreads();
      unsubSyncStatus();
      unsubClassifierProgress();
      unsubUpdateAvailable();
      unsubOpenUpdatePrompt();
      unsubUpdateProgress();
      unsubLinkHover();
      unsubFocusThread();
      unsubMailto();
    };
  }, [
    bootstrap,
    refreshInbox,
    updateSyncStatus,
    setClassifierProgress,
    setUpdateProgress,
    setHoveredLinkUrl,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const state = useMailStore.getState();

      // Cmd+K / Ctrl+K toggles Command Palette even when focus is inside inputs.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        gPrefixUntilRef.current = 0;
        state.setShowCommandPalette(!state.showCommandPalette);
        return;
      }

      // Cmd+J / Ctrl+J toggles Mino Agent (Ask Inbox & Agent Rules).
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        gPrefixUntilRef.current = 0;
        state.setShowAgentModal(!state.showAgentModal);
        return;
      }

      // Cmd+, / Ctrl+, opens Settings.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === ',') {
        event.preventDefault();
        gPrefixUntilRef.current = 0;
        state.setShowSettingsModal(!state.showSettingsModal);
        return;
      }

      // Cmd+P / Ctrl+P prints the currently selected conversation when no modal is blocking.
      const isModalComposerOpen = state.composer !== null && state.composer.inlineThreadId === null;
      const isModalBlocking =
        state.showCommandPalette ||
        state.showAccountModal ||
        state.showSettingsModal ||
        state.showAgentModal ||
        state.showPaperCutModal ||
        isModalComposerOpen;
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'p' &&
        state.selectedThreadId !== null &&
        !isModalBlocking
      ) {
        event.preventDefault();
        gPrefixUntilRef.current = 0;
        void state.printThread(state.selectedThreadId);
        return;
      }

      // Escape works everywhere unless already handled (e.g. ReaderPane popovers).
      if (event.key === 'Escape') {
        if (event.defaultPrevented) {
          return;
        }
        gPrefixUntilRef.current = 0;
        if (state.showCommandPalette) {
          event.preventDefault();
          state.setShowCommandPalette(false);
          return;
        }
        if (state.showAccountModal) {
          event.preventDefault();
          state.setShowAccountModal(false);
          return;
        }
        if (isEditableTarget(event.target) && event.target instanceof HTMLElement) {
          event.target.blur();
          return;
        }
        if (state.expandedStackKey !== null) {
          event.preventDefault();
          state.collapseStack();
          return;
        }
        if (state.selectedThreadIds.length > 0) {
          event.preventDefault();
          state.clearMultiSelect();
          return;
        }
        if (state.selectedThreadId !== null) {
          event.preventDefault();
          void state.selectThread(null);
          return;
        }
        return;
      }

      // Do not process single-key shortcuts while modals are open or while typing in an editable element.
      if (isModalBlocking || isEditableTarget(event.target)) {
        return;
      }

      // Ignore browser/OS modifier combos.
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const lower = event.key.toLowerCase();
      const now = Date.now();
      const isGChord = now <= gPrefixUntilRef.current;

      // Consume any pending 'g' chord before handling other keys.
      if (isGChord) {
        gPrefixUntilRef.current = 0;
        if (!event.shiftKey && lower === 'i') {
          event.preventDefault();
          state.setActiveView('inbox');
          return;
        }
        if (!event.shiftKey && (lower === 's' || lower === 'f')) {
          event.preventDefault();
          state.setActiveView('starred');
          return;
        }
        if (!event.shiftKey && lower === 't') {
          event.preventDefault();
          state.setActiveView('sent');
          return;
        }
        if (!event.shiftKey && lower === 'a') {
          event.preventDefault();
          state.setActiveView('archive');
          return;
        }
        if (!event.shiftKey && lower === 'z') {
          event.preventDefault();
          state.setActiveView('snoozed');
          return;
        }
        if (!event.shiftKey && lower === 'j') {
          event.preventDefault();
          state.setActiveView('spam');
          return;
        }
        if (!event.shiftKey && lower === 'd') {
          event.preventDefault();
          state.setActiveView('trash');
          return;
        }
      }

      // Start 'g' navigation chord (1000ms window).
      if (!event.shiftKey && lower === 'g') {
        event.preventDefault();
        gPrefixUntilRef.current = now + 1000;
        return;
      }

      gPrefixUntilRef.current = 0;

      const displayRows = buildInboxDisplayRows({
        activeView: state.activeView,
        searchQuery: state.searchQuery,
        searchResults: state.searchResults,
        personalThreads: state.personalThreads,
        stackGroups: state.stackGroups,
        starredThreads: state.starredThreads,
        folderThreads: state.folderThreads,
        expandedStackKey: state.expandedStackKey,
        stacksMeta: state.stacksMeta,
      });
      const focusableRows = displayRows.filter(isFocusableRow);

      const focusedIdx = state.focusedRowKey
        ? focusableRows.findIndex((row) => row.key === state.focusedRowKey)
        : -1;
      const focusedRow = focusedIdx >= 0 ? focusableRows[focusedIdx] : null;
      const focusedStack = focusedRow ? getRowStack(focusedRow) : null;
      const focusedThread = focusedRow ? getRowThread(focusedRow) : null;

      const threadById = buildThreadMap(state);
      const selectedThread =
        state.selectedThreadId !== null ? (threadById.get(state.selectedThreadId) ?? null) : null;
      const singleTargetThread = focusedThread ?? selectedThread;
      const targetThreadIds =
        state.selectedThreadIds.length > 0
          ? state.selectedThreadIds
          : singleTargetThread
            ? [singleTargetThread.id]
            : [];

      const getNextFocusKeyAfterRemoval = (): string | null => {
        if (focusedIdx < 0) {
          return null;
        }
        return focusableRows[focusedIdx + 1]?.key ?? focusableRows[focusedIdx - 1]?.key ?? null;
      };

      // Trash: '#' or Shift+3
      if (event.key === '#' || (event.shiftKey && event.code === 'Digit3')) {
        if (targetThreadIds.length === 0 || state.activeView === 'trash') {
          return;
        }
        event.preventDefault();
        if (state.selectedThreadIds.length === 0 && focusedThread) {
          state.setFocusedRowKey(getNextFocusKeyAfterRemoval());
        }
        void state.trashThreads(targetThreadIds);
        return;
      }

      // Search: '/'
      if (event.key === '/') {
        event.preventDefault();
        state.setActiveView('search');
        window.requestAnimationFrame(() => {
          const input = document.querySelector<HTMLInputElement>('[data-search-input]');
          input?.focus();
          input?.select();
        });
        return;
      }

      if (event.shiftKey) {
        return;
      }

      switch (lower) {
        case 'j':
        case 'k': {
          if (focusableRows.length === 0) {
            return;
          }
          event.preventDefault();
          if (
            document.activeElement instanceof HTMLElement &&
            !isEditableTarget(document.activeElement)
          ) {
            document.activeElement.blur();
          }

          let currentIdx = focusedIdx;
          if (currentIdx < 0 && state.selectedThreadId !== null) {
            currentIdx = focusableRows.findIndex(
              (row) => getRowThread(row)?.id === state.selectedThreadId,
            );
          }

          const nextIdx =
            lower === 'j'
              ? currentIdx < 0
                ? 0
                : Math.min(focusableRows.length - 1, currentIdx + 1)
              : currentIdx < 0
                ? focusableRows.length - 1
                : Math.max(0, currentIdx - 1);

          state.setFocusedRowKey(focusableRows[nextIdx].key);
          return;
        }

        case 'enter':
        case 'o': {
          if (lower === 'enter' && event.target instanceof HTMLElement) {
            const interactive = event.target.closest('button, a');
            if (interactive && !interactive.closest('aside')) {
              return;
            }
          }
          if (!focusedRow) {
            return;
          }
          event.preventDefault();
          if (focusedStack) {
            state.toggleStack(focusedStack.key);
          } else if (focusedThread) {
            void state.selectThread(focusedThread.id);
          }
          return;
        }

        case 'e': {
          if (state.activeView === 'trash' || state.activeView === 'archive') {
            return;
          }
          if (state.selectedThreadIds.length > 0) {
            event.preventDefault();
            void state.archiveThreads(state.selectedThreadIds);
            return;
          }
          if (focusedStack) {
            event.preventDefault();
            state.setFocusedRowKey(getNextFocusKeyAfterRemoval());
            void state.archiveStack(focusedStack.key);
            return;
          }
          if (singleTargetThread) {
            event.preventDefault();
            if (focusedThread) {
              state.setFocusedRowKey(getNextFocusKeyAfterRemoval());
            }
            void state.archiveThreads([singleTargetThread.id]);
          }
          return;
        }

        case 'h': {
          if (
            state.activeView === 'trash' ||
            state.activeView === 'spam' ||
            state.activeView === 'snoozed' ||
            targetThreadIds.length === 0
          ) {
            return;
          }
          event.preventDefault();
          if (state.selectedThreadIds.length === 0 && focusedThread) {
            state.setFocusedRowKey(getNextFocusKeyAfterRemoval());
          }
          const tomorrowPreset = getSnoozePresets()[1];
          if (tomorrowPreset) {
            void state.snoozeThreads(targetThreadIds, tomorrowPreset.getTimestamp());
          }
          return;
        }

        case 's': {
          if (targetThreadIds.length === 0) {
            return;
          }
          event.preventDefault();
          const targets = targetThreadIds
            .map((id) => threadById.get(id))
            .filter((t): t is ThreadListItem => t !== undefined);
          const allStarred = targets.length > 0 && targets.every((t) => t.isStarred);
          void state.starThreads(targetThreadIds, !allStarred);
          return;
        }

        case 'u': {
          if (targetThreadIds.length === 0) {
            return;
          }
          event.preventDefault();
          const targets = targetThreadIds
            .map((id) => threadById.get(id))
            .filter((t): t is ThreadListItem => t !== undefined);
          const anyUnread = targets.some((t) => t.unreadCount > 0);
          void state.markThreadsRead(targetThreadIds, anyUnread);
          return;
        }

        case 'x': {
          if (!singleTargetThread) {
            return;
          }
          event.preventDefault();
          state.toggleMultiSelect(singleTargetThread.id);
          return;
        }

        case 'm': {
          if (state.selectedThreadId !== null) {
            event.preventDefault();
            state.requestMovePopover();
          } else if (focusedThread) {
            event.preventDefault();
            void state.selectThread(focusedThread.id);
            state.requestMovePopover();
          }
          return;
        }

        case 'z': {
          if (state.toast?.undoable && state.toast.actionId) {
            event.preventDefault();
            void state.undoLastAction();
          }
          return;
        }

        case 'c': {
          event.preventDefault();
          state.openNewComposer();
          return;
        }

        case 'r':
        case 'a':
        case 'f': {
          const targetDetail = singleTargetThread
            ? state.threadDetails[singleTargetThread.id]
            : state.selectedThreadId !== null
              ? state.threadDetails[state.selectedThreadId]
              : undefined;
          const latestMsgId =
            targetDetail && targetDetail.messages.length > 0
              ? targetDetail.messages[targetDetail.messages.length - 1].id
              : singleTargetThread?.latestMessageId;
          if (!latestMsgId) {
            return;
          }
          event.preventDefault();
          const mode = lower === 'r' ? 'reply' : lower === 'a' ? 'reply-all' : 'forward';
          void state.openReplyComposer(latestMsgId, mode);
          return;
        }

        default:
          return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  return (
    <div
      className={`flex h-screen flex-col overflow-hidden bg-chrome text-neutral-900 dark:text-[#EDEDEF] ${
        isResizing ? 'select-none cursor-col-resize' : ''
      }`}
    >
      <TopBar />

      {bootError && (
        <div
          role="alert"
          className="shrink-0 border-b border-red-200 bg-red-50 px-4 py-1.5 text-[12px] text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          {bootError}
        </div>
      )}

      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        <MessageList width={listWidth} />
        {/* Subtle Linear resizable pane divider */}
        <hr
          aria-orientation="vertical"
          aria-label="Resize message list"
          aria-valuemin={MIN_LIST_WIDTH}
          aria-valuemax={MAX_LIST_WIDTH}
          aria-valuenow={listWidth}
          tabIndex={0}
          onMouseDown={handleResizeStart}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const delta = e.key === 'ArrowRight' ? 16 : -16;
              const next = Math.min(MAX_LIST_WIDTH, Math.max(MIN_LIST_WIDTH, listWidth + delta));
              setListWidth(next);
              try {
                window.localStorage.setItem(LIST_WIDTH_STORAGE_KEY, String(next));
              } catch {
                // Ignore
              }
            }
          }}
          onDoubleClick={() => {
            setListWidth(DEFAULT_LIST_WIDTH);
            try {
              window.localStorage.setItem(LIST_WIDTH_STORAGE_KEY, String(DEFAULT_LIST_WIDTH));
            } catch {
              // Ignore
            }
          }}
          className={`relative z-20 -ml-[2px] h-auto w-[5px] shrink-0 cursor-col-resize border-0 bg-transparent outline-none focus-visible:bg-accent/35 ${
            isResizing ? 'after:bg-accent' : 'hover:after:bg-accent/55 after:bg-transparent'
          } after:pointer-events-none after:absolute after:inset-y-0 after:left-[2px] after:w-px after:transition-colors`}
        />
        <ReaderPane />
      </main>

      <AccountSetupModal />
      <SettingsModal />
      <AgentModal />
      <PaperCutModal />
      {composer && composer.inlineThreadId === null && <Composer variant="modal" />}
      <CommandPalette />
      <UndoToast />
    </div>
  );
}
