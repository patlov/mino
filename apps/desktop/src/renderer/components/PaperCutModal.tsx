import { useEffect, useState } from 'react';
import { useMailStore } from '../store.js';

export function PaperCutModal() {
  const showPaperCutModal = useMailStore((s) => s.showPaperCutModal);
  const paperCutContext = useMailStore((s) => s.paperCutContext);
  const closePaperCutModal = useMailStore((s) => s.closePaperCutModal);
  const showToast = useMailStore((s) => s.showToast);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [repo, setRepo] = useState('');
  const [includeScreenshot, setIncludeScreenshot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!showPaperCutModal || !paperCutContext) return;
    setTitle('');
    setDescription('');
    setRepo(paperCutContext.repo);
    setIncludeScreenshot(false);
    setError(null);
  }, [showPaperCutModal, paperCutContext]);

  useEffect(() => {
    if (!showPaperCutModal) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closePaperCutModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [showPaperCutModal, closePaperCutModal]);

  if (!showPaperCutModal || !paperCutContext) {
    return null;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!paperCutContext) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await window.mail.submitPaperCutReport({
        title: title.trim() || 'Paper cut report',
        description,
        repo: repo.trim(),
        includeScreenshot,
        screenshotDataUrl: includeScreenshot ? paperCutContext.screenshotDataUrl : null,
        appVersion: paperCutContext.appVersion,
        electronVersion: paperCutContext.electronVersion,
        osInfo: paperCutContext.osInfo,
      });
      if (!res.ok) {
        setError(res.error ?? 'Could not open paper-cut issue.');
        return;
      }
      closePaperCutModal();
      showToast(
        res.mode === 'api'
          ? 'Paper-cut issue created on GitHub.'
          : 'Opened pre-filled GitHub issue in browser.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Report paper cut"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          closePaperCutModal();
        }
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-950"
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
          <div>
            <h2 className="text-[15px] font-semibold text-neutral-900 dark:text-neutral-100">
              Report paper cut
            </h2>
            <p className="text-[11.5px] text-neutral-500 dark:text-neutral-400">
              Log a small annoyance so it gets fixed. Mail content is never attached automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={closePaperCutModal}
            aria-label="Close paper cut dialog"
            className="rounded-md px-2 py-1 text-[13px] text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-[13px]">
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-neutral-700 dark:text-neutral-300">
              Summary
            </span>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Pressing Escape in search should clear filter"
              className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-neutral-700 dark:text-neutral-300">
              What felt rough?
            </span>
            <textarea
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What you expected vs. what happened…"
              className="rounded-md border border-neutral-200 bg-white p-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-neutral-700 dark:text-neutral-300">
              GitHub repository (<code className="font-mono">owner/repo</code>)
            </span>
            <input
              type="text"
              required
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="yourname/stack-mail"
              className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12.5px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </label>

          <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11.5px] text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900/60 dark:text-neutral-400">
            <span className="font-medium text-neutral-700 dark:text-neutral-300">Included:</span>{' '}
            Stack Mail {paperCutContext.appVersion} · Electron {paperCutContext.electronVersion} ·{' '}
            {paperCutContext.osInfo}
          </div>

          {paperCutContext.screenshotDataUrl && (
            <div className="space-y-2 rounded-lg border border-neutral-200 p-2.5 dark:border-neutral-800">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeScreenshot}
                  onChange={(e) => setIncludeScreenshot(e.target.checked)}
                  className="h-4 w-4 accent-blue-600"
                />
                <span className="text-[12px] font-medium text-neutral-700 dark:text-neutral-300">
                  Save optional screenshot locally for this issue (preview below)
                </span>
              </label>
              <img
                src={paperCutContext.screenshotDataUrl}
                alt="Optional app screenshot preview"
                className={`max-h-40 w-full rounded border border-neutral-200 object-contain transition-opacity dark:border-neutral-700 ${
                  includeScreenshot ? 'opacity-100' : 'opacity-45'
                }`}
              />
            </div>
          )}

          {error && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:bg-red-950/50 dark:text-red-300">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-neutral-800">
          <button
            type="button"
            onClick={closePaperCutModal}
            className="h-8 rounded-md border border-neutral-200 bg-white px-3 text-[12.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="h-8 rounded-md bg-neutral-900 px-3.5 text-[12.5px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            {submitting ? 'Opening…' : 'Open GitHub Issue'}
          </button>
        </div>
      </form>
    </div>
  );
}
