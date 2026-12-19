import { useEffect, useRef, useState } from 'react';
import { type ActiveView, useMailStore } from '../store.js';

const VIEWS: Array<{ id: ActiveView; label: string }> = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'starred', label: 'Starred' },
  { id: 'search', label: 'Search' },
];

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
  const drafts = useMailStore((s) => s.drafts);
  const syncStatuses = useMailStore((s) => s.syncStatuses);
  const setActiveView = useMailStore((s) => s.setActiveView);
  const selectAccount = useMailStore((s) => s.selectAccount);
  const triggerSync = useMailStore((s) => s.triggerSync);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const setShowSettingsModal = useMailStore((s) => s.setShowSettingsModal);
  const openPaperCutModal = useMailStore((s) => s.openPaperCutModal);
  const openNewComposer = useMailStore((s) => s.openNewComposer);
  const openDraftComposer = useMailStore((s) => s.openDraftComposer);

  const [showDraftsMenu, setShowDraftsMenu] = useState(false);
  const draftsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showDraftsMenu) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (draftsMenuRef.current && !draftsMenuRef.current.contains(event.target as Node)) {
        setShowDraftsMenu(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowDraftsMenu(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [showDraftsMenu]);

  useEffect(() => {
    if (drafts.length === 0 && showDraftsMenu) {
      setShowDraftsMenu(false);
    }
  }, [drafts.length, showDraftsMenu]);

  const relevantStatuses = selectedAccountId
    ? syncStatuses[selectedAccountId]
      ? [syncStatuses[selectedAccountId]]
      : []
    : Object.values(syncStatuses);

  const isSyncing = relevantStatuses.some((st) => st.state === 'syncing');
  const errorStatus = relevantStatuses.find((st) => st.state === 'error');
  const hasAccounts = accounts.length > 0;

  let dotClass = 'bg-neutral-300 dark:bg-neutral-600';
  let syncLabel = 'Sync';
  let syncTitle = 'No accounts connected';

  if (isSyncing) {
    dotClass = 'bg-blue-500 animate-pulse';
    syncLabel = 'Syncing…';
    syncTitle = 'Syncing mail…';
  } else if (errorStatus) {
    dotClass = 'bg-red-500';
    syncLabel = 'Sync error';
    syncTitle = errorStatus.error ?? 'Last sync failed — click to retry';
  } else if (hasAccounts) {
    dotClass = 'bg-emerald-500';
    syncLabel = 'Sync';
    const latestSync = relevantStatuses.reduce<number | null>((latest, st) => {
      if (st.lastSyncedAt === null) return latest;
      if (latest === null || st.lastSyncedAt > latest) return st.lastSyncedAt;
      return latest;
    }, null);
    syncTitle = latestSync
      ? `Last synced ${new Date(latestSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} — click to sync now`
      : 'Connected — click to sync now';
  }

  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-neutral-200 bg-neutral-50/80 px-4 select-none backdrop-blur-sm dark:border-neutral-800 dark:bg-neutral-900/80">
      <div className="flex items-center gap-2.5">
        <nav aria-label="Views" className="flex items-center gap-1">
          {VIEWS.map((view) => {
            const isActive = activeView === view.id;
            return (
              <button
                key={view.id}
                type="button"
                onClick={() => setActiveView(view.id)}
                className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors ${
                  isActive
                    ? 'bg-neutral-200/80 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100'
                    : 'text-neutral-500 hover:bg-neutral-200/50 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800/60 dark:hover:text-neutral-200'
                }`}
              >
                {view.label}
              </button>
            );
          })}
        </nav>

        <span aria-hidden="true" className="h-4 w-px bg-neutral-200 dark:bg-neutral-800" />

        <button
          type="button"
          onClick={() => openNewComposer()}
          title="Compose new message (C)"
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-blue-600 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-blue-500 dark:bg-blue-500 dark:hover:bg-blue-400"
        >
          <span>Compose</span>
          <kbd className="rounded bg-blue-700/70 px-1 py-0.25 font-mono text-[10px] leading-none text-blue-100 dark:bg-blue-600/80">
            C
          </kbd>
        </button>

        {drafts.length > 0 && (
          <div ref={draftsMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowDraftsMenu((prev) => !prev)}
              aria-expanded={showDraftsMenu}
              aria-haspopup="menu"
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[12px] font-medium transition-colors ${
                showDraftsMenu
                  ? 'border-neutral-400 bg-neutral-100 text-neutral-900 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100'
                  : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800'
              }`}
            >
              <span>Drafts ({drafts.length})</span>
              <svg
                aria-hidden="true"
                className="h-3 w-3 text-neutral-400"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m4 6 4 4 4-4" />
              </svg>
            </button>

            {showDraftsMenu && (
              <div
                role="menu"
                aria-label="Saved drafts"
                className="absolute top-8 left-0 z-30 w-80 overflow-hidden rounded-lg border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
              >
                <div className="max-h-72 overflow-y-auto">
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
                        className="flex w-full flex-col gap-0.5 px-3 py-2 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate text-[12.5px] font-medium text-neutral-900 dark:text-neutral-100">
                            {subjectLabel}
                          </span>
                          <span className="shrink-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                            {formatRelativeTime(draft.updatedAt)}
                          </span>
                        </div>
                        <span className="truncate text-[11.5px] text-neutral-500 dark:text-neutral-400">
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

      <div className="flex items-center gap-2.5">
        <select
          aria-label="Filter by account"
          value={selectedAccountId ?? ''}
          onChange={(e) => {
            const val = e.target.value;
            void selectAccount(val === '' ? null : val);
          }}
          className="h-7 max-w-[220px] rounded-md border border-neutral-200 bg-white px-2 text-[12px] text-neutral-800 outline-none transition-colors hover:border-neutral-300 focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:border-neutral-600"
        >
          <option value="">All accounts</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.email}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => {
            if (hasAccounts && !isSyncing) {
              void triggerSync();
            }
          }}
          disabled={!hasAccounts || isSyncing}
          title={syncTitle}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-2.5 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:cursor-default disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800"
        >
          <span className={`inline-block h-2 w-2 rounded-full ${dotClass}`} />
          <span>{syncLabel}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowAccountModal(true)}
          className="inline-flex h-7 items-center rounded-md bg-neutral-900 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          + Account
        </button>

        <button
          type="button"
          onClick={() => void openPaperCutModal()}
          title="Report paper cut"
          aria-label="Report paper cut"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
        >
          <svg
            aria-hidden="true"
            className="h-3.5 w-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 13V3h7l-1.5 3L10 9H3" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => setShowSettingsModal(true)}
          title="Settings (⌘,)"
          aria-label="Open settings"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
        >
          <svg
            aria-hidden="true"
            className="h-3.5 w-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="8" cy="8" r="2.2" />
            <path d="M13 8a5 5 0 0 0-.1-.9l1.3-1-.9-1.6-1.5.5a5 5 0 0 0-1.5-.9L10 2.5H8l-.3 1.6a5 5 0 0 0-1.5.9l-1.5-.5-.9 1.6 1.3 1a5 5 0 0 0 0 1.8l-1.3 1 .9 1.6 1.5-.5a5 5 0 0 0 1.5.9L8 13.5h2l.3-1.6a5 5 0 0 0 1.5-.9l1.5.5.9-1.6-1.3-1c.1-.3.1-.6.1-.9Z" />
          </svg>
        </button>
      </div>
    </header>
  );
}
