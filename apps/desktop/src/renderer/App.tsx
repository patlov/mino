import { useEffect, useRef } from 'react';
import type { ThreadListItem } from '../shared/ipc.js';
import { AccountSetupModal } from './components/AccountSetupModal.js';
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
  return byId;
}

export function App() {
  const bootstrap = useMailStore((s) => s.bootstrap);
  const refreshInbox = useMailStore((s) => s.refreshInbox);
  const updateSyncStatus = useMailStore((s) => s.updateSyncStatus);
  const setHoveredLinkUrl = useMailStore((s) => s.setHoveredLinkUrl);
  const bootError = useMailStore((s) => s.bootError);
  const composer = useMailStore((s) => s.composer);

  const gPrefixUntilRef = useRef<number>(0);

  useEffect(() => {
    void bootstrap();

    const unsubThreads = window.mail.onThreadsChanged(() => {
      void refreshInbox();
    });
    const unsubSyncStatus = window.mail.onSyncStatusChanged((status) => {
      updateSyncStatus(status);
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

    return () => {
      unsubThreads();
      unsubSyncStatus();
      unsubLinkHover();
      unsubFocusThread();
    };
  }, [bootstrap, refreshInbox, updateSyncStatus, setHoveredLinkUrl]);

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

      // Cmd+, / Ctrl+, opens Settings.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === ',') {
        event.preventDefault();
        gPrefixUntilRef.current = 0;
        state.setShowSettingsModal(!state.showSettingsModal);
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
      const isModalComposerOpen = state.composer !== null && state.composer.inlineThreadId === null;
      if (
        state.showCommandPalette ||
        state.showAccountModal ||
        state.showSettingsModal ||
        state.showPaperCutModal ||
        isModalComposerOpen ||
        isEditableTarget(event.target)
      ) {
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
        if (!event.shiftKey && lower === 's') {
          event.preventDefault();
          state.setActiveView('starred');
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
        if (targetThreadIds.length === 0) {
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
    <div className="flex h-screen flex-col overflow-hidden bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <TopBar />

      {bootError && (
        <div
          role="alert"
          className="shrink-0 border-b border-red-200 bg-red-50 px-4 py-1.5 text-[12px] text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          {bootError}
        </div>
      )}

      <main className="flex min-h-0 flex-1 overflow-hidden">
        <MessageList />
        <ReaderPane />
      </main>

      <AccountSetupModal />
      <SettingsModal />
      <PaperCutModal />
      {composer && composer.inlineThreadId === null && <Composer variant="modal" />}
      <CommandPalette />
      <UndoToast />
    </div>
  );
}
