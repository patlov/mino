import { create } from 'zustand';
import type {
  AccountSummary,
  HealthResponse,
  MoveSenderInput,
  StackGroupItem,
  StackRow,
  SyncStatus,
  ThreadDetail,
  ThreadListItem,
} from '../shared/ipc.js';

export type ActiveView = 'inbox' | 'starred' | 'search';

export interface ToastState {
  id: string;
  actionId?: string;
  label: string;
  undoable: boolean;
  expiresAt: number;
}

const TOAST_WINDOW_MS = 10_000;

export interface MailStoreState {
  accounts: AccountSummary[];
  selectedAccountId: string | null;
  activeView: ActiveView;
  searchQuery: string;
  stacksMeta: StackRow[];
  personalThreads: ThreadListItem[];
  stackGroups: StackGroupItem[];
  starredThreads: ThreadListItem[];
  expandedStackKey: string | null;
  focusedRowKey: string | null;
  selectedThreadId: number | null;
  selectedThreadIds: number[];
  threadDetails: Record<number, ThreadDetail>;
  loadingThreadId: number | null;
  syncStatuses: Record<string, SyncStatus>;
  showAccountModal: boolean;
  showCommandPalette: boolean;
  movePopoverNonce: number;
  toast: ToastState | null;
  outboxCount: number;
  hoveredLinkUrl: string;
  health: HealthResponse | null;
  bootError: string | null;

  bootstrap: () => Promise<void>;
  refreshAccounts: () => Promise<void>;
  refreshInbox: () => Promise<void>;
  selectAccount: (id: string | null) => Promise<void>;
  setActiveView: (view: ActiveView) => void;
  setSearchQuery: (query: string) => void;
  toggleStack: (key: string) => void;
  collapseStack: () => void;
  setFocusedRowKey: (key: string | null) => void;
  selectThread: (threadId: number | null) => Promise<void>;
  toggleMultiSelect: (threadId: number) => void;
  clearMultiSelect: () => void;
  setShowCommandPalette: (open: boolean) => void;
  requestMovePopover: () => void;
  showToast: (label: string, actionId?: string, undoable?: boolean) => void;
  dismissToast: () => void;
  archiveThreads: (threadIds: number[]) => Promise<void>;
  starThreads: (threadIds: number[], starred: boolean) => Promise<void>;
  markThreadsRead: (threadIds: number[], read: boolean) => Promise<void>;
  trashThreads: (threadIds: number[]) => Promise<void>;
  archiveStack: (stackKey: string) => Promise<void>;
  markStackRead: (stackKey: string) => Promise<void>;
  undoLastAction: () => Promise<void>;
  moveSenderToBucket: (input: MoveSenderInput) => Promise<void>;
  rerunClassifier: () => Promise<void>;
  triggerSync: (accountId?: string) => Promise<void>;
  setShowAccountModal: (open: boolean) => void;
  setHoveredLinkUrl: (url: string) => void;
  updateSyncStatus: (status: SyncStatus) => void;
}

function toStatusMap(statuses: SyncStatus[]): Record<string, SyncStatus> {
  const map: Record<string, SyncStatus> = {};
  for (const status of statuses) {
    map[status.accountId] = status;
  }
  return map;
}

export const useMailStore = create<MailStoreState>((set, get) => ({
  accounts: [],
  selectedAccountId: null,
  activeView: 'inbox',
  searchQuery: '',
  stacksMeta: [],
  personalThreads: [],
  stackGroups: [],
  starredThreads: [],
  expandedStackKey: null,
  focusedRowKey: null,
  selectedThreadId: null,
  selectedThreadIds: [],
  threadDetails: {},
  loadingThreadId: null,
  syncStatuses: {},
  showAccountModal: false,
  showCommandPalette: false,
  movePopoverNonce: 0,
  toast: null,
  outboxCount: 0,
  hoveredLinkUrl: '',
  health: null,
  bootError: null,

  bootstrap: async () => {
    try {
      const selectedAccountId = get().selectedAccountId;
      const [health, stacksMeta, accounts, statuses] = await Promise.all([
        window.mail.getHealth(),
        window.mail.listStacks(),
        window.mail.listAccounts(),
        window.mail.getSyncStatus(),
      ]);

      const validSelectedAccountId =
        selectedAccountId && accounts.some((a) => a.id === selectedAccountId)
          ? selectedAccountId
          : null;

      set({
        health,
        stacksMeta,
        accounts,
        selectedAccountId: validSelectedAccountId,
        syncStatuses: toStatusMap(statuses),
        bootError: null,
      });

      await get().refreshInbox();
    } catch (err) {
      set({
        bootError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  refreshAccounts: async () => {
    const selectedAccountId = get().selectedAccountId;
    const [accounts, statuses] = await Promise.all([
      window.mail.listAccounts(),
      window.mail.getSyncStatus(),
    ]);

    const nextSelectedAccountId =
      selectedAccountId && accounts.some((a) => a.id === selectedAccountId)
        ? selectedAccountId
        : null;

    set({
      accounts,
      selectedAccountId: nextSelectedAccountId,
      syncStatuses: toStatusMap(statuses),
    });

    await get().refreshInbox();
  },

  refreshInbox: async () => {
    const selectedAccountId = get().selectedAccountId;
    const [inbox, starredThreads, outboxCount] = await Promise.all([
      window.mail.listInboxThreads(selectedAccountId),
      window.mail.listStarredThreads(selectedAccountId),
      window.mail.getOutboxCount(),
    ]);

    // Guard against stale response if account changed while in flight.
    if (get().selectedAccountId !== selectedAccountId) {
      return;
    }

    const currentSelectedId = get().selectedThreadId;
    const currentExpandedKey = get().expandedStackKey;
    const activeView = get().activeView;

    const visibleIds = new Set<number>();
    if (activeView === 'starred') {
      for (const t of starredThreads) visibleIds.add(t.id);
    } else if (activeView === 'search') {
      for (const t of inbox.personal) visibleIds.add(t.id);
      for (const g of inbox.stacks) {
        for (const t of g.threads) visibleIds.add(t.id);
      }
      for (const t of starredThreads) visibleIds.add(t.id);
    } else {
      for (const t of inbox.personal) visibleIds.add(t.id);
      for (const g of inbox.stacks) {
        for (const t of g.threads) visibleIds.add(t.id);
      }
    }

    const stillExists = currentSelectedId !== null && visibleIds.has(currentSelectedId);
    const expandedStillExists =
      currentExpandedKey !== null && inbox.stacks.some((s) => s.key === currentExpandedKey);

    set((state) => {
      // Keep only the currently selected thread detail in cache so newly synced replies
      // to other previously opened threads are always loaded fresh when reopened.
      const nextDetails: Record<number, ThreadDetail> = {};
      if (stillExists && currentSelectedId !== null && state.threadDetails[currentSelectedId]) {
        nextDetails[currentSelectedId] = state.threadDetails[currentSelectedId];
      }
      const nextSelectedIds = state.selectedThreadIds.filter((id) => visibleIds.has(id));
      return {
        personalThreads: inbox.personal,
        stackGroups: inbox.stacks,
        starredThreads,
        outboxCount,
        selectedThreadId: stillExists ? currentSelectedId : null,
        selectedThreadIds: nextSelectedIds,
        expandedStackKey: expandedStillExists ? currentExpandedKey : null,
        threadDetails: nextDetails,
      };
    });

    if (stillExists && currentSelectedId !== null) {
      const hasCached = Boolean(get().threadDetails[currentSelectedId]);
      const isLoadingSelected = get().loadingThreadId === currentSelectedId;
      if (hasCached || isLoadingSelected) {
        try {
          const refreshed = await window.mail.getThreadDetail(currentSelectedId);
          set((state) => ({
            threadDetails: refreshed
              ? { ...state.threadDetails, [currentSelectedId]: refreshed }
              : state.threadDetails,
            loadingThreadId:
              state.loadingThreadId === currentSelectedId ? null : state.loadingThreadId,
          }));
        } catch {
          set((state) => ({
            loadingThreadId:
              state.loadingThreadId === currentSelectedId ? null : state.loadingThreadId,
          }));
        }
      }
    }
  },

  selectAccount: async (id) => {
    set({
      selectedAccountId: id,
      selectedThreadId: null,
      selectedThreadIds: [],
      focusedRowKey: null,
      expandedStackKey: null,
      hoveredLinkUrl: '',
    });
    await get().refreshInbox();
  },

  setActiveView: (view) => {
    set({ activeView: view, focusedRowKey: null, selectedThreadIds: [] });
  },

  setSearchQuery: (query) => {
    set({ searchQuery: query });
  },

  toggleStack: (key) => {
    set((state) => ({
      expandedStackKey: state.expandedStackKey === key ? null : key,
    }));
  },

  collapseStack: () => {
    set({ expandedStackKey: null });
  },

  setFocusedRowKey: (key) => {
    set({ focusedRowKey: key });
  },

  selectThread: async (threadId) => {
    set({
      selectedThreadId: threadId,
      hoveredLinkUrl: '',
    });

    if (threadId === null) {
      set({ loadingThreadId: null });
      return;
    }

    const cached = get().threadDetails[threadId];
    if (cached) {
      set({ loadingThreadId: null });
      return;
    }

    set({ loadingThreadId: threadId });
    try {
      const detail = await window.mail.getThreadDetail(threadId);
      set((state) => ({
        threadDetails: detail
          ? { ...state.threadDetails, [threadId]: detail }
          : state.threadDetails,
        loadingThreadId: state.loadingThreadId === threadId ? null : state.loadingThreadId,
      }));
    } catch {
      set((state) => ({
        loadingThreadId: state.loadingThreadId === threadId ? null : state.loadingThreadId,
      }));
    }
  },

  toggleMultiSelect: (threadId) => {
    set((state) => {
      const exists = state.selectedThreadIds.includes(threadId);
      return {
        selectedThreadIds: exists
          ? state.selectedThreadIds.filter((id) => id !== threadId)
          : [...state.selectedThreadIds, threadId],
      };
    });
  },

  clearMultiSelect: () => {
    set({ selectedThreadIds: [] });
  },

  setShowCommandPalette: (open) => {
    set({ showCommandPalette: open });
  },

  requestMovePopover: () => {
    set((state) => ({ movePopoverNonce: state.movePopoverNonce + 1 }));
  },

  showToast: (label, actionId, undoable = false) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    set({
      toast: {
        id,
        actionId,
        label,
        undoable: Boolean(undoable && actionId),
        expiresAt: Date.now() + TOAST_WINDOW_MS,
      },
    });
  },

  dismissToast: () => {
    set({ toast: null });
  },

  archiveThreads: async (threadIds) => {
    if (threadIds.length === 0) {
      return;
    }
    const res = await window.mail.archiveThreads(threadIds);
    const removedSet = new Set(threadIds);
    set((state) => ({
      selectedThreadIds: state.selectedThreadIds.filter((id) => !removedSet.has(id)),
    }));
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  starThreads: async (threadIds, starred) => {
    if (threadIds.length === 0) {
      return;
    }
    const res = await window.mail.starThreads(threadIds, starred);
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  markThreadsRead: async (threadIds, read) => {
    if (threadIds.length === 0) {
      return;
    }
    const res = await window.mail.markThreadsRead(threadIds, read);
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  trashThreads: async (threadIds) => {
    if (threadIds.length === 0) {
      return;
    }
    const res = await window.mail.trashThreads(threadIds);
    const removedSet = new Set(threadIds);
    set((state) => ({
      selectedThreadIds: state.selectedThreadIds.filter((id) => !removedSet.has(id)),
    }));
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  archiveStack: async (stackKey) => {
    const selectedAccountId = get().selectedAccountId;
    const stackThreadIds = new Set(
      get()
        .stackGroups.find((g) => g.key === stackKey)
        ?.threads.map((t) => t.id) ?? [],
    );
    const res = await window.mail.archiveStack(stackKey, selectedAccountId);
    if (stackThreadIds.size > 0) {
      set((state) => ({
        selectedThreadIds: state.selectedThreadIds.filter((id) => !stackThreadIds.has(id)),
      }));
    }
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  markStackRead: async (stackKey) => {
    const selectedAccountId = get().selectedAccountId;
    const res = await window.mail.markStackRead(stackKey, selectedAccountId);
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  undoLastAction: async () => {
    const currentToast = get().toast;
    if (!currentToast?.undoable || !currentToast.actionId) {
      return;
    }
    if (Date.now() > currentToast.expiresAt) {
      set({ toast: null });
      return;
    }
    const res = await window.mail.undoAction(currentToast.actionId);
    if (res.ok) {
      const undoLabel = res.label
        ? res.label.toLowerCase().startsWith('undid')
          ? res.label
          : `Undid ${res.label}`
        : `Undid ${currentToast.label}`;
      get().showToast(undoLabel, undefined, false);
    } else {
      get().dismissToast();
    }
    await get().refreshInbox();
  },

  moveSenderToBucket: async (input) => {
    await window.mail.moveSenderToBucket(input);
    const currentSelectedId = get().selectedThreadId;
    set({
      threadDetails: {},
      loadingThreadId: currentSelectedId,
    });
    await get().refreshInbox();
  },

  rerunClassifier: async () => {
    await window.mail.rerunClassifier();
    const currentSelectedId = get().selectedThreadId;
    set({
      threadDetails: {},
      loadingThreadId: currentSelectedId,
    });
    await get().refreshInbox();
  },

  triggerSync: async (accountId) => {
    const targetAccountId = accountId ?? get().selectedAccountId ?? undefined;
    await window.mail.triggerSync(targetAccountId);
  },

  setShowAccountModal: (open) => {
    set({ showAccountModal: open });
  },

  setHoveredLinkUrl: (url) => {
    set({ hoveredLinkUrl: url });
  },

  updateSyncStatus: (status) => {
    set((state) => ({
      syncStatuses: {
        ...state.syncStatuses,
        [status.accountId]: status,
      },
    }));
  },
}));
