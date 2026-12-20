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
      className="animate-toast-in fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 rounded-[10px] bg-[#18191D] px-3.5 py-2 text-[12.5px] text-[#EDEDEF] shadow-[0_10px_30px_rgba(0,0,0,0.28)] ring-1 ring-white/[0.12] dark:bg-[#23252B] dark:ring-white/[0.14]"
    >
      <span className="max-w-[360px] truncate font-medium tracking-[-0.01em]">{toast.label}</span>

      {toast.undoable && toast.actionId && (
        <button
          type="button"
          onClick={() => void undoLastAction()}
          className="inline-flex items-center gap-1.5 rounded-[6px] bg-white/[0.1] px-2 py-0.5 text-[12px] font-medium text-white transition-colors hover:bg-white/[0.18]"
        >
          <span>Undo</span>
          <kbd className="rounded bg-white/[0.12] px-1 py-0 font-mono text-[10px] leading-4 text-neutral-200">
            Z
          </kbd>
        </button>
      )}

      <button
        type="button"
        onClick={dismissToast}
        aria-label="Dismiss notification"
        title="Dismiss"
        className="inline-flex h-5 w-5 items-center justify-center rounded-[5px] text-[14px] leading-none text-neutral-400 transition-colors hover:bg-white/[0.1] hover:text-white"
      >
        ×
      </button>
    </div>
  );
}
