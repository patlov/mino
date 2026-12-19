import { useEffect } from 'react';
import { useMailStore } from '../store.js';

export function UndoToast() {
  const toast = useMailStore((s) => s.toast);
  const dismissToast = useMailStore((s) => s.dismissToast);
  const undoLastAction = useMailStore((s) => s.undoLastAction);

  useEffect(() => {
    if (!toast) {
      return;
    }

    const remainingMs = Math.max(0, toast.expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      if (useMailStore.getState().toast?.id === toast.id) {
        dismissToast();
      }
    }, remainingMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [toast, dismissToast]);

  if (!toast) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-neutral-800/80 bg-neutral-900 px-3.5 py-2 text-[13px] text-neutral-100 shadow-lg dark:border-neutral-200/80 dark:bg-neutral-100 dark:text-neutral-900"
    >
      <span className="max-w-[360px] truncate font-medium">{toast.label}</span>

      {toast.undoable && toast.actionId && (
        <button
          type="button"
          onClick={() => void undoLastAction()}
          className="inline-flex items-center gap-1.5 rounded-md bg-white/12 px-2 py-0.5 text-[12px] font-medium text-white transition-colors hover:bg-white/20 dark:bg-neutral-900/10 dark:text-neutral-900 dark:hover:bg-neutral-900/20"
        >
          <span>Undo</span>
          <kbd className="rounded bg-white/15 px-1 py-0 font-mono text-[10.5px] leading-4 text-neutral-200 dark:bg-neutral-900/15 dark:text-neutral-700">
            Z
          </kbd>
        </button>
      )}

      <button
        type="button"
        onClick={dismissToast}
        aria-label="Dismiss notification"
        title="Dismiss"
        className="inline-flex h-5 w-5 items-center justify-center rounded text-[15px] leading-none text-neutral-400 transition-colors hover:bg-white/10 hover:text-white dark:text-neutral-500 dark:hover:bg-neutral-900/10 dark:hover:text-neutral-900"
      >
        ×
      </button>
    </div>
  );
}
