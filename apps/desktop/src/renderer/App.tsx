import { useEffect } from 'react';
import { AccountSetupModal } from './components/AccountSetupModal.js';
import { MessageList } from './components/MessageList.js';
import { ReaderPane } from './components/ReaderPane.js';
import { TopBar } from './components/TopBar.js';
import { useMailStore } from './store.js';

export function App() {
  const bootstrap = useMailStore((s) => s.bootstrap);
  const refreshInbox = useMailStore((s) => s.refreshInbox);
  const collapseStack = useMailStore((s) => s.collapseStack);
  const expandedStackKey = useMailStore((s) => s.expandedStackKey);
  const showAccountModal = useMailStore((s) => s.showAccountModal);
  const updateSyncStatus = useMailStore((s) => s.updateSyncStatus);
  const setHoveredLinkUrl = useMailStore((s) => s.setHoveredLinkUrl);
  const bootError = useMailStore((s) => s.bootError);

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

    return () => {
      unsubThreads();
      unsubSyncStatus();
      unsubLinkHover();
    };
  }, [bootstrap, refreshInbox, updateSyncStatus, setHoveredLinkUrl]);

  useEffect(() => {
    if (expandedStackKey === null || showAccountModal) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        collapseStack();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [expandedStackKey, showAccountModal, collapseStack]);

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
    </div>
  );
}
