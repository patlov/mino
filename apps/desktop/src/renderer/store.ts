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

export interface MailStoreState {
  accounts: AccountSummary[];
  selectedAccountId: string | null;
  activeView: ActiveView;
  searchQuery: string;
  stacksMeta: StackRow[];
  personalThreads: ThreadListItem[];
  stackGroups: StackGroupItem[];
  expandedStackKey: string | null;
  selectedThreadId: number | null;
  threadDetails: Record<number, ThreadDetail>;
  loadingThreadId: number | null;
  syncStatuses: Record<string, SyncStatus>;
  showAccountModal: boolean;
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
  selectThread: (threadId: number | null) => Promise<void>;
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

function threadExistsInInbox(
  threadId: number,
  personalThreads: ThreadListItem[],
  stackGroups: StackGroupItem[],
): boolean {
  if (personalThreads.some((t) => t.id === threadId)) {
    return true;
  }
  return stackGroups.some((group) => group.threads.some((t) => t.id === threadId));
}

export const useMailStore = create<MailStoreState>((set, get) => ({
  accounts: [],
  selectedAccountId: null,
  activeView: 'inbox',
  searchQuery: '',
  stacksMeta: [],
  personalThreads: [],
  stackGroups: [],
  expandedStackKey: null,
  selectedThreadId: null,
  threadDetails: {},
  loadingThreadId: null,
  syncStatuses: {},
  showAccountModal: false,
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
    const inbox = await window.mail.listInboxThreads(selectedAccountId);

    // Guard against stale response if account changed while in flight.
    if (get().selectedAccountId !== selectedAccountId) {
      return;
    }

    const currentSelectedId = get().selectedThreadId;
    const currentExpandedKey = get().expandedStackKey;

    const stillExists =
      currentSelectedId !== null &&
      threadExistsInInbox(currentSelectedId, inbox.personal, inbox.stacks);
    const expandedStillExists =
      currentExpandedKey !== null && inbox.stacks.some((s) => s.key === currentExpandedKey);

    set((state) => {
      // Keep only the currently selected thread detail in cache so newly synced replies
      // to other previously opened threads are always loaded fresh when reopened.
      const nextDetails: Record<number, ThreadDetail> = {};
      if (stillExists && currentSelectedId !== null && state.threadDetails[currentSelectedId]) {
        nextDetails[currentSelectedId] = state.threadDetails[currentSelectedId];
      }
      return {
        personalThreads: inbox.personal,
        stackGroups: inbox.stacks,
        selectedThreadId: stillExists ? currentSelectedId : null,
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
      expandedStackKey: null,
      hoveredLinkUrl: '',
    });
    await get().refreshInbox();
  },

  setActiveView: (view) => {
    set({ activeView: view });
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
