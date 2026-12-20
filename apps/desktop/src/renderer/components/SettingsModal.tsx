import { useEffect, useRef, useState } from 'react';
import type { LlmProviderKind } from '../../shared/ipc.js';
import { useMailStore } from '../store.js';

const SYNC_WINDOW_OPTIONS = [30, 60, 90, 180, 365];

const DEFAULT_ENDPOINTS: Record<LlmProviderKind, string> = {
  'ollama-decision': 'http://127.0.0.1:11434/v1/systemone',
  ollama: 'http://127.0.0.1:11434/api/chat',
  jev: 'https://api.typesafe.ai/v1/systemone',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openai: 'https://api.openai.com/v1/chat/completions',
  custom: 'https://api.openai.com/v1/chat/completions',
};

const DEFAULT_MODELS: Record<LlmProviderKind, string> = {
  'ollama-decision': 'nimble',
  ollama: 'qwen3:4b',
  jev: 'jev-1',
  anthropic: 'claude-haiku-4-5',
  openai: 'gpt-4o-mini',
  custom: 'gpt-4o-mini',
};

const MODEL_PRESETS: Record<LlmProviderKind, ReadonlyArray<{ id: string; note: string }>> = {
  'ollama-decision': [
    { id: 'nimble', note: '9B · Best accuracy' },
    { id: 'clef-flash', note: '9B · Fast' },
    { id: 'tev1', note: '4B · Lightweight' },
    { id: 'd3:4b', note: '4B · Compact' },
  ],
  ollama: [
    { id: 'qwen3:4b', note: '2.5 GB · Great DE/EN' },
    { id: 'qwen3:8b', note: '5 GB · Strongest' },
    { id: 'llama3.2', note: '2 GB · Fast' },
  ],
  jev: [{ id: 'jev-1', note: 'System One decision API' }],
  anthropic: [
    { id: 'claude-haiku-4-5', note: 'Fast & cheap' },
    { id: 'claude-sonnet-4-5', note: 'Highest accuracy' },
  ],
  openai: [
    { id: 'gpt-4o-mini', note: 'Fast & cheap' },
    { id: 'gpt-4.1-mini', note: 'Strong JSON' },
  ],
  custom: [],
};

function isLocalProvider(provider: LlmProviderKind): boolean {
  return provider === 'ollama-decision' || provider === 'ollama';
}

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
  const testAiClassifier = useMailStore((s) => s.testAiClassifier);
  const updateInfo = useMailStore((s) => s.updateInfo);
  const checkingUpdates = useMailStore((s) => s.checkingUpdates);
  const checkForUpdates = useMailStore((s) => s.checkForUpdates);
  const openUpdateDownload = useMailStore((s) => s.openUpdateDownload);

  const [syncWindowDays, setSyncWindowDays] = useState(90);
  const [paperCutRepo, setPaperCutRepo] = useState('');
  const [llmEnabled, setLlmEnabled] = useState(false);
  const [llmProvider, setLlmProvider] = useState<LlmProviderKind>('ollama-decision');
  const [llmEndpoint, setLlmEndpoint] = useState(DEFAULT_ENDPOINTS['ollama-decision']);
  const [llmModel, setLlmModel] = useState(DEFAULT_MODELS['ollama-decision']);
  const [llmClassifyUnknownPersonal, setLlmClassifyUnknownPersonal] = useState(true);
  const [llmApiKeyInput, setLlmApiKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; message: string } | null>(null);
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
    setLlmClassifyUnknownPersonal(settings.llmClassifyUnknownPersonal);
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
        llmClassifyUnknownPersonal,
        ...(llmApiKeyInput.trim() ? { llmApiKey: llmApiKeyInput.trim() } : {}),
      });
      setLlmApiKeyInput('');
      setSavedNotice('Settings saved.');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestAiConnection() {
    setTestingAi(true);
    setAiTestResult(null);
    setSavedNotice(null);
    try {
      await updateSettings({
        syncWindowDays,
        paperCutRepo,
        llmEnabled,
        llmProvider,
        llmEndpoint,
        llmModel,
        llmClassifyUnknownPersonal,
        ...(llmApiKeyInput.trim() ? { llmApiKey: llmApiKeyInput.trim() } : {}),
      });
      setLlmApiKeyInput('');
      const res = await testAiClassifier();
      if (res.ok) {
        const pct =
          typeof res.confidence === 'number' ? ` (${Math.round(res.confidence * 100)}%)` : '';
        setAiTestResult({
          ok: true,
          message: `Connected in ${res.latencyMs}ms — test invoice classified as "${res.bucket}"${pct}.`,
        });
      } else {
        setAiTestResult({
          ok: false,
          message: res.error || 'Could not reach AI endpoint.',
        });
      }
    } finally {
      setTestingAi(false);
    }
  }

  async function handleRerunClassifier() {
    setRerunning(true);
    setSavedNotice(null);
    setAiTestResult(null);
    try {
      await updateSettings({
        syncWindowDays,
        paperCutRepo,
        llmEnabled,
        llmProvider,
        llmEndpoint,
        llmModel,
        llmClassifyUnknownPersonal,
        ...(llmApiKeyInput.trim() ? { llmApiKey: llmApiKeyInput.trim() } : {}),
      });
      setLlmApiKeyInput('');
      const res = await rerunClassifier();
      if (res) {
        const calls = res.networkCalls ?? 0;
        const failed = res.failedCalls ?? 0;
        if (failed > 0 && res.lastError) {
          setAiTestResult({
            ok: false,
            message: `${failed} AI call${failed === 1 ? '' : 's'} failed: ${res.lastError}`,
          });
        }
        setSavedNotice(
          `Re-classified ${res.updatedThreads} thread${res.updatedThreads === 1 ? '' : 's'}${
            calls > 0 ? ` (${calls} AI call${calls === 1 ? '' : 's'})` : ''
          }.`,
        );
      } else {
        setSavedNotice('Classifier re-run finished.');
      }
    } finally {
      setRerunning(false);
    }
  }

  function switchProvider(next: LlmProviderKind) {
    setLlmProvider(next);
    setLlmEndpoint(DEFAULT_ENDPOINTS[next]);
    setLlmModel(DEFAULT_MODELS[next]);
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

          {/* AI Classification */}
          <section className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400">
                  AI Classification
                </h3>
                <p className="mt-0.5 text-[11.5px] text-neutral-500 dark:text-neutral-400">
                  Off by default. Run locally on your Mac via Ollama (Jev-style decision model or
                  LLM) or send snippets to a cloud provider. Cached per sender; never sends
                  attachments.
                </p>
              </div>
              <input
                type="checkbox"
                aria-label="Enable AI classification"
                checked={llmEnabled}
                onChange={(e) => setLlmEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#5E6AD2]"
              />
            </div>

            {llmEnabled && (
              <div className="space-y-3 rounded-lg border border-black/[0.08] bg-neutral-50/80 p-3 dark:border-white/[0.08] dark:bg-white/[0.025]">
                {/* Local vs Cloud segmented switch */}
                <div className="flex items-center justify-between gap-2">
                  <div
                    role="tablist"
                    aria-label="AI execution mode"
                    className="inline-flex rounded-[7px] bg-black/[0.05] p-0.5 dark:bg-white/[0.06]"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isLocalProvider(llmProvider)}
                      onClick={() => {
                        if (!isLocalProvider(llmProvider)) {
                          switchProvider('ollama-decision');
                        }
                      }}
                      className={`rounded-[5px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        isLocalProvider(llmProvider)
                          ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                          : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                      }`}
                    >
                      Local (On Mac)
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!isLocalProvider(llmProvider)}
                      onClick={() => {
                        if (isLocalProvider(llmProvider)) {
                          switchProvider('anthropic');
                        }
                      }}
                      className={`rounded-[5px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        !isLocalProvider(llmProvider)
                          ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                          : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                      }`}
                    >
                      Cloud API
                    </button>
                  </div>
                  <span className="text-[11px] text-neutral-500 dark:text-[#8E9099]">
                    {isLocalProvider(llmProvider)
                      ? 'Private — mail stays on your Mac'
                      : 'Sends sender, subject & 500 chars'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                      Provider
                    </span>
                    <select
                      value={llmProvider}
                      onChange={(e) => switchProvider(e.target.value as LlmProviderKind)}
                      className="h-8 rounded-md border border-neutral-200 bg-white px-2 text-[12.5px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    >
                      {isLocalProvider(llmProvider) ? (
                        <>
                          <option value="ollama-decision">Ollama Decision (Jev)</option>
                          <option value="ollama">Ollama LLM</option>
                        </>
                      ) : (
                        <>
                          <option value="anthropic">Anthropic (Claude)</option>
                          <option value="openai">OpenAI</option>
                          <option value="jev">Jev API (TypeSafe)</option>
                          <option value="custom">Custom OpenAI-compatible</option>
                        </>
                      )}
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
                      className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </label>
                </div>

                {/* Clickable model preset chips */}
                {MODEL_PRESETS[llmProvider].length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {MODEL_PRESETS[llmProvider].map((preset) => {
                      const active = llmModel.trim() === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setLlmModel(preset.id)}
                          className={`inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] transition-colors ${
                            active
                              ? 'bg-[#5E6AD2]/14 font-semibold text-[#4752B8] ring-1 ring-[#5E6AD2]/35 dark:bg-[#717CE6]/22 dark:text-[#A9B1FA] dark:ring-[#717CE6]/45'
                              : 'bg-white text-neutral-700 ring-1 ring-black/[0.08] hover:bg-neutral-100 dark:bg-neutral-950 dark:text-[#C5C7D0] dark:ring-white/[0.08] dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="font-mono">{preset.id}</span>
                          <span className="text-[10px] text-neutral-400 dark:text-[#8E9099]">
                            {preset.note}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {llmProvider === 'ollama-decision' && (
                  <p className="rounded-md bg-black/[0.03] px-2.5 py-1.5 text-[11px] text-neutral-600 dark:bg-white/[0.04] dark:text-[#9A9CA5]">
                    Requires Ollama 0.35+. Run{' '}
                    <code className="font-mono text-neutral-900 dark:text-[#EDEDEF]">
                      ollama pull {llmModel || 'nimble'}
                    </code>{' '}
                    once in Terminal for fast, calibrated stack classification without JSON parsing.
                  </p>
                )}

                {llmProvider === 'ollama' && (
                  <p className="rounded-md bg-black/[0.03] px-2.5 py-1.5 text-[11px] text-neutral-600 dark:bg-white/[0.04] dark:text-[#9A9CA5]">
                    Run{' '}
                    <code className="font-mono text-neutral-900 dark:text-[#EDEDEF]">
                      ollama pull {llmModel || 'qwen3:4b'}
                    </code>{' '}
                    once in Terminal. Uses strict JSON schema output.
                  </p>
                )}

                <label className="flex flex-col gap-1">
                  <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                    Endpoint URL
                  </span>
                  <input
                    type="url"
                    value={llmEndpoint}
                    onChange={(e) => setLlmEndpoint(e.target.value)}
                    className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                  />
                </label>

                {!isLocalProvider(llmProvider) && (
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
                      className="h-8 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </div>
                )}

                <label className="flex items-start gap-2 pt-0.5">
                  <input
                    type="checkbox"
                    checked={llmClassifyUnknownPersonal}
                    onChange={(e) => setLlmClassifyUnknownPersonal(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#5E6AD2]"
                  />
                  <span className="text-[11.5px] leading-snug text-neutral-600 dark:text-[#9A9CA5]">
                    <strong className="font-medium text-neutral-800 dark:text-[#EDEDEF]">
                      Also check unknown senders in Personal
                    </strong>{' '}
                    — catches invoices, orders, and alerts from companies you haven’t replied to.
                    Threads you replied to always stay Personal and are never sent.
                  </span>
                </label>

                {aiTestResult && (
                  <p
                    className={`rounded-md px-2.5 py-1.5 text-[11.5px] ${
                      aiTestResult.ok
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'bg-red-500/10 text-red-700 dark:text-red-300'
                    }`}
                  >
                    {aiTestResult.message}
                  </p>
                )}

                <div className="flex items-center justify-end gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={testingAi || rerunning}
                    onClick={() => void handleTestAiConnection()}
                    className="rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                  >
                    {testingAi ? 'Testing…' : 'Test connection'}
                  </button>
                  <button
                    type="button"
                    disabled={rerunning || testingAi}
                    onClick={() => void handleRerunClassifier()}
                    className="rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                  >
                    {rerunning ? 'Re-classifying…' : 'Save & re-run classifier now'}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* App Updates */}
          <section className="space-y-2.5 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400">
                  App Updates
                </h3>
                <p className="mt-0.5 text-[11.5px] text-neutral-500 dark:text-neutral-400">
                  Checks GitHub Releases for newer macOS <code className="font-mono">.dmg</code>{' '}
                  builds.
                  {updateInfo ? ` Current: v${updateInfo.currentVersion}.` : ''}
                </p>
              </div>
              <button
                type="button"
                disabled={checkingUpdates}
                onClick={() => void checkForUpdates()}
                className="shrink-0 rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
              >
                {checkingUpdates ? 'Checking…' : 'Check for updates'}
              </button>
            </div>

            {updateInfo && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-black/[0.07] bg-neutral-50/80 px-3 py-2 text-[12px] dark:border-white/[0.08] dark:bg-white/[0.025]">
                {updateInfo.updateAvailable && updateInfo.latestVersion ? (
                  <>
                    <span className="font-medium text-neutral-900 dark:text-[#EDEDEF]">
                      Mino v{updateInfo.latestVersion} is available
                    </span>
                    <button
                      type="button"
                      onClick={() => void openUpdateDownload()}
                      className="shrink-0 rounded-[6px] bg-[#5E6AD2] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[#525EC4] dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                    >
                      Download {updateInfo.dmgUrl ? '.dmg' : 'Release'}
                    </button>
                  </>
                ) : updateInfo.error ? (
                  <span className="text-neutral-500 dark:text-[#8E9099]">
                    Couldn’t check GitHub Releases ({updateInfo.error}).
                  </span>
                ) : updateInfo.latestVersion ? (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    You’re up to date (v{updateInfo.currentVersion}).
                  </span>
                ) : (
                  <span className="text-neutral-500 dark:text-[#8E9099]">
                    No GitHub Releases published yet for {paperCutRepo.trim() || 'patlov/mino'}.
                  </span>
                )}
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
                placeholder="patlov/mino"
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
