import { useEffect, useRef, useState } from 'react';
import type { LlmProviderKind } from '../../shared/ipc.js';
import { useMailStore } from '../store.js';

const SYNC_WINDOW_OPTIONS = [30, 60, 90, 180, 365];
const UNDO_SEND_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'Off' },
  { value: 5, label: '5s' },
  { value: 10, label: '10s' },
];

type SettingsTab = 'accounts' | 'ai' | 'privacy' | 'updates';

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
  const updateAccountSignature = useMailStore((s) => s.updateAccountSignature);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const allowedImageSenders = useMailStore((s) => s.allowedImageSenders);
  const revokeImageSender = useMailStore((s) => s.revokeImageSender);
  const rerunClassifier = useMailStore((s) => s.rerunClassifier);
  const cancelClassifier = useMailStore((s) => s.cancelClassifier);
  const testAiClassifier = useMailStore((s) => s.testAiClassifier);
  const classifierProgress = useMailStore((s) => s.classifierProgress);
  const updateInfo = useMailStore((s) => s.updateInfo);
  const updateProgress = useMailStore((s) => s.updateProgress);
  const checkingUpdates = useMailStore((s) => s.checkingUpdates);
  const checkForUpdates = useMailStore((s) => s.checkForUpdates);
  const installUpdate = useMailStore((s) => s.installUpdate);
  const openUpdateDownload = useMailStore((s) => s.openUpdateDownload);

  const [activeTab, setActiveTab] = useState<SettingsTab>('accounts');
  const [syncWindowDays, setSyncWindowDays] = useState(90);
  const [undoSendDelaySec, setUndoSendDelaySec] = useState(5);
  const [signatureDrafts, setSignatureDrafts] = useState<Record<string, string>>({});
  const [savingSignatureId, setSavingSignatureId] = useState<string | null>(null);
  const [paperCutRepo, setPaperCutRepo] = useState('');
  const [githubTokenInput, setGithubTokenInput] = useState('');
  const [llmEnabled, setLlmEnabled] = useState(false);
  const [llmProvider, setLlmProvider] = useState<LlmProviderKind>('ollama-decision');
  const [llmEndpoint, setLlmEndpoint] = useState(DEFAULT_ENDPOINTS['ollama-decision']);
  const [llmModel, setLlmModel] = useState(DEFAULT_MODELS['ollama-decision']);
  const [llmClassifyUnknownPersonal, setLlmClassifyUnknownPersonal] = useState(true);
  const [llmApiKeyInput, setLlmApiKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const initializedForOpenRef = useRef(false);

  useEffect(() => {
    if (!showSettingsModal) {
      initializedForOpenRef.current = false;
      setSignatureDrafts({});
      return;
    }
    if (!settings || initializedForOpenRef.current) return;
    initializedForOpenRef.current = true;
    setSyncWindowDays(settings.syncWindowDays);
    setUndoSendDelaySec(settings.undoSendDelaySec ?? 5);
    setPaperCutRepo(settings.paperCutRepo);
    setGithubTokenInput('');
    setLlmEnabled(settings.llmEnabled);
    setLlmProvider(settings.llmProvider);
    setLlmEndpoint(settings.llmEndpoint);
    setLlmModel(settings.llmModel);
    setLlmClassifyUnknownPersonal(settings.llmClassifyUnknownPersonal);
    setLlmApiKeyInput('');
    setSavedNotice(null);
    if (useMailStore.getState().classifierProgress?.running) {
      setActiveTab('ai');
    }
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

  const isClassifying = rerunning || Boolean(classifierProgress?.running);

  async function saveCurrentForm() {
    const tokenChanged = githubTokenInput.trim().length > 0;
    await updateSettings({
      syncWindowDays,
      undoSendDelaySec,
      paperCutRepo,
      llmEnabled,
      llmProvider,
      llmEndpoint,
      llmModel,
      llmClassifyUnknownPersonal,
      ...(llmApiKeyInput.trim() ? { llmApiKey: llmApiKeyInput.trim() } : {}),
      ...(tokenChanged ? { githubUpdateToken: githubTokenInput.trim() } : {}),
    });
    setLlmApiKeyInput('');
    setGithubTokenInput('');
    if (tokenChanged) {
      void checkForUpdates();
    }
  }

  async function handleSaveSignature(accountId: string, value: string) {
    setSavingSignatureId(accountId);
    setSavedNotice(null);
    try {
      await updateAccountSignature(accountId, value);
      setSignatureDrafts((prev) => {
        const next = { ...prev };
        delete next[accountId];
        return next;
      });
      setSavedNotice('Email signature saved.');
    } finally {
      setSavingSignatureId((curr) => (curr === accountId ? null : curr));
    }
  }

  async function handleSave() {
    setSaving(true);
    setSavedNotice(null);
    try {
      await saveCurrentForm();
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
      await saveCurrentForm();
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
    setStopping(false);
    setSavedNotice(null);
    setAiTestResult(null);
    try {
      await saveCurrentForm();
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
          res.cancelled
            ? `Stopped — kept ${res.updatedThreads} re-classified thread${res.updatedThreads === 1 ? '' : 's'}.`
            : `Re-classified ${res.updatedThreads} thread${res.updatedThreads === 1 ? '' : 's'}${
                calls > 0 ? ` (${calls} AI call${calls === 1 ? '' : 's'})` : ''
              }.`,
        );
      } else {
        setSavedNotice('Classifier re-run finished.');
      }
    } finally {
      setRerunning(false);
      setStopping(false);
    }
  }

  async function handleCancelClassifier() {
    setStopping(true);
    await cancelClassifier();
  }

  function switchProvider(next: LlmProviderKind) {
    setLlmProvider(next);
    setLlmEndpoint(DEFAULT_ENDPOINTS[next]);
    setLlmModel(DEFAULT_MODELS[next]);
    setAiTestResult(null);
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

  const progressPct =
    classifierProgress && classifierProgress.total > 0
      ? Math.min(100, Math.round((classifierProgress.processed / classifierProgress.total) * 100))
      : classifierProgress?.running
        ? 8
        : 0;

  const navItems: ReadonlyArray<{ id: SettingsTab; label: string; dot?: 'pulse' | 'accent' }> = [
    { id: 'accounts', label: 'Accounts & Sync' },
    {
      id: 'ai',
      label: 'AI Classification',
      dot: isClassifying ? 'pulse' : llmEnabled ? 'accent' : undefined,
    },
    { id: 'privacy', label: 'Privacy & Images' },
    {
      id: 'updates',
      label: 'Updates & Feedback',
      dot: updateInfo?.updateAvailable ? 'accent' : undefined,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setShowSettingsModal(false);
        }
      }}
    >
      <div className="animate-modal-in flex h-[76vh] max-h-[680px] min-h-[480px] w-[68vw] max-w-[920px] min-w-[640px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_24px_70px_rgba(0,0,0,0.24)] ring-1 ring-black/[0.08] dark:bg-[#16171B] dark:shadow-[0_28px_80px_rgba(0,0,0,0.72)] dark:ring-white/[0.1]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-6 py-3.5 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
              Settings
            </h2>
            {isClassifying && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#5E6AD2]/12 px-2 py-0.5 text-[11px] font-medium text-[#5E6AD2] dark:bg-[#717CE6]/20 dark:text-[#A9B1FA]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#5E6AD2] dark:bg-[#8B95F6]" />
                Classifying…
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowSettingsModal(false)}
            aria-label="Close settings"
            className="rounded-[6px] px-2 py-1 text-[13px] text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            ✕
          </button>
        </div>

        {/* Two-column Linear-style body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left navigation rail */}
          <nav
            aria-label="Settings sections"
            className="flex w-[196px] shrink-0 flex-col gap-0.5 border-r border-black/[0.06] bg-[#F8F8F9] p-3 dark:border-white/[0.07] dark:bg-[#121317]"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveTab(item.id)}
                  className={`flex w-full items-center justify-between rounded-[7px] px-3 py-2 text-left text-[12.5px] font-medium transition-colors ${
                    active
                      ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.08] dark:text-[#F4F5F8]'
                      : 'text-neutral-600 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:bg-white/[0.04] dark:hover:text-[#EDEDEF]'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.dot && (
                    <span
                      className={`h-1.5 w-1.5 rounded-full bg-[#5E6AD2] dark:bg-[#8B95F6] ${
                        item.dot === 'pulse' ? 'animate-pulse' : ''
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right content pane */}
          <div className="flex-1 overflow-y-auto px-7 py-6 text-[13px]">
            {activeTab === 'accounts' && (
              <section className="space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
                      Accounts &amp; Sync
                    </h3>
                    <p className="mt-1 text-[12.5px] text-neutral-500 dark:text-[#8E9099]">
                      Manage connected mailboxes and how far back Mino keeps local copies.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsModal(false);
                      setShowAccountModal(true);
                    }}
                    className="shrink-0 rounded-[7px] bg-[#5E6AD2] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                  >
                    + Connect account
                  </button>
                </div>

                {accounts.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-neutral-200 px-4 py-5 text-center text-[12.5px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                    No accounts connected yet.
                  </p>
                ) : (
                  <ul className="divide-y divide-black/[0.06] rounded-lg border border-black/[0.08] dark:divide-white/[0.07] dark:border-white/[0.08]">
                    {accounts.map((acc) => {
                      const sigValue = signatureDrafts[acc.id] ?? acc.signature ?? '';
                      const sigDirty = sigValue !== (acc.signature ?? '');
                      const sigSaving = savingSignatureId === acc.id;
                      return (
                        <li key={acc.id} className="space-y-2.5 px-4 py-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate font-medium text-neutral-900 dark:text-[#EDEDEF]">
                                {acc.email}
                              </p>
                              <p className="mt-0.5 text-[11.5px] text-neutral-500 uppercase dark:text-[#8E9099]">
                                {acc.kind}
                                {acc.imapHost ? ` · ${acc.imapHost}` : ''}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void removeAccount(acc.id)}
                              className="rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                            >
                              Remove
                            </button>
                          </div>

                          <div className="space-y-1.5 border-t border-black/[0.05] pt-2.5 dark:border-white/[0.06]">
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor={`account-signature-${acc.id}`}
                                className="text-[11.5px] font-medium text-neutral-500 dark:text-[#8E9099]"
                              >
                                Email signature
                              </label>
                              <button
                                type="button"
                                data-testid="account-signature-save"
                                disabled={sigSaving}
                                onClick={() => void handleSaveSignature(acc.id, sigValue)}
                                className={`rounded-[6px] px-2.5 py-0.5 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                                  sigDirty
                                    ? 'bg-[#5E6AD2] text-white hover:bg-[#525EC4] dark:bg-[#717CE6] dark:hover:bg-[#808BEB]'
                                    : 'bg-white text-neutral-600 ring-1 ring-black/[0.08] hover:bg-neutral-50 hover:text-neutral-900 dark:bg-white/[0.06] dark:text-[#C5C7D0] dark:ring-white/[0.08] dark:hover:bg-white/[0.1] dark:hover:text-white'
                                }`}
                              >
                                {sigSaving ? 'Saving…' : 'Save'}
                              </button>
                            </div>
                            <textarea
                              id={`account-signature-${acc.id}`}
                              data-testid="account-signature-input"
                              rows={2}
                              value={sigValue}
                              onChange={(e) =>
                                setSignatureDrafts((prev) => ({
                                  ...prev,
                                  [acc.id]: e.target.value,
                                }))
                              }
                              placeholder="Optional plain-text signature appended to new emails and replies"
                              className="w-full resize-y rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-[12px] leading-relaxed text-neutral-900 placeholder:text-neutral-400 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:placeholder:text-neutral-500"
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                <div className="flex items-center justify-between gap-6 rounded-lg border border-black/[0.07] bg-neutral-50/70 px-4 py-3.5 dark:border-white/[0.08] dark:bg-white/[0.025]">
                  <div>
                    <span className="font-medium text-neutral-900 dark:text-[#EDEDEF]">
                      Local sync window
                    </span>
                    <p className="mt-0.5 text-[12px] text-neutral-500 dark:text-[#8E9099]">
                      Applies to newly added accounts and full resyncs. Older mail stays searchable
                      via server search.
                    </p>
                  </div>
                  <select
                    value={syncWindowDays}
                    onChange={(e) => setSyncWindowDays(Number(e.target.value))}
                    className="h-8 shrink-0 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                  >
                    {SYNC_WINDOW_OPTIONS.map((days) => (
                      <option key={days} value={days}>
                        Last {days} days
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-between gap-6 rounded-lg border border-black/[0.07] bg-neutral-50/70 px-4 py-3.5 dark:border-white/[0.08] dark:bg-white/[0.025]">
                  <div>
                    <span className="font-medium text-neutral-900 dark:text-[#EDEDEF]">
                      Undo Send
                    </span>
                    <p className="mt-0.5 text-[12px] text-neutral-500 dark:text-[#8E9099]">
                      Brief delay before sending mail so you can cancel and restore the draft.
                    </p>
                  </div>
                  <fieldset
                    aria-label="Undo Send delay"
                    className="inline-flex shrink-0 rounded-[7px] border-0 bg-black/[0.05] p-0.5 dark:bg-white/[0.06]"
                  >
                    {UNDO_SEND_OPTIONS.map((opt) => {
                      const active = undoSendDelaySec === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-testid={`undo-send-delay-${opt.value}`}
                          onClick={() => {
                            setUndoSendDelaySec(opt.value);
                            void updateSettings({ undoSendDelaySec: opt.value });
                          }}
                          className={`rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                            active
                              ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                              : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </fieldset>
                </div>
              </section>
            )}

            {activeTab === 'ai' && (
              <section className="space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
                      AI Classification
                    </h3>
                    <p className="mt-1 text-[12.5px] text-neutral-500 dark:text-[#8E9099]">
                      Run locally on your Mac or Linux homeserver via Ollama, or connect a cloud
                      provider. Decisions are cached per sender; attachments are never sent.
                    </p>
                  </div>
                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-black/[0.08] bg-neutral-50 px-3 py-1.5 text-[12px] font-medium text-neutral-800 dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#EDEDEF]">
                    <input
                      type="checkbox"
                      aria-label="Enable AI classification"
                      checked={llmEnabled}
                      onChange={(e) => setLlmEnabled(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#5E6AD2]"
                    />
                    <span>{llmEnabled ? 'Enabled' : 'Disabled'}</span>
                  </label>
                </div>

                {llmEnabled ? (
                  <div className="space-y-4 rounded-xl border border-black/[0.08] bg-neutral-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.025]">
                    {/* Local vs Cloud segmented switch */}
                    <div className="flex items-center justify-between gap-3">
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
                          className={`rounded-[5px] px-3 py-1 text-[12px] font-medium transition-colors ${
                            isLocalProvider(llmProvider)
                              ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                              : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                          }`}
                        >
                          Local / Homeserver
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
                          className={`rounded-[5px] px-3 py-1 text-[12px] font-medium transition-colors ${
                            !isLocalProvider(llmProvider)
                              ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                              : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                          }`}
                        >
                          Cloud API
                        </button>
                      </div>
                      <span className="text-[11.5px] text-neutral-500 dark:text-[#8E9099]">
                        {isLocalProvider(llmProvider)
                          ? 'Private — mail stays on your own hardware'
                          : 'Sends sender, subject & first 500 chars'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3.5">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                          Provider
                        </span>
                        <select
                          value={llmProvider}
                          onChange={(e) => switchProvider(e.target.value as LlmProviderKind)}
                          className="h-8.5 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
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
                          className="h-8.5 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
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
                              className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[11.5px] transition-colors ${
                                active
                                  ? 'bg-[#5E6AD2]/14 font-semibold text-[#4752B8] ring-1 ring-[#5E6AD2]/35 dark:bg-[#717CE6]/22 dark:text-[#A9B1FA] dark:ring-[#717CE6]/45'
                                  : 'bg-white text-neutral-700 ring-1 ring-black/[0.08] hover:bg-neutral-100 dark:bg-neutral-950 dark:text-[#C5C7D0] dark:ring-white/[0.08] dark:hover:bg-white/[0.06]'
                              }`}
                            >
                              <span className="font-mono">{preset.id}</span>
                              <span className="text-[10.5px] text-neutral-400 dark:text-[#8E9099]">
                                {preset.note}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <label className="flex flex-col gap-1">
                      <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                        Endpoint URL
                      </span>
                      <input
                        type="url"
                        value={llmEndpoint}
                        onChange={(e) => setLlmEndpoint(e.target.value)}
                        className="h-8.5 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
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
                          className="h-8.5 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                        />
                      </div>
                    )}

                    <label className="flex items-start gap-2.5 pt-0.5">
                      <input
                        type="checkbox"
                        checked={llmClassifyUnknownPersonal}
                        onChange={(e) => setLlmClassifyUnknownPersonal(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#5E6AD2]"
                      />
                      <span className="text-[12px] leading-snug text-neutral-600 dark:text-[#9A9CA5]">
                        <strong className="font-medium text-neutral-800 dark:text-[#EDEDEF]">
                          Also check unknown senders in Personal
                        </strong>{' '}
                        — catches invoices, orders, and alerts from companies you haven’t replied
                        to. Threads you replied to always stay Personal and are never sent.
                      </span>
                    </label>

                    {/* Live progress bar & Stop control */}
                    {classifierProgress &&
                      (classifierProgress.running || classifierProgress.total > 0) && (
                        <div
                          role="status"
                          aria-live="polite"
                          className="space-y-2 rounded-lg border border-black/[0.08] bg-white px-3.5 py-3 dark:border-white/[0.09] dark:bg-[#121317]"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-[12px] font-medium text-neutral-900 dark:text-[#EDEDEF]">
                                {classifierProgress.running
                                  ? classifierProgress.phase === 'rules'
                                    ? 'Running deterministic rules…'
                                    : `Classifying ${classifierProgress.processed} of ${classifierProgress.total} threads`
                                  : classifierProgress.cancelled
                                    ? `Stopped at ${classifierProgress.processed} of ${classifierProgress.total} threads`
                                    : `Finished checking ${classifierProgress.total} threads`}
                              </p>
                              <p className="mt-0.5 truncate text-[11px] text-neutral-500 dark:text-[#8E9099]">
                                {classifierProgress.updatedThreads} moved ·{' '}
                                {classifierProgress.networkCalls} AI call
                                {classifierProgress.networkCalls === 1 ? '' : 's'}
                                {classifierProgress.running && classifierProgress.currentSender
                                  ? ` · ${classifierProgress.currentSender}`
                                  : ''}
                              </p>
                            </div>
                            {classifierProgress.running ? (
                              <button
                                type="button"
                                disabled={stopping}
                                onClick={() => void handleCancelClassifier()}
                                className="shrink-0 rounded-[6px] bg-red-500/12 px-2.5 py-1 text-[11.5px] font-medium text-red-600 transition-colors hover:bg-red-500/20 disabled:opacity-50 dark:bg-red-500/15 dark:text-red-400 dark:hover:bg-red-500/25"
                              >
                                {stopping ? 'Stopping…' : 'Stop'}
                              </button>
                            ) : (
                              <span className="shrink-0 tabular-nums text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                                {classifierProgress.cancelled ? 'Stopped' : '100%'}
                              </span>
                            )}
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.08]">
                            <div
                              style={{
                                width: `${
                                  classifierProgress.running || classifierProgress.cancelled
                                    ? progressPct
                                    : 100
                                }%`,
                              }}
                              className={`h-full rounded-full transition-all duration-200 ${
                                classifierProgress.cancelled
                                  ? 'bg-amber-500'
                                  : classifierProgress.running
                                    ? 'bg-[#5E6AD2] dark:bg-[#717CE6]'
                                    : 'bg-emerald-500'
                              }`}
                            />
                          </div>
                        </div>
                      )}

                    {aiTestResult && (
                      <p
                        className={`rounded-md px-3 py-2 text-[12px] ${
                          aiTestResult.ok
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-500/10 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {aiTestResult.message}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <span className="text-[11px] text-neutral-500 dark:text-[#8E9099]">
                        {llmProvider === 'ollama-decision'
                          ? `Pull once on server: ollama pull ${llmModel || 'nimble'}`
                          : llmProvider === 'ollama'
                            ? `Pull once on server: ollama pull ${llmModel || 'qwen3:4b'}`
                            : 'Cached per sender in SQLite'}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={testingAi || isClassifying}
                          onClick={() => void handleTestAiConnection()}
                          className="rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                        >
                          {testingAi ? 'Testing…' : 'Test connection'}
                        </button>
                        <button
                          type="button"
                          disabled={isClassifying || testingAi}
                          onClick={() => void handleRerunClassifier()}
                          className="rounded-md bg-[#5E6AD2] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] disabled:opacity-50 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                        >
                          {isClassifying ? 'Re-classifying…' : 'Save & re-run classifier'}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-black/[0.1] px-5 py-6 text-center dark:border-white/[0.1]">
                    <p className="text-[13px] font-medium text-neutral-800 dark:text-[#EDEDEF]">
                      AI classification is off
                    </p>
                    <p className="mt-1 text-[12px] text-neutral-500 dark:text-[#8E9099]">
                      Mino currently sorts mail using fast local header &amp; keyword rules only.
                      Toggle it on above to connect Ollama or a cloud model.
                    </p>
                  </div>
                )}
              </section>
            )}

            {activeTab === 'privacy' && (
              <section className="space-y-4">
                <div>
                  <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
                    Remote Images Allowlist
                  </h3>
                  <p className="mt-1 text-[12.5px] text-neutral-500 dark:text-[#8E9099]">
                    Remote images are blocked by default to prevent tracking pixels. Senders you
                    trust with “Always for this sender” appear here.
                  </p>
                </div>
                {allowedImageSenders.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-neutral-200 px-4 py-5 text-center text-[12.5px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                    No senders allowlisted.
                  </p>
                ) : (
                  <ul className="max-h-72 divide-y divide-black/[0.06] overflow-y-auto rounded-lg border border-black/[0.08] dark:divide-white/[0.07] dark:border-white/[0.08]">
                    {allowedImageSenders.map((item) => (
                      <li
                        key={item.address}
                        className="flex items-center justify-between px-4 py-2.5"
                      >
                        <span className="truncate font-mono text-[12px] text-neutral-800 dark:text-neutral-200">
                          {item.address}
                        </span>
                        <button
                          type="button"
                          onClick={() => void revokeImageSender(item.address)}
                          className="rounded px-2.5 py-1 text-[11.5px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                        >
                          Revoke
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {activeTab === 'updates' && (
              <section className="space-y-6">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
                        App Updates
                      </h3>
                      <p className="mt-1 text-[12.5px] text-neutral-500 dark:text-[#8E9099]">
                        Checks GitHub Releases automatically in the background (every 15 min, on
                        focus, and on wake) and pings you when a newer build is ready.
                        {updateInfo ? ` Installed: v${updateInfo.currentVersion}.` : ''}
                        {updateInfo?.checkedAt
                          ? ` Last checked ${new Date(updateInfo.checkedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}.`
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={checkingUpdates}
                      onClick={() => void checkForUpdates()}
                      className="shrink-0 rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                    >
                      {checkingUpdates ? 'Checking…' : 'Check for updates'}
                    </button>
                  </div>

                  {updateInfo &&
                    (() => {
                      const isUpdating =
                        updateProgress !== null &&
                        (updateProgress.stage === 'downloading' ||
                          updateProgress.stage === 'mounting' ||
                          updateProgress.stage === 'installing' ||
                          updateProgress.stage === 'relaunching');
                      return (
                        <div className="space-y-2.5 rounded-lg border border-black/[0.07] bg-neutral-50/80 px-4 py-3 text-[12.5px] dark:border-white/[0.08] dark:bg-white/[0.025]">
                          <div className="flex items-center justify-between gap-3">
                            {updateInfo.updateAvailable && updateInfo.latestVersion ? (
                              <>
                                <span className="font-medium text-neutral-900 dark:text-[#EDEDEF]">
                                  Mino v{updateInfo.latestVersion} is available
                                </span>
                                <div className="flex shrink-0 items-center gap-2">
                                  {updateInfo.canInstallInApp ? (
                                    <button
                                      type="button"
                                      disabled={isUpdating}
                                      onClick={() => void installUpdate()}
                                      className="rounded-[6px] bg-[#5E6AD2] px-3 py-1 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] disabled:opacity-50 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                                    >
                                      {isUpdating ? 'Updating…' : 'Update & Restart'}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => void openUpdateDownload()}
                                      className="rounded-[6px] bg-[#5E6AD2] px-3 py-1 text-[12px] font-medium text-white transition-colors hover:bg-[#525EC4] dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                                    >
                                      Download {updateInfo.dmgUrl ? '.dmg' : 'Release'}
                                    </button>
                                  )}
                                </div>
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
                                No public GitHub Releases found for{' '}
                                <code className="font-mono">
                                  {paperCutRepo.trim() || 'patlov/mino'}
                                </code>
                                . If the repository is private, add a read-only GitHub token below
                                or make the repository public.
                              </span>
                            )}
                          </div>

                          {isUpdating && updateProgress && (
                            <div className="space-y-1.5 pt-1">
                              <div className="flex items-center justify-between text-[11.5px] text-neutral-600 dark:text-[#9A9CA5]">
                                <span>{updateProgress.message || 'Updating…'}</span>
                                <span className="tabular-nums font-mono">
                                  {updateProgress.percent}%
                                </span>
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
                            <p className="rounded-md bg-red-500/10 px-2.5 py-1.5 text-[11.5px] text-red-600 dark:text-red-400">
                              {updateProgress.error}
                            </p>
                          )}
                        </div>
                      );
                    })()}

                  <div className="space-y-1.5 pt-1">
                    <div className="flex max-w-md items-center justify-between">
                      <span className="text-[11.5px] font-medium text-neutral-600 dark:text-neutral-400">
                        GitHub token (optional, only needed for private repos)
                      </span>
                      {settings?.githubUpdateTokenSet && (
                        <button
                          type="button"
                          onClick={async () => {
                            await updateSettings({ githubUpdateToken: null });
                            setSavedNotice('GitHub update token removed.');
                          }}
                          className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                        >
                          Remove saved token
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      value={githubTokenInput}
                      onChange={(e) => setGithubTokenInput(e.target.value)}
                      placeholder={
                        settings?.githubUpdateTokenSet
                          ? 'Saved in Keychain — enter new token to replace'
                          : 'ghp_… or github_pat_… (Contents: Read-only)'
                      }
                      className="h-8.5 w-full max-w-md rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-black/[0.06] pt-5 dark:border-white/[0.07]">
                  <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-neutral-900 dark:text-[#EDEDEF]">
                    Paper-Cut Feedback
                  </h3>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-[12px] text-neutral-500 dark:text-[#8E9099]">
                      GitHub repository (<code className="font-mono">owner/repo</code>) used for
                      issue reports and release update checks
                    </span>
                    <input
                      type="text"
                      value={paperCutRepo}
                      onChange={(e) => setPaperCutRepo(e.target.value)}
                      placeholder="patlov/mino"
                      className="h-8.5 max-w-md rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[12.5px] text-neutral-900 outline-none focus:border-[#5E6AD2] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </label>
                </div>
              </section>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-black/[0.06] bg-[#F7F7F8]/80 px-6 py-3 dark:border-white/[0.07] dark:bg-[#121317]">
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
