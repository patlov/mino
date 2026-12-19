import { type ActiveView, useMailStore } from '../store.js';

const VIEWS: Array<{ id: ActiveView; label: string }> = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'starred', label: 'Starred' },
  { id: 'search', label: 'Search' },
];

export function TopBar() {
  const accounts = useMailStore((s) => s.accounts);
  const selectedAccountId = useMailStore((s) => s.selectedAccountId);
  const activeView = useMailStore((s) => s.activeView);
  const syncStatuses = useMailStore((s) => s.syncStatuses);
  const setActiveView = useMailStore((s) => s.setActiveView);
  const selectAccount = useMailStore((s) => s.selectAccount);
  const triggerSync = useMailStore((s) => s.triggerSync);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);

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
      </div>
    </header>
  );
}
