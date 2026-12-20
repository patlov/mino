import { useEffect, useRef, useState } from 'react';
import type { LlmProviderKind } from '../../shared/ipc.js';
import { useMailStore } from '../store.js';

const SYNC_WINDOW_OPTIONS = [30, 60, 90, 180, 365];

const DEFAULT_ENDPOINTS: Record<LlmProviderKind, string> = {
  anthropic: 'https://api.anthropic.com/v1/messages',
  openai: 'https://api.openai.com/v1/chat/completions',
  ollama: 'http://127.0.0.1:11434/api/chat',
  custom: 'https://api.openai.com/v1/chat/completions',
};

const DEFAULT_MODELS: Record<LlmProviderKind, string> = {
  anthropic: 'claude-3-5-haiku-latest',
  openai: 'gpt-4o-mini',
  ollama: 'llama3.2',
  custom: 'gpt-4o-mini',
};

export function SettingsModal() {
  const showSettingsModal = useMailStore((s) => s.showSettingsModal);
  const setShowSettingsModal = useMailStore((s) => s.setShowSettingsModal);
  const settings = useMailStore((s) => s.settings);
  const updateSettings = useMailStore((s) => s.updateSettings);
  const accounts = useMailStore((s) => s.accounts);
  const removeAccount = useMailStore((s) => s.removeAccount);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const allowedImageSenders = useMailStore((s) => s.allowedImageSenders);
  const revokeImageSender = useMailStore((s) => s.revokeImageSender);
  const rerunClassifier = useMailStore((s) => s.rerunClassifier);

  const [syncWindowDays, setSyncWindowDays] = useState(90);
  const [paperCutRepo, setPaperCutRepo] = useState('');
  const [llmEnabled, setLlmEnabled] = useState(false);
  const [llmProvider, setLlmProvider] = useState<LlmProviderKind>('anthropic');
  const [llmEndpoint, setLlmEndpoint] = useState(DEFAULT_ENDPOINTS.anthropic);
  const [llmModel, setLlmModel] = useState(DEFAULT_MODELS.anthropic);
  const [llmApiKeyInput, setLlmApiKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const initializedForOpenRef = useRef(false);

  useEffect(() => {
    if (!showSettingsModal) {
      initializedForOpenRef.current = false;
      return;
    }
    if (!settings || initializedForOpenRef.current) return;
    initializedForOpenRef.current = true;
    setSyncWindowDays(settings.syncWindowDays);
    setPaperCutRepo(settings.paperCutRepo);
    setLlmEnabled(settings.llmEnabled);
    setLlmProvider(settings.llmProvider);
    setLlmEndpoint(settings.llmEndpoint);
    setLlmModel(settings.llmModel);
    setLlmApiKeyInput('');
    setSavedNotice(null);
  }, [showSettingsModal, settings]);

  useEffect(() => {
    if (!showSettingsModal) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowSettingsModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [showSettingsModal, setShowSettingsModal]);

  if (!showSettingsModal) {
    return null;
  }

  async function handleSave() {
    setSaving(true);
    setSavedNotice(null);
    try {
      await updateSettings({
        syncWindowDays,
        paperCutRepo,
        llmEnabled,
        llmProvider,
        llmEndpoint,
        llmModel,
        ...(llmApiKeyInput.trim() ? { llmApiKey: llmApiKeyInput.trim() } : {}),
      });
      setLlmApiKeyInput('');
      setSavedNotice('Settings saved.');
    } finally {
      setSaving(false);
    }
  }

  async function handleClearApiKey() {
    setSaving(true);
    setSavedNotice(null);
    try {
      await updateSettings({ llmApiKey: null });
      setLlmApiKeyInput('');
      setSavedNotice('API key removed from Keychain.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setShowSettingsModal(false);
        }
      }}
    >
      <div className="animate-modal-in flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-white shadow-[0_20px_60px_rgba(0,0,0,0.2)] ring-1 ring-black/[0.08] dark:bg-[#18191D] dark:shadow-[0_24px_70px_rgba(0,0,0,0.65)] dark:ring-white/[0.1]">
        <div className="flex items-center justify-between border-b border-black/[0.06] px-5 py-3.5 dark:border-white/[0.07]">
          <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
            Settings
          </h2>
          <button
            type="button"
            onClick={() => setShowSettingsModal(false)}
            aria-label="Close settings"
            className="rounded-[6px] px-2 py-1 text-[13px] text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4 text-[13px]">
          {/* Accounts & Sync Window */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400">
                Accounts &amp; Sync
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowSettingsModal(false);
                  setShowAccountModal(true);
                }}
                className="text-[12px] font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
              >
                + Connect account
              </button>
            </div>

            {accounts.length === 0 ? (
              <p className="rounded-lg border border-dashed border-neutral-200 px-3 py-2.5 text-[12.5px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                No accounts connected yet.
              </p>
            ) : (
              <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                {accounts.map((acc) => (
                  <li key={acc.id} className="flex items-center justify-between px-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-neutral-900 dark:text-neutral-100">
                        {acc.email}
                      </p>
                      <p className="text-[11.5px] text-neutral-500 uppercase dark:text-neutral-400">
                        {acc.kind}
                        {acc.imapHost ? ` · ${acc.imapHost}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removeAccount(acc.id)}
                      className="rounded px-2 py-1 text-[12px] font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <label className="flex items-center justify-between gap-3">
              <div>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  Local sync window
                </span>
                <p className="text-[11.5px] text-neutral-500 dark:text-neutral-400">
                  Applies to newly added accounts and full resyncs. Older mail stays searchable via
                  Search.
                </p>
              </div>
              <select
                value={syncWindowDays}
                onChange={(e) => setSyncWindowDays(Number(e.target.value))}
                className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
              >
                {SYNC_WINDOW_OPTIONS.map((days) => (
                  <option key={days} value={days}>
                    Last {days} days
                  </option>
                ))}
              </select>
            </label>
          </section>

          {/* Remote Images Allowlist */}
          <section className="space-y-2.5 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400">
              Remote Images Allowlist
            </h3>
            <p className="text-[12px] text-neutral-500 dark:text-neutral-400">
              Remote images are blocked by default to prevent tracking pixels. Senders you trust
              with “Always for this sender” appear here.
            </p>
            {allowedImageSenders.length === 0 ? (
              <p className="rounded-lg border border-dashed border-neutral-200 px-3 py-2 text-[12px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                No senders allowlisted.
              </p>
            ) : (
              <ul className="max-h-32 divide-y divide-neutral-200 overflow-y-auto rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                {allowedImageSenders.map((item) => (
                  <li key={item.address} className="flex items-center justify-between px-3 py-1.5">
                    <span className="truncate font-mono text-[12px] text-neutral-800 dark:text-neutral-200">
                      {item.address}
                    </span>
                    <button
                      type="button"
                      onClick={() => void revokeImageSender(item.address)}
                      className="rounded px-2 py-0.5 text-[11.5px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Optional AI Classifier Fallback */}
          <section className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400">
                  Optional AI Classifier Fallback
                </h3>
                <p className="mt-0.5 text-[11.5px] text-neutral-500 dark:text-neutral-400">
                  Off by default. Only runs on ambiguous threads; sends sender, subject, and first
                  500 chars (never attachments). Cached per sender.
                </p>
              </div>
              <input
                type="checkbox"
                aria-label="Enable optional AI classifier fallback"
                checked={llmEnabled}
                onChange={(e) => setLlmEnabled(e.target.checked)}
                className="h-4 w-4 accent-blue-600"
              />
            </div>

            {llmEnabled && (
              <div className="space-y-2.5 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 dark:border-neutral-800 dark:bg-neutral-900/50">
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                      Provider
                    </span>
                    <select
                      value={llmProvider}
                      onChange={(e) => {
                        const next = e.target.value as LlmProviderKind;
                        setLlmProvider(next);
                        setLlmEndpoint(DEFAULT_ENDPOINTS[next]);
                        setLlmModel(DEFAULT_MODELS[next]);
                      }}
                      className="h-8 rounded-md border border-neutral-200 bg-white px-2 text-[12.5px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    >
                      <option value="anthropic">Anthropic</option>
                      <option value="openai">OpenAI</option>
                      <option value="ollama">Ollama (local)</option>
                      <option value="custom">Custom OpenAI-compatible</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                      Model
                    </span>
                    <input
                      type="text"
                      value={llmModel}
                      onChange={(e) => setLlmModel(e.target.value)}
                      className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                    Endpoint URL
                  </span>
                  <input
                    type="url"
                    value={llmEndpoint}
                    onChange={(e) => setLlmEndpoint(e.target.value)}
                    className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                  />
                </label>

                {llmProvider !== 'ollama' && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                        API Key (stored in Keychain)
                      </span>
                      {settings?.llmHasApiKey && (
                        <button
                          type="button"
                          onClick={() => void handleClearApiKey()}
                          className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                        >
                          Remove saved key
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      value={llmApiKeyInput}
                      onChange={(e) => setLlmApiKeyInput(e.target.value)}
                      placeholder={
                        settings?.llmHasApiKey
                          ? 'Saved in Keychain — enter new key to replace'
                          : 'Paste API key…'
                      }
                      className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => void rerunClassifier()}
                    className="rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                  >
                    Re-run classifier now
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Paper-Cut Feedback Repo */}
          <section className="space-y-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400">
              Paper-Cut Feedback
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-neutral-600 dark:text-neutral-400">
                GitHub repository (<code className="font-mono">owner/repo</code>)
              </span>
              <input
                type="text"
                value={paperCutRepo}
                onChange={(e) => setPaperCutRepo(e.target.value)}
                placeholder="yourname/stack-mail"
                className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12.5px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
              />
            </label>
          </section>
        </div>

        <div className="flex items-center justify-between border-t border-black/[0.06] bg-[#F7F7F8]/80 px-5 py-3 dark:border-white/[0.07] dark:bg-[#141518]">
          <span className="text-[12px] text-emerald-600 dark:text-emerald-400">
            {savedNotice ?? ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="h-8 rounded-[7px] bg-white px-3 text-[12.5px] font-medium text-neutral-700 shadow-2xs ring-1 ring-black/[0.08] transition-colors hover:bg-neutral-50 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.08] dark:hover:bg-white/[0.1]"
            >
              Close
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="h-8 rounded-[7px] bg-[#5E6AD2] px-3.5 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[#525EC4] disabled:opacity-50 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
            >
              {saving ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
