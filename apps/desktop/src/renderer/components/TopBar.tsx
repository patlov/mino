import { useEffect, useRef, useState } from 'react';
import { type ActiveView, useMailStore } from '../store.js';

const VIEWS: Array<{ id: ActiveView; label: string; shortcut: string }> = [
  { id: 'starred', label: 'Starred', shortcut: 'G S' },
  { id: 'inbox', label: 'Inbox', shortcut: 'G I' },
  { id: 'search', label: 'Search', shortcut: '/' },
];

function ViewIcon({ view }: { view: ActiveView }) {
  if (view === 'starred') {
    return (
      <svg
        aria-hidden="true"
        className="h-4 w-4"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m8 2.25 1.72 3.48 3.84.56-2.78 2.71.66 3.82L8 11.02l-3.44 1.8.66-3.82-2.78-2.71 3.84-.56L8 2.25Z" />
      </svg>
    );
  }
  if (view === 'search') {
    return (
      <svg
        aria-hidden="true"
        className="h-4 w-4"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="7.25" cy="7.25" r="4.5" />
        <path d="m10.75 10.75 2.75 2.75" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.25 8.5 3.75 3.25h8.5L13.75 8.5v3.75a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1V8.5Z" />
      <path d="M2.25 8.5h3.5l1 1.5h2.5l1-1.5h3.5" />
    </svg>
  );
}

function formatRelativeTime(timestampMs: number): string {
  if (!timestampMs) {
    return '';
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 45) {
    return 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) {
    return 'Yesterday';
  }
  if (diffDay < 7) {
    return `${diffDay}d ago`;
  }
  const date = new Date(timestampMs);
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function TopBar() {
  const accounts = useMailStore((s) => s.accounts);
  const selectedAccountId = useMailStore((s) => s.selectedAccountId);
  const activeView = useMailStore((s) => s.activeView);
  const personalThreads = useMailStore((s) => s.personalThreads);
  const drafts = useMailStore((s) => s.drafts);
  const syncStatuses = useMailStore((s) => s.syncStatuses);
  const setActiveView = useMailStore((s) => s.setActiveView);
  const selectAccount = useMailStore((s) => s.selectAccount);
  const triggerSync = useMailStore((s) => s.triggerSync);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const setShowSettingsModal = useMailStore((s) => s.setShowSettingsModal);
  const setShowAgentModal = useMailStore((s) => s.setShowAgentModal);
  const setShowCommandPalette = useMailStore((s) => s.setShowCommandPalette);
  const openPaperCutModal = useMailStore((s) => s.openPaperCutModal);
  const openNewComposer = useMailStore((s) => s.openNewComposer);
  const openDraftComposer = useMailStore((s) => s.openDraftComposer);
  const updateInfo = useMailStore((s) => s.updateInfo);
  const updateProgress = useMailStore((s) => s.updateProgress);
  const dismissedUpdateVersion = useMailStore((s) => s.dismissedUpdateVersion);
  const installUpdate = useMailStore((s) => s.installUpdate);
  const dismissUpdatePill = useMailStore((s) => s.dismissUpdatePill);
  const openUpdateDownload = useMailStore((s) => s.openUpdateDownload);
  const openUpdateReleasePage = useMailStore((s) => s.openUpdateReleasePage);
  const classifierProgress = useMailStore((s) => s.classifierProgress);

  const [showDraftsMenu, setShowDraftsMenu] = useState(false);
  const [showAccountsMenu, setShowAccountsMenu] = useState(false);
  const [showUpdatePopover, setShowUpdatePopover] = useState(false);
  const draftsMenuRef = useRef<HTMLDivElement>(null);
  const accountsMenuRef = useRef<HTMLDivElement>(null);
  const updateMenuRef = useRef<HTMLDivElement>(null);
  const accountsTriggerRef = useRef<HTMLButtonElement>(null);
  const accountsPopupRef = useRef<HTMLDivElement>(null);
  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

  useEffect(() => {
    if (!showAccountsMenu) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const firstItem = accountsPopupRef.current?.querySelector<HTMLButtonElement>(
        'button[role^="menuitem"]',
      );
      firstItem?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showAccountsMenu]);

  useEffect(() => {
    if (!showDraftsMenu && !showAccountsMenu && !showUpdatePopover) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        showDraftsMenu &&
        draftsMenuRef.current &&
        !draftsMenuRef.current.contains(event.target as Node)
      ) {
        setShowDraftsMenu(false);
      }
      if (
        showAccountsMenu &&
        accountsMenuRef.current &&
        !accountsMenuRef.current.contains(event.target as Node)
      ) {
        setShowAccountsMenu(false);
      }
      if (
        showUpdatePopover &&
        updateMenuRef.current &&
        !updateMenuRef.current.contains(event.target as Node)
      ) {
        setShowUpdatePopover(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        const wasAccounts = showAccountsMenu;
        setShowDraftsMenu(false);
        setShowAccountsMenu(false);
        setShowUpdatePopover(false);
        if (wasAccounts) {
          accountsTriggerRef.current?.focus();
        }
        return;
      }
      if (showAccountsMenu && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        const items = Array.from(
          accountsPopupRef.current?.querySelectorAll<HTMLButtonElement>(
            'button[role^="menuitem"]',
          ) ?? [],
        );
        if (items.length === 0) return;
        event.preventDefault();
        const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + delta + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [showDraftsMenu, showAccountsMenu, showUpdatePopover]);

  useEffect(() => {
    if (drafts.length === 0 && showDraftsMenu) {
      setShowDraftsMenu(false);
    }
  }, [drafts.length, showDraftsMenu]);

  const personalUnread = personalThreads.reduce((sum, t) => sum + (t.unreadCount > 0 ? 1 : 0), 0);

  const relevantStatuses = selectedAccountId
    ? syncStatuses[selectedAccountId]
      ? [syncStatuses[selectedAccountId]]
      : []
    : Object.values(syncStatuses);

  const isSyncing = relevantStatuses.some((st) => st.state === 'syncing');
  const errorStatus = relevantStatuses.find((st) => st.state === 'error');
  const hasAccounts = accounts.length > 0;
  const activeAccount = selectedAccountId
    ? (accounts.find((a) => a.id === selectedAccountId) ?? null)
    : null;

  let dotClass = 'bg-neutral-300 dark:bg-neutral-600';
  let syncTitle = 'No accounts connected';

  if (isSyncing) {
    dotClass = 'bg-[#5E6AD2] animate-pulse dark:bg-[#717CE6]';
    syncTitle = 'Syncing mail…';
  } else if (errorStatus) {
    dotClass = 'bg-red-500';
    syncTitle = errorStatus.error ?? 'Last sync failed — click to retry';
  } else if (hasAccounts) {
    dotClass = 'bg-emerald-500/90';
    const latestSync = relevantStatuses.reduce<number | null>((latest, st) => {
      if (st.lastSyncedAt === null) return latest;
      if (latest === null || st.lastSyncedAt > latest) return st.lastSyncedAt;
      return latest;
    }, null);
    syncTitle = latestSync
      ? `Synced ${new Date(latestSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} — click to sync now`
      : 'Connected — click to sync now';
  }

  return (
    <header
      className={`app-drag grid h-11 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-hairline bg-chrome pr-3 select-none ${
        isMac ? 'pl-[86px]' : 'pl-3'
      }`}
    >
      {/* Left slot: stays quiet beside macOS traffic lights (only Drafts pill when drafts exist) */}
      <div className="app-no-drag flex items-center gap-1.5 justify-self-start">
        {drafts.length > 0 && (
          <div ref={draftsMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowDraftsMenu((prev) => !prev)}
              aria-expanded={showDraftsMenu}
              aria-haspopup="menu"
              className={`inline-flex h-7 items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium transition-colors ${
                showDraftsMenu
                  ? 'bg-black/[0.07] text-neutral-900 dark:bg-white/[0.1] dark:text-white'
                  : 'text-neutral-600 hover:bg-black/[0.045] hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:bg-white/[0.06] dark:hover:text-white'
              }`}
            >
              <span>Drafts</span>
              <span className="tabular-nums rounded bg-black/[0.06] px-1 text-[10.5px] leading-4 text-neutral-600 dark:bg-white/[0.08] dark:text-[#B4B6C0]">
                {drafts.length}
              </span>
            </button>

            {showDraftsMenu && (
              <div
                role="menu"
                aria-label="Saved drafts"
                className="animate-modal-in absolute top-8 left-0 z-30 w-80 overflow-hidden rounded-[10px] bg-white py-1 shadow-[0_12px_32px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_16px_40px_rgba(0,0,0,0.5)] dark:ring-white/[0.1]"
              >
                <div className="max-h-72 overflow-y-auto px-1">
                  {drafts.map((draft) => {
                    const subjectLabel = draft.subject.trim() || '(No subject)';
                    const recipientLabel =
                      draft.to.length > 0 ? draft.to.join(', ') : 'No recipients';
                    return (
                      <button
                        key={draft.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowDraftsMenu(false);
                          void openDraftComposer(draft);
                        }}
                        className="flex w-full flex-col gap-0.5 rounded-[6px] px-2.5 py-2 text-left transition-colors hover:bg-black/[0.045] dark:hover:bg-white/[0.06]"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate text-[12.5px] font-medium text-neutral-900 dark:text-[#EDEDEF]">
                            {subjectLabel}
                          </span>
                          <span className="shrink-0 tabular-nums text-[11px] text-neutral-500 dark:text-[#8E9099]">
                            {formatRelativeTime(draft.updatedAt)}
                          </span>
                        </div>
                        <span className="truncate text-[11.5px] text-neutral-500 dark:text-[#8E9099]">
                          To: {recipientLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Center slot: Pino-style minimal icon switcher (Starred / Inbox / Search) */}
      <nav
        aria-label="Views"
        className="app-no-drag inline-flex items-center gap-1 justify-self-center"
      >
        {VIEWS.map((view) => {
          const isActive = activeView === view.id;
          return (
            <button
              key={view.id}
              type="button"
              onClick={() => setActiveView(view.id)}
              title={`${view.label} (${view.shortcut})`}
              aria-label={
                view.id === 'inbox' && personalUnread > 0
                  ? `${view.label} (${personalUnread} unread)`
                  : view.label
              }
              aria-current={isActive ? 'page' : undefined}
              className={`relative inline-flex h-7 items-center justify-center gap-1.5 rounded-[7px] transition-all ${
                view.id === 'inbox' && personalUnread > 0 ? 'px-2.5' : 'w-8'
              } ${
                isActive
                  ? 'bg-black/[0.065] text-neutral-950 dark:bg-white/[0.11] dark:text-[#F4F5F8]'
                  : 'text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#E4E5E9]'
              }`}
            >
              <ViewIcon view={view.id} />
              {view.id === 'inbox' && personalUnread > 0 && (
                <span
                  className={`tabular-nums text-[11px] font-medium ${
                    isActive
                      ? 'text-accent dark:text-[#9CA5FA]'
                      : 'text-neutral-500 dark:text-[#8E9099]'
                  }`}
                >
                  {personalUnread}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Right slot: Progress / Update pill + Compose + ⌘K + Account + Sync + Feedback + Settings */}
      <div className="app-no-drag flex items-center gap-1.5 justify-self-end">
        {classifierProgress?.running && (
          <button
            type="button"
            onClick={() => setShowSettingsModal(true)}
            title="AI classification running — click to view progress or stop"
            className="inline-flex h-6 items-center gap-1.5 rounded-full bg-accent/12 px-2.5 text-[11px] font-medium text-accent ring-1 ring-accent/25 transition-colors hover:bg-accent/18 dark:bg-accent/20 dark:text-[#A9B1FA] dark:ring-accent/35"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent dark:bg-[#8B95F6]" />
            <span className="tabular-nums">
              {classifierProgress.total > 0
                ? `Classifying ${classifierProgress.processed}/${classifierProgress.total}`
                : 'Classifying…'}
            </span>
          </button>
        )}
        {updateInfo?.updateAvailable &&
          updateInfo.latestVersion &&
          dismissedUpdateVersion !== updateInfo.latestVersion &&
          (() => {
            const isInstalling =
              updateProgress !== null &&
              (updateProgress.stage === 'downloading' ||
                updateProgress.stage === 'mounting' ||
                updateProgress.stage === 'installing' ||
                updateProgress.stage === 'relaunching');
            const pillLabel = isInstalling
              ? updateProgress.stage === 'downloading'
                ? `${updateProgress.percent}%`
                : updateProgress.stage === 'relaunching'
                  ? 'Restarting…'
                  : 'Installing…'
              : `Update · v${updateInfo.latestVersion}`;
            return (
              <div ref={updateMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={showUpdatePopover}
                  aria-haspopup="dialog"
                  onClick={() => setShowUpdatePopover((v) => !v)}
                  title={`Mino v${updateInfo.latestVersion} is available`}
                  className="inline-flex h-[22px] items-center gap-1.5 rounded-full bg-[#5E6AD2]/10 px-2 text-[11px] font-medium text-[#4752B8] ring-1 ring-[#5E6AD2]/22 transition-colors hover:bg-[#5E6AD2]/16 dark:bg-[#717CE6]/16 dark:text-[#B7BEFC] dark:ring-[#717CE6]/30 dark:hover:bg-[#717CE6]/24"
                >
                  {isInstalling ? (
                    <span className="h-2.5 w-2.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
                  ) : (
                    <svg
                      aria-hidden="true"
                      className="h-3 w-3"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M8 12.25V3.75" />
                      <path d="M4.5 7 8 3.5 11.5 7" />
                    </svg>
                  )}
                  <span className="tabular-nums">{pillLabel}</span>
                </button>

                {showUpdatePopover && (
                  <div
                    role="dialog"
                    aria-label="Mino update available"
                    className="animate-modal-in absolute top-[calc(100%+8px)] right-0 z-50 w-[276px] rounded-xl bg-white p-3.5 shadow-[0_16px_44px_rgba(0,0,0,0.16)] ring-1 ring-black/[0.08] dark:bg-[#191B21] dark:shadow-[0_20px_50px_rgba(0,0,0,0.65)] dark:ring-white/[0.1]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-neutral-900 dark:text-[#EDEDEF]">
                        Update available
                      </span>
                      <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10.5px] text-neutral-600 dark:bg-white/[0.07] dark:text-[#9A9CA5]">
                        v{updateInfo.currentVersion} → v{updateInfo.latestVersion}
                      </span>
                    </div>

                    {updateInfo.releaseNotes && (
                      <p className="mt-2 line-clamp-3 whitespace-pre-line text-[11.5px] leading-relaxed text-neutral-600 dark:text-[#9A9CA5]">
                        {updateInfo.releaseNotes}
                      </p>
                    )}

                    {isInstalling && updateProgress && (
                      <div className="mt-3 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-neutral-600 dark:text-[#9A9CA5]">
                          <span className="truncate">{updateProgress.message || 'Updating…'}</span>
                          <span className="tabular-nums font-mono">{updateProgress.percent}%</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.09]">
                          <div
                            style={{ width: `${Math.max(4, updateProgress.percent)}%` }}
                            className="h-full rounded-full bg-[#5E6AD2] transition-all duration-200 dark:bg-[#717CE6]"
                          />
                        </div>
                      </div>
                    )}

                    {updateProgress?.stage === 'error' && updateProgress.error && (
                      <p className="mt-2.5 rounded-md bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-400">
                        {updateProgress.error}
                      </p>
                    )}

                    <div className="mt-3 flex items-center gap-1.5">
                      {updateInfo.canInstallInApp ? (
                        <button
                          type="button"
                          disabled={isInstalling}
                          onClick={() => void installUpdate()}
                          className="flex-1 rounded-[7px] bg-[#5E6AD2] px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] disabled:opacity-50 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                        >
                          {isInstalling ? 'Updating…' : 'Update & Restart'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setShowUpdatePopover(false);
                            void openUpdateDownload();
                          }}
                          className="flex-1 rounded-[7px] bg-[#5E6AD2] px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                        >
                          Download {updateInfo.dmgUrl ? '.dmg' : 'Release'}
                        </button>
                      )}
                      {!isInstalling && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowUpdatePopover(false);
                            dismissUpdatePill(updateInfo.latestVersion ?? '');
                          }}
                          className="rounded-[7px] px-2.5 py-1.5 text-[11.5px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-800 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-[#EDEDEF]"
                        >
                          Later
                        </button>
                      )}
                    </div>

                    <div className="mt-2 flex items-center justify-between border-t border-black/[0.06] pt-2 text-[11px] dark:border-white/[0.07]">
                      <button
                        type="button"
                        onClick={() => {
                          setShowUpdatePopover(false);
                          void openUpdateReleasePage();
                        }}
                        className="text-neutral-500 transition-colors hover:text-neutral-900 dark:text-[#8E9099] dark:hover:text-[#EDEDEF]"
                      >
                        View release on GitHub ↗
                      </button>
                      {updateInfo.canInstallInApp && updateInfo.dmgUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowUpdatePopover(false);
                            void openUpdateDownload();
                          }}
                          className="text-neutral-400 transition-colors hover:text-neutral-700 dark:text-[#70727C] dark:hover:text-[#C5C7D0]"
                        >
                          Manual .dmg
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        <button
          type="button"
          onClick={() => openNewComposer()}
          title="Compose (C)"
          aria-label="Compose new message"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-[#9A9CA5] dark:hover:bg-white/[0.07] dark:hover:text-white"
        >
          <svg
            aria-hidden="true"
            className="h-4 w-4"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12.25 9.25v3a1.25 1.25 0 0 1-1.25 1.25h-7.25A1.25 1.25 0 0 1 2.5 12.25V5a1.25 1.25 0 0 1 1.25-1.25h3" />
            <path d="M11.75 2.25a1.4 1.4 0 0 1 2 2L8 10l-2.5.5.5-2.5 5.75-5.75Z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => setShowAgentModal(true, 'ask')}
          title="Ask Mino & Agent Rules (⌘J)"
          aria-label="Open Mino Agent"
          className="inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.045] hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]"
        >
          <svg
            aria-hidden="true"
            className="h-3.5 w-3.5 text-[#5E6AD2] dark:text-[#8B95F6]"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M8 1.75 9.55 6.45 14.25 8 9.55 9.55 8 14.25 6.45 9.55 1.75 8 6.45 6.45 8 1.75Z" />
          </svg>
          <span>Ask</span>
          <kbd className="rounded bg-black/[0.05] px-1 py-0.5 font-mono text-[10px] leading-none text-neutral-500 dark:bg-white/[0.07] dark:text-[#8E9099]">
            ⌘J
          </kbd>
        </button>
        <button
          type="button"
          onClick={() => setShowCommandPalette(true)}
          title="Command menu (⌘K)"
          aria-label="Open command menu"
          className="inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12px] text-neutral-500 transition-colors hover:bg-black/[0.045] hover:text-neutral-800 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]"
        >
          <kbd className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-neutral-600 dark:bg-white/[0.07] dark:text-[#9A9CA5]">
            ⌘K
          </kbd>
        </button>

        {hasAccounts ? (
          <div ref={accountsMenuRef} className="relative">
            <button
              ref={accountsTriggerRef}
              type="button"
              onClick={() => setShowAccountsMenu((prev) => !prev)}
              aria-expanded={showAccountsMenu}
              aria-haspopup="menu"
              aria-label="Filter by account"
              className={`inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-[6px] px-2 text-[12px] font-medium transition-colors ${
                showAccountsMenu
                  ? 'bg-black/[0.07] text-neutral-900 dark:bg-white/[0.1] dark:text-white'
                  : 'text-neutral-600 hover:bg-black/[0.045] hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]'
              }`}
            >
              <span className="truncate">
                {activeAccount ? activeAccount.email : 'All accounts'}
              </span>
              <svg
                aria-hidden="true"
                className="h-3 w-3 shrink-0 text-neutral-500 dark:text-[#7E818B]"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
              </svg>
            </button>

            {showAccountsMenu && (
              <div
                ref={accountsPopupRef}
                role="menu"
                aria-label="Switch account"
                className="animate-modal-in absolute top-8 right-0 z-30 w-60 overflow-hidden rounded-[10px] bg-white p-1 shadow-[0_12px_32px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_16px_40px_rgba(0,0,0,0.5)] dark:ring-white/[0.1]"
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={selectedAccountId === null}
                  onClick={() => {
                    setShowAccountsMenu(false);
                    void selectAccount(null);
                  }}
                  className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-neutral-800 transition-colors hover:bg-black/[0.045] dark:text-[#E4E5E9] dark:hover:bg-white/[0.06]"
                >
                  <span>All accounts</span>
                  {selectedAccountId === null && (
                    <span className="text-[11px] text-[#5E6AD2] dark:text-[#8B95F6]">✓</span>
                  )}
                </button>
                {accounts.map((account) => {
                  const isCurrent = selectedAccountId === account.id;
                  return (
                    <button
                      key={account.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isCurrent}
                      onClick={() => {
                        setShowAccountsMenu(false);
                        void selectAccount(account.id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-neutral-800 transition-colors hover:bg-black/[0.045] dark:text-[#E4E5E9] dark:hover:bg-white/[0.06]"
                    >
                      <span className="truncate">{account.email}</span>
                      {isCurrent && (
                        <span className="shrink-0 text-[11px] text-[#5E6AD2] dark:text-[#8B95F6]">
                          ✓
                        </span>
                      )}
                    </button>
                  );
                })}
                <div className="my-1 h-px bg-black/[0.06] dark:bg-white/[0.07]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowAccountsMenu(false);
                    setShowAccountModal(true);
                  }}
                  className="flex w-full items-center gap-1.5 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.045] hover:text-neutral-950 dark:text-[#9A9CA5] dark:hover:bg-white/[0.06] dark:hover:text-white"
                >
                  <span>+ Connect account…</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowAccountModal(true)}
            className="inline-flex h-7 items-center rounded-[6px] bg-[#5E6AD2] px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
          >
            Connect account
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (hasAccounts && !isSyncing) {
              void triggerSync();
            }
          }}
          disabled={!hasAccounts || isSyncing}
          title={syncTitle}
          aria-label={isSyncing ? 'Syncing mail' : errorStatus ? 'Sync error — retry' : 'Sync mail'}
          className={`inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12px] transition-colors disabled:cursor-default disabled:opacity-55 ${
            errorStatus
              ? 'bg-red-500/10 font-medium text-red-700 hover:bg-red-500/15 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/20'
              : 'text-neutral-500 hover:bg-black/[0.045] hover:text-neutral-800 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]'
          }`}
        >
          <span className={`inline-block h-1.5 w-1.5 rounded-full ${dotClass}`} />
          {errorStatus && <span>Sync error</span>}
          <svg
            aria-hidden="true"
            className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M13 8a5 5 0 0 1-8.6 3.45M3 8a5 5 0 0 1 8.6-3.45" />
            <path d="M11.75 2.5v2.25H9.5M4.25 13.5v-2.25H6.5" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => void openPaperCutModal()}
          title="Report paper cut"
          aria-label="Report paper cut"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-neutral-500 transition-colors hover:bg-black/[0.045] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]"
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
            <path d="M3.25 13V3h7.25L9 6l1.5 3H3.25" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => setShowSettingsModal(true)}
          title="Settings (⌘,)"
          aria-label="Open settings"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-neutral-500 transition-colors hover:bg-black/[0.045] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]"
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
            <circle cx="8" cy="8" r="2.1" />
            <path d="M13 8a5 5 0 0 0-.1-.9l1.3-1-.9-1.6-1.5.5a5 5 0 0 0-1.5-.9L10 2.5H8l-.3 1.6a5 5 0 0 0-1.5.9l-1.5-.5-.9 1.6 1.3 1a5 5 0 0 0 0 1.8l-1.3 1 .9 1.6 1.5-.5a5 5 0 0 0 1.5.9L8 13.5h2l.3-1.6a5 5 0 0 0 1.5-.9l1.5.5.9-1.6-1.3-1c.1-.3.1-.6.1-.9Z" />
          </svg>
        </button>
      </div>
    </header>
  );
}
