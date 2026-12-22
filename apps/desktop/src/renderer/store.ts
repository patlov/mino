import { create } from 'zustand';
import type {
  AccountSummary,
  AgentRule,
  AllowedImageSender,
  AppSettings,
  ClassifierProgress,
  ComposeAttachmentInput,
  ComposeMode,
  DraftRecord,
  HealthResponse,
  MailboxFolderView,
  MoveSenderInput,
  PaperCutContext,
  RerunClassifierResult,
  StackGroupItem,
  StackRow,
  SyncStatus,
  TestAiClassifierResult,
  ThreadDetail,
  ThreadListItem,
  UpdateAppSettingsInput,
  UpdateCheckResult,
  UpdateInstallProgress,
} from '../shared/ipc.js';

export type ActiveView = 'inbox' | 'starred' | 'search' | MailboxFolderView;

export function isFolderView(view: ActiveView): view is MailboxFolderView {
  return view === 'sent' || view === 'archive' || view === 'spam' || view === 'trash';
}

export const EMPTY_FOLDER_THREADS: Record<MailboxFolderView, ThreadListItem[]> = {
  sent: [],
  archive: [],
  spam: [],
  trash: [],
};

export interface ComposerState {
  mode: ComposeMode;
  inlineThreadId: number | null;
  draftId?: number;
  accountId: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  inReplyTo: string | null;
  references: string[];
  quotedText: string;
  quotedHtml: string;
  attachments?: ComposeAttachmentInput[];
}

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
  searchResults: ThreadListItem[];
  searchLoading: boolean;
  remoteSearchLoading: boolean;
  remoteSearchStatus: string | null;
  stacksMeta: StackRow[];
  personalThreads: ThreadListItem[];
  stackGroups: StackGroupItem[];
  starredThreads: ThreadListItem[];
  folderThreads: Record<MailboxFolderView, ThreadListItem[]>;
  drafts: DraftRecord[];
  composer: ComposerState | null;
  composerSessionId: number;
  expandedStackKey: string | null;
  focusedRowKey: string | null;
  selectedThreadId: number | null;
  selectedThreadIds: number[];
  threadDetails: Record<number, ThreadDetail>;
  loadingThreadId: number | null;
  syncStatuses: Record<string, SyncStatus>;
  settings: AppSettings | null;
  allowedImageSenders: AllowedImageSender[];
  showAccountModal: boolean;
  showSettingsModal: boolean;
  showAgentModal: boolean;
  agentModalTab: 'ask' | 'rules';
  agentRules: AgentRule[];
  draftingReplyThreadId: number | null;
  showPaperCutModal: boolean;
  paperCutContext: PaperCutContext | null;
  showCommandPalette: boolean;
  movePopoverNonce: number;
  toast: ToastState | null;
  outboxCount: number;
  hoveredLinkUrl: string;
  updateInfo: UpdateCheckResult | null;
  updateProgress: UpdateInstallProgress | null;
  dismissedUpdateVersion: string | null;
  checkingUpdates: boolean;
  classifierProgress: ClassifierProgress | null;
  health: HealthResponse | null;
  bootError: string | null;

  bootstrap: () => Promise<void>;
  refreshAccounts: () => Promise<void>;
  refreshInbox: () => Promise<void>;
  refreshDrafts: () => Promise<void>;
  selectAccount: (id: string | null) => Promise<void>;
  setActiveView: (view: ActiveView) => void;
  setSearchQuery: (query: string) => void;
  runLocalSearch: (query?: string) => Promise<void>;
  runRemoteSearch: () => Promise<void>;
  toggleStack: (key: string) => void;
  collapseStack: () => void;
  setFocusedRowKey: (key: string | null) => void;
  selectThread: (threadId: number | null) => Promise<void>;
  toggleMultiSelect: (threadId: number) => void;
  setMultiSelectedThreads: (threadIds: number[]) => void;
  clearMultiSelect: () => void;
  setShowCommandPalette: (open: boolean) => void;
  requestMovePopover: () => void;
  showToast: (label: string, actionId?: string, undoable?: boolean) => void;
  dismissToast: () => void;
  openNewComposer: () => void;
  openReplyComposer: (messageId: number, mode: 'reply' | 'reply-all' | 'forward') => Promise<void>;
  openSmartDraftReply: (messageId: number, threadId: number, instruction?: string) => Promise<void>;
  openDraftComposer: (draft: DraftRecord) => Promise<void>;
  closeComposer: () => void;
  setComposerDraftId: (draftId: number) => void;
  archiveThreads: (threadIds: number[]) => Promise<void>;
  starThreads: (threadIds: number[], starred: boolean) => Promise<void>;
  markThreadsRead: (threadIds: number[], read: boolean) => Promise<void>;
  trashThreads: (threadIds: number[]) => Promise<void>;
  markThreadsSpam: (threadIds: number[]) => Promise<void>;
  restoreThreadsToInbox: (threadIds: number[]) => Promise<void>;
  archiveStack: (stackKey: string) => Promise<void>;
  markStackRead: (stackKey: string) => Promise<void>;
  undoLastAction: () => Promise<void>;
  moveSenderToBucket: (input: MoveSenderInput) => Promise<void>;
  rerunClassifier: () => Promise<RerunClassifierResult>;
  cancelClassifier: () => Promise<void>;
  testAiClassifier: () => Promise<TestAiClassifierResult>;
  setClassifierProgress: (progress: ClassifierProgress | null) => void;
  triggerSync: (accountId?: string) => Promise<void>;
  setShowAccountModal: (open: boolean) => void;
  setShowSettingsModal: (open: boolean) => void;
  setShowAgentModal: (open: boolean, tab?: 'ask' | 'rules') => void;
  refreshAgentRules: () => Promise<void>;
  openPaperCutModal: () => Promise<void>;
  closePaperCutModal: () => void;
  updateSettings: (input: UpdateAppSettingsInput) => Promise<void>;
  allowImageSender: (address: string) => Promise<void>;
  revokeImageSender: (address: string) => Promise<void>;
  removeAccount: (accountId: string) => Promise<void>;
  setHoveredLinkUrl: (url: string) => void;
  updateSyncStatus: (status: SyncStatus) => void;
  checkForUpdates: () => Promise<UpdateCheckResult | null>;
  installUpdate: () => Promise<{ ok: boolean; error?: string }>;
  setUpdateProgress: (progress: UpdateInstallProgress | null) => void;
  dismissUpdatePill: (version: string) => void;
  openUpdateDownload: () => Promise<void>;
  openUpdateReleasePage: () => Promise<void>;
}

function toStatusMap(statuses: SyncStatus[]): Record<string, SyncStatus> {
  const map: Record<string, SyncStatus> = {};
  for (const status of statuses) {
    map[status.accountId] = status;
  }
  return map;
}

let localSearchNonce = 0;
function isThreadUnreadInState(state: MailStoreState, threadId: number): boolean {
  const cached = state.threadDetails[threadId];
  if (cached?.messages.some((m) => !m.isRead)) {
    return true;
  }
  const inPersonal = state.personalThreads.find((t) => t.id === threadId);
  if (inPersonal) return inPersonal.unreadCount > 0;
  for (const stack of state.stackGroups) {
    const inStack = stack.threads.find((t) => t.id === threadId);
    if (inStack) return inStack.unreadCount > 0;
  }
  const inStarred = state.starredThreads.find((t) => t.id === threadId);
  if (inStarred) return inStarred.unreadCount > 0;
  for (const list of Object.values(state.folderThreads)) {
    const inFolder = list.find((t) => t.id === threadId);
    if (inFolder) return inFolder.unreadCount > 0;
  }
  const inSearch = state.searchResults.find((t) => t.id === threadId);
  if (inSearch) return inSearch.unreadCount > 0;
  return false;
}

function applyReadStateToState(
  state: MailStoreState,
  threadIdSet: ReadonlySet<number>,
  read: boolean,
): Partial<MailStoreState> {
  const updateList = (items: ThreadListItem[]) =>
    items.map((t) =>
      threadIdSet.has(t.id) ? { ...t, unreadCount: read ? 0 : Math.max(1, t.unreadCount) } : t,
    );

  const nextThreadDetails: Record<number, ThreadDetail> = { ...state.threadDetails };
  for (const id of threadIdSet) {
    const detail = nextThreadDetails[id];
    if (detail) {
      nextThreadDetails[id] = {
        ...detail,
        messages: detail.messages.map((m) => ({ ...m, isRead: read })),
      };
    }
  }

  return {
    personalThreads: updateList(state.personalThreads),
    stackGroups: state.stackGroups.map((s) => {
      const nextThreads = updateList(s.threads);
      return {
        ...s,
        threads: nextThreads,
        unreadCount: nextThreads.reduce((acc, t) => acc + t.unreadCount, 0),
      };
    }),
    starredThreads: updateList(state.starredThreads),
    folderThreads: {
      sent: updateList(state.folderThreads.sent),
      archive: updateList(state.folderThreads.archive),
      spam: updateList(state.folderThreads.spam),
      trash: updateList(state.folderThreads.trash),
    },
    searchResults: updateList(state.searchResults),
    threadDetails: nextThreadDetails,
  };
}

let remoteSearchNonce = 0;

export const useMailStore = create<MailStoreState>((set, get) => ({
  accounts: [],
  selectedAccountId: null,
  activeView: 'inbox',
  searchQuery: '',
  searchResults: [],
  searchLoading: false,
  remoteSearchLoading: false,
  remoteSearchStatus: null,
  stacksMeta: [],
  personalThreads: [],
  stackGroups: [],
  starredThreads: [],
  folderThreads: { ...EMPTY_FOLDER_THREADS },
  drafts: [],
  composer: null,
  composerSessionId: 0,
  expandedStackKey: null,
  focusedRowKey: null,
  selectedThreadId: null,
  selectedThreadIds: [],
  threadDetails: {},
  loadingThreadId: null,
  syncStatuses: {},
  settings: null,
  allowedImageSenders: [],
  showAccountModal: false,
  showSettingsModal: false,
  showAgentModal: false,
  agentModalTab: 'ask',
  agentRules: [],
  draftingReplyThreadId: null,
  showPaperCutModal: false,
  paperCutContext: null,
  showCommandPalette: false,
  movePopoverNonce: 0,
  toast: null,
  outboxCount: 0,
  hoveredLinkUrl: '',
  updateInfo: null,
  updateProgress: null,
  dismissedUpdateVersion: null,
  checkingUpdates: false,
  classifierProgress: null,
  health: null,
  bootError: null,

  bootstrap: async () => {
    try {
      const selectedAccountId = get().selectedAccountId;
      const [health, stacksMeta, accounts, statuses, drafts, settings, allowedImageSenders] =
        await Promise.all([
          window.mail.getHealth(),
          window.mail.listStacks(),
          window.mail.listAccounts(),
          window.mail.getSyncStatus(),
          window.mail.listDrafts(selectedAccountId),
          window.mail.getSettings(),
          window.mail.listAllowedImageSenders(),
        ]);

      const validSelectedAccountId =
        selectedAccountId && accounts.some((a) => a.id === selectedAccountId)
          ? selectedAccountId
          : null;

      set({
        health,
        stacksMeta,
        accounts,
        drafts,
        settings,
        allowedImageSenders,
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
    const [
      inbox,
      starredThreads,
      sentThreads,
      archiveThreads,
      spamThreads,
      trashThreads,
      outboxCount,
      drafts,
    ] = await Promise.all([
      window.mail.listInboxThreads(selectedAccountId),
      window.mail.listStarredThreads(selectedAccountId),
      window.mail.listFolderThreads('sent', selectedAccountId),
      window.mail.listFolderThreads('archive', selectedAccountId),
      window.mail.listFolderThreads('spam', selectedAccountId),
      window.mail.listFolderThreads('trash', selectedAccountId),
      window.mail.getOutboxCount(),
      window.mail.listDrafts(selectedAccountId),
    ]);

    // Guard against stale response if account changed while in flight.
    if (get().selectedAccountId !== selectedAccountId) {
      return;
    }

    const folderThreads: Record<MailboxFolderView, ThreadListItem[]> = {
      sent: sentThreads,
      archive: archiveThreads,
      spam: spamThreads,
      trash: trashThreads,
    };

    const currentSelectedId = get().selectedThreadId;
    const currentExpandedKey = get().expandedStackKey;
    const activeView = get().activeView;

    const visibleIds = new Set<number>();
    if (activeView === 'starred') {
      for (const t of starredThreads) visibleIds.add(t.id);
    } else if (isFolderView(activeView)) {
      for (const t of folderThreads[activeView]) visibleIds.add(t.id);
    } else if (activeView === 'search') {
      for (const t of get().searchResults) visibleIds.add(t.id);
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
        folderThreads,
        drafts,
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

    if (get().activeView === 'search' && get().searchQuery.trim() && !get().remoteSearchLoading) {
      void get().runLocalSearch();
    }
  },

  refreshDrafts: async () => {
    const selectedAccountId = get().selectedAccountId;
    const drafts = await window.mail.listDrafts(selectedAccountId);
    if (get().selectedAccountId !== selectedAccountId) {
      return;
    }
    set({ drafts });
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
    if (get().searchQuery.trim()) {
      void get().runLocalSearch();
    }
  },

  setActiveView: (view) => {
    set({ activeView: view, focusedRowKey: null, selectedThreadIds: [] });
  },

  setSearchQuery: (query) => {
    // Invalidate any in-flight remote search for the previous query and clear stale batch selections.
    remoteSearchNonce += 1;
    set({
      searchQuery: query,
      selectedThreadIds: [],
      remoteSearchLoading: false,
      remoteSearchStatus: null,
    });
    void get().runLocalSearch(query);
  },

  runLocalSearch: async (queryOverride) => {
    const query = (queryOverride ?? get().searchQuery).trim();
    const accountId = get().selectedAccountId;
    const reqId = ++localSearchNonce;
    if (!query) {
      set({ searchResults: [], searchLoading: false, remoteSearchStatus: null });
      return;
    }
    set({ searchLoading: true });
    try {
      const results = await window.mail.searchThreads(query, accountId);
      if (reqId !== localSearchNonce) return;
      set({ searchResults: results, searchLoading: false });
    } catch {
      if (reqId !== localSearchNonce) return;
      set({ searchResults: [], searchLoading: false });
    }
  },

  runRemoteSearch: async () => {
    const query = get().searchQuery.trim();
    const accountId = get().selectedAccountId;
    if (!query) return;
    const reqId = ++remoteSearchNonce;
    set({ remoteSearchLoading: true, remoteSearchStatus: null });
    try {
      const res = await window.mail.searchRemoteThreads(query, accountId);
      if (reqId !== remoteSearchNonce) return;
      set({
        searchResults: res.results,
        remoteSearchLoading: false,
        remoteSearchStatus: res.error
          ? `Server search error: ${res.error}`
          : res.fetchedRemote > 0
            ? `Fetched ${res.fetchedRemote} message${res.fetchedRemote === 1 ? '' : 's'} from server`
            : 'No additional older mail found on server',
      });
    } catch {
      if (reqId !== remoteSearchNonce) return;
      set({
        remoteSearchLoading: false,
        remoteSearchStatus: 'Could not reach server for older mail',
      });
    } finally {
      if (reqId === remoteSearchNonce && get().remoteSearchLoading) {
        set({ remoteSearchLoading: false });
      }
    }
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
    const wasUnread = threadId !== null && isThreadUnreadInState(get(), threadId);

    set((state) => ({
      selectedThreadId: threadId,
      hoveredLinkUrl: '',
      composer:
        state.composer &&
        state.composer.inlineThreadId !== null &&
        state.composer.inlineThreadId !== threadId
          ? null
          : state.composer,
      ...(wasUnread && threadId !== null
        ? applyReadStateToState(state, new Set([threadId]), true)
        : {}),
    }));

    if (threadId === null) {
      set({ loadingThreadId: null });
      return;
    }

    const markSelectedReadSilently = (id: number) => {
      void window.mail
        .markThreadsRead([id], true)
        .then(() => get().refreshInbox())
        .catch(() => {});
    };

    if (wasUnread) {
      markSelectedReadSilently(threadId);
    }

    const cached = get().threadDetails[threadId];
    if (cached) {
      set({ loadingThreadId: null });
      return;
    }

    set({ loadingThreadId: threadId });
    try {
      const detail = await window.mail.getThreadDetail(threadId);
      const detailUnread =
        Boolean(detail) && !wasUnread && Boolean(detail?.messages.some((m) => !m.isRead));

      const normalizedDetail =
        detail && (wasUnread || detailUnread)
          ? {
              ...detail,
              messages: detail.messages.map((m) => ({ ...m, isRead: true })),
            }
          : detail;

      set((state) => ({
        ...(detailUnread ? applyReadStateToState(state, new Set([threadId]), true) : {}),
        threadDetails: normalizedDetail
          ? { ...state.threadDetails, [threadId]: normalizedDetail }
          : state.threadDetails,
        loadingThreadId: state.loadingThreadId === threadId ? null : state.loadingThreadId,
      }));

      if (detailUnread) {
        markSelectedReadSilently(threadId);
      }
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

  setMultiSelectedThreads: (threadIds) => {
    set({ selectedThreadIds: Array.from(new Set(threadIds)) });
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

  openNewComposer: () => {
    const { accounts, selectedAccountId } = get();
    if (accounts.length === 0) {
      get().showToast('Connect an account before composing', undefined, false);
      return;
    }
    const defaultAccountId =
      selectedAccountId && accounts.some((a) => a.id === selectedAccountId)
        ? selectedAccountId
        : (accounts[0]?.id ?? '');

    set((state) => ({
      composerSessionId: state.composerSessionId + 1,
      composer: {
        mode: 'new',
        inlineThreadId: null,
        accountId: defaultAccountId,
        to: [],
        cc: [],
        subject: '',
        bodyHtml: '',
        bodyText: '',
        inReplyTo: null,
        references: [],
        quotedText: '',
        quotedHtml: '',
      },
    }));
  },

  openReplyComposer: async (messageId, mode) => {
    const { accounts } = get();
    if (accounts.length === 0) {
      get().showToast('Connect an account before composing', undefined, false);
      return;
    }
    const ctx = await window.mail.getReplyContext(messageId, mode);
    if (!ctx) {
      return;
    }

    const inlineThreadId = ctx.threadId ?? get().selectedThreadId;
    if (inlineThreadId !== null && get().selectedThreadId !== inlineThreadId) {
      await get().selectThread(inlineThreadId);
    }

    const fallbackAccountId = get().selectedAccountId ?? get().accounts[0]?.id ?? '';
    set((state) => ({
      composerSessionId: state.composerSessionId + 1,
      composer: {
        mode,
        inlineThreadId,
        accountId: ctx.accountId || fallbackAccountId,
        to: ctx.to,
        cc: ctx.cc,
        subject: ctx.subject,
        bodyHtml: '',
        bodyText: '',
        inReplyTo: ctx.inReplyTo,
        references: ctx.references,
        quotedText: ctx.quotedText,
        quotedHtml: ctx.quotedHtml,
      },
    }));
  },

  openSmartDraftReply: async (messageId, threadId, instruction) => {
    const { accounts } = get();
    if (accounts.length === 0) {
      get().showToast('Connect an account before composing', undefined, false);
      return;
    }
    set({ draftingReplyThreadId: threadId });
    try {
      const [ctx, draft] = await Promise.all([
        window.mail.getReplyContext(messageId, 'reply'),
        window.mail.draftReply(threadId, instruction),
      ]);
      if (!ctx) return;

      const inlineThreadId = ctx.threadId ?? threadId;
      if (get().selectedThreadId !== inlineThreadId) {
        await get().selectThread(inlineThreadId);
      }

      const escapeHtml = (str: string) =>
        str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const bodyHtml = draft.bodyText
        .split(/\n{2,}/)
        .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
        .join('');

      const fallbackAccountId = get().selectedAccountId ?? get().accounts[0]?.id ?? '';
      set((state) => ({
        composerSessionId: state.composerSessionId + 1,
        composer: {
          mode: 'reply',
          inlineThreadId,
          accountId: ctx.accountId || fallbackAccountId,
          to: ctx.to,
          cc: ctx.cc,
          subject: ctx.subject,
          bodyHtml,
          bodyText: draft.bodyText,
          inReplyTo: ctx.inReplyTo,
          references: ctx.references,
          quotedText: ctx.quotedText,
          quotedHtml: ctx.quotedHtml,
        },
      }));
      get().showToast(
        draft.usedLlm && draft.model
          ? `Drafted reply with ${draft.model}`
          : 'Starter reply drafted — review before sending',
        undefined,
        false,
      );
    } finally {
      set((state) =>
        state.draftingReplyThreadId === threadId ? { draftingReplyThreadId: null } : state,
      );
    }
  },

  openDraftComposer: async (draft) => {
    let inlineThreadId: number | null = null;
    if (draft.threadId !== null) {
      const state = get();
      const inList =
        state.personalThreads.some((t) => t.id === draft.threadId) ||
        state.stackGroups.some((g) => g.threads.some((t) => t.id === draft.threadId)) ||
        state.starredThreads.some((t) => t.id === draft.threadId);
      if (inList) {
        await get().selectThread(draft.threadId);
        inlineThreadId = draft.threadId;
      } else {
        try {
          const detail = await window.mail.getThreadDetail(draft.threadId);
          if (detail) {
            set((s) => ({
              selectedThreadId: draft.threadId,
              threadDetails: { ...s.threadDetails, [detail.id]: detail },
              loadingThreadId: null,
            }));
            inlineThreadId = draft.threadId;
          }
        } catch {
          // Thread is unavailable; fall back to modal composer.
        }
      }
    }

    const fallbackAccountId = get().selectedAccountId ?? get().accounts[0]?.id ?? '';
    const mode: ComposeMode = draft.inReplyTo || inlineThreadId !== null ? 'reply' : 'new';

    set((state) => ({
      composerSessionId: state.composerSessionId + 1,
      composer: {
        mode,
        inlineThreadId,
        draftId: draft.id,
        accountId: draft.accountId || fallbackAccountId,
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        bodyHtml: draft.bodyHtml,
        bodyText: draft.bodyText,
        inReplyTo: draft.inReplyTo,
        references: draft.references,
        quotedText: draft.quotedText ?? '',
        quotedHtml: draft.quotedHtml ?? '',
        attachments: draft.attachments ?? [],
      },
    }));
  },

  closeComposer: () => {
    set({ composer: null });
  },

  setComposerDraftId: (draftId) => {
    set((state) => {
      if (!state.composer) {
        return state;
      }
      return {
        composer: {
          ...state.composer,
          draftId,
        },
      };
    });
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
    set((state) => applyReadStateToState(state, new Set(threadIds), read));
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

  markThreadsSpam: async (threadIds) => {
    if (threadIds.length === 0) {
      return;
    }
    const res = await window.mail.markThreadsSpam(threadIds);
    const removedSet = new Set(threadIds);
    set((state) => ({
      selectedThreadIds: state.selectedThreadIds.filter((id) => !removedSet.has(id)),
    }));
    get().showToast(res.label, res.actionId, res.undoable);
    await get().refreshInbox();
  },

  restoreThreadsToInbox: async (threadIds) => {
    if (threadIds.length === 0) {
      return;
    }
    const res = await window.mail.restoreThreadsToInbox(threadIds);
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
    const res = await window.mail.rerunClassifier();
    const currentSelectedId = get().selectedThreadId;
    set({
      threadDetails: {},
      loadingThreadId: currentSelectedId,
    });
    await get().refreshInbox();
    return res;
  },

  cancelClassifier: async () => {
    await window.mail.cancelClassifier();
  },

  testAiClassifier: async () => {
    return window.mail.testAiClassifier();
  },

  setClassifierProgress: (progress) => {
    set({ classifierProgress: progress });
  },

  triggerSync: async (accountId) => {
    const targetAccountId = accountId ?? get().selectedAccountId ?? undefined;
    await window.mail.triggerSync(targetAccountId);
  },

  setShowAccountModal: (open) => {
    set({ showAccountModal: open });
  },

  setShowAgentModal: (open, tab) => {
    set((state) => ({
      showAgentModal: open,
      agentModalTab: tab ?? state.agentModalTab,
    }));
    if (open) {
      void get().refreshAgentRules();
    }
  },

  refreshAgentRules: async () => {
    try {
      const agentRules = await window.mail.listAgentRules();
      set({ agentRules });
    } catch {
      // ignore
    }
  },

  setShowSettingsModal: (open) => {
    set({ showSettingsModal: open });
    if (open) {
      void Promise.all([window.mail.getSettings(), window.mail.listAllowedImageSenders()]).then(
        ([settings, allowedImageSenders]) => {
          set({ settings, allowedImageSenders });
        },
      );
    }
  },

  openPaperCutModal: async () => {
    const context = await window.mail.capturePaperCutContext();
    set({ paperCutContext: context, showPaperCutModal: true });
  },

  closePaperCutModal: () => {
    set({ showPaperCutModal: false, paperCutContext: null });
  },

  updateSettings: async (input) => {
    const settings = await window.mail.updateSettings(input);
    set({ settings });
  },

  allowImageSender: async (address) => {
    const allowedImageSenders = await window.mail.allowImageSender(address);
    set({ allowedImageSenders });
  },

  revokeImageSender: async (address) => {
    const allowedImageSenders = await window.mail.revokeImageSender(address);
    set({ allowedImageSenders });
  },

  removeAccount: async (accountId) => {
    await window.mail.removeAccount(accountId);
    await get().refreshAccounts();
    await get().refreshInbox();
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

  checkForUpdates: async () => {
    set({ checkingUpdates: true });
    try {
      const info = await window.mail.checkForUpdates();
      set({ updateInfo: info, checkingUpdates: false });
      return info;
    } catch {
      set({ checkingUpdates: false });
      return null;
    }
  },

  installUpdate: async () => {
    const info = get().updateInfo;
    const version = info?.latestVersion ?? 'latest';
    set({
      updateProgress: {
        stage: 'downloading',
        version,
        percent: 0,
        message: `Starting update to v${version}…`,
      },
    });
    try {
      const res = await window.mail.installUpdate();
      if (!res.ok) {
        set({
          updateProgress: {
            stage: 'error',
            version,
            percent: 0,
            error: res.error || 'Update failed.',
          },
        });
      }
      return res;
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Update failed.';
      set({
        updateProgress: { stage: 'error', version, percent: 0, error },
      });
      return { ok: false, error };
    }
  },

  setUpdateProgress: (progress) => {
    set({ updateProgress: progress });
  },

  dismissUpdatePill: (version) => {
    set({ dismissedUpdateVersion: version });
  },

  openUpdateDownload: async () => {
    const info = get().updateInfo;
    const url = info?.dmgUrl ?? info?.releaseUrl;
    if (!url) return;
    await window.mail.openUpdateUrl(url);
  },

  openUpdateReleasePage: async () => {
    const info = get().updateInfo;
    const url = info?.releaseUrl ?? info?.dmgUrl;
    if (!url) return;
    await window.mail.openUpdateUrl(url);
  },
}));
