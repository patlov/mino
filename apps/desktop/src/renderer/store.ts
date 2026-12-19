import { create } from 'zustand';
import type {
  AccountSummary,
  HealthResponse,
  MessageDetail,
  MessageListItem,
  SyncStatus,
} from '../shared/ipc.js';

export type ActiveView = 'inbox' | 'starred' | 'search';

export interface MailStoreState {
  accounts: AccountSummary[];
  selectedAccountId: string | null;
  activeView: ActiveView;
  searchQuery: string;
  messages: MessageListItem[];
  selectedMessageId: number | null;
  messageDetails: Record<number, MessageDetail>;
  loadingDetailId: number | null;
  syncStatuses: Record<string, SyncStatus>;
  showAccountModal: boolean;
  hoveredLinkUrl: string;
  health: HealthResponse | null;
  bootError: string | null;

  bootstrap: () => Promise<void>;
  refreshAccounts: () => Promise<void>;
  refreshMessages: () => Promise<void>;
  selectAccount: (id: string | null) => Promise<void>;
  setActiveView: (view: ActiveView) => void;
  setSearchQuery: (query: string) => void;
  selectMessage: (id: number | null) => Promise<void>;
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
  messages: [],
  selectedMessageId: null,
  messageDetails: {},
  loadingDetailId: null,
  syncStatuses: {},
  showAccountModal: false,
  hoveredLinkUrl: '',
  health: null,
  bootError: null,

  bootstrap: async () => {
    try {
      const selectedAccountId = get().selectedAccountId;
      const [health, accounts, statuses, messages] = await Promise.all([
        window.mail.getHealth(),
        window.mail.listAccounts(),
        window.mail.getSyncStatus(),
        window.mail.listInboxMessages(selectedAccountId),
      ]);

      const validSelectedAccountId =
        selectedAccountId && accounts.some((a) => a.id === selectedAccountId)
          ? selectedAccountId
          : null;

      set({
        health,
        accounts,
        selectedAccountId: validSelectedAccountId,
        syncStatuses: toStatusMap(statuses),
        messages,
        bootError: null,
      });

      const currentSelectedMessageId = get().selectedMessageId;
      if (
        currentSelectedMessageId !== null &&
        !messages.some((m) => m.id === currentSelectedMessageId)
      ) {
        set({ selectedMessageId: null });
      }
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

    await get().refreshMessages();
  },

  refreshMessages: async () => {
    const selectedAccountId = get().selectedAccountId;
    const messages = await window.mail.listInboxMessages(selectedAccountId);

    // Guard against stale response if account changed while in flight.
    if (get().selectedAccountId !== selectedAccountId) {
      return;
    }

    const currentSelectedId = get().selectedMessageId;
    const stillExists =
      currentSelectedId !== null && messages.some((m) => m.id === currentSelectedId);

    set({
      messages,
      selectedMessageId: stillExists ? currentSelectedId : null,
    });
  },

  selectAccount: async (id) => {
    set({
      selectedAccountId: id,
      selectedMessageId: null,
      hoveredLinkUrl: '',
    });
    await get().refreshMessages();
  },

  setActiveView: (view) => {
    set({ activeView: view });
  },

  setSearchQuery: (query) => {
    set({ searchQuery: query });
  },

  selectMessage: async (id) => {
    set({
      selectedMessageId: id,
      hoveredLinkUrl: '',
    });

    if (id === null) {
      set({ loadingDetailId: null });
      return;
    }

    const cached = get().messageDetails[id];
    if (cached) {
      set({ loadingDetailId: null });
      return;
    }

    set({ loadingDetailId: id });
    try {
      const detail = await window.mail.getMessageDetail(id);
      set((state) => ({
        messageDetails: detail ? { ...state.messageDetails, [id]: detail } : state.messageDetails,
        loadingDetailId: state.loadingDetailId === id ? null : state.loadingDetailId,
      }));
    } catch {
      set((state) => ({
        loadingDetailId: state.loadingDetailId === id ? null : state.loadingDetailId,
      }));
    }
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
