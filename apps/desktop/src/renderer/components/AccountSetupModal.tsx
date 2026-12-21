import { type FormEvent, useEffect, useState } from 'react';
import type { ConnectionTestResult, ImapAccountInput, TlsMode } from '../../shared/ipc.js';
import { useMailStore } from '../store.js';

interface FormState {
  email: string;
  displayName: string;
  password: string;
  protonBridge: boolean;
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
  tlsMode: TlsMode;
}

const INITIAL_FORM: FormState = {
  email: '',
  displayName: '',
  password: '',
  protonBridge: false,
  imapHost: '',
  imapPort: '993',
  smtpHost: '',
  smtpPort: '465',
  tlsMode: 'tls',
};

export function AccountSetupModal() {
  const showAccountModal = useMailStore((s) => s.showAccountModal);
  const setShowAccountModal = useMailStore((s) => s.setShowAccountModal);
  const refreshAccounts = useMailStore((s) => s.refreshAccounts);

  const [providerTab, setProviderTab] = useState<'gmail' | 'microsoft' | 'imap'>('gmail');
  const [gmailClientId, setGmailClientId] = useState('');
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [microsoftClientId, setMicrosoftClientId] = useState('');
  const [connectingMicrosoft, setConnectingMicrosoft] = useState(false);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [discovering, setDiscovering] = useState(false);
  const [discoverNote, setDiscoverNote] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [testedSignature, setTestedSignature] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!showAccountModal) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !connectingGmail && !connectingMicrosoft) {
        setShowAccountModal(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAccountModal, setShowAccountModal, connectingGmail, connectingMicrosoft]);

  if (!showAccountModal) {
    return null;
  }

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSubmitError(null);
  }

  function buildInput(): ImapAccountInput {
    const email = form.email.trim();
    const displayName = form.displayName.trim() || email.split('@')[0] || email;
    return {
      email,
      displayName,
      password: form.password,
      imapHost: form.imapHost.trim(),
      imapPort: Number.parseInt(form.imapPort, 10) || (form.protonBridge ? 1143 : 993),
      smtpHost: form.smtpHost.trim(),
      smtpPort: Number.parseInt(form.smtpPort, 10) || (form.protonBridge ? 1025 : 465),
      tlsMode: form.tlsMode,
    };
  }

  function getSignature(input: ImapAccountInput): string {
    return JSON.stringify([
      input.email,
      input.password,
      input.imapHost,
      input.imapPort,
      input.smtpHost,
      input.smtpPort,
      input.tlsMode,
    ]);
  }

  async function runAutodiscover(emailValue: string, protonBridgeValue: boolean) {
    const targetEmail = emailValue.trim();
    if (!protonBridgeValue && !targetEmail.includes('@')) {
      setDiscoverNote('Enter an email address first to autodiscover servers.');
      return;
    }

    setDiscovering(true);
    setDiscoverNote(null);
    setTestResult(null);
    try {
      const result = await window.mail.autodiscoverImap(
        targetEmail || 'user@proton.me',
        protonBridgeValue,
      );
      setForm((prev) => ({
        ...prev,
        protonBridge: protonBridgeValue,
        imapHost: result.imapHost,
        imapPort: String(result.imapPort),
        smtpHost: result.smtpHost,
        smtpPort: String(result.smtpPort),
        tlsMode: result.tlsMode,
      }));
      const sourceLabel =
        result.source === 'proton-bridge'
          ? 'Proton Mail Bridge defaults applied (127.0.0.1).'
          : result.source === 'ispdb'
            ? 'Detected server settings via provider directory.'
            : 'Estimated server settings — verify host and port.';
      setDiscoverNote(sourceLabel);
    } catch (err) {
      setDiscoverNote(err instanceof Error ? err.message : 'Autodiscover failed.');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleProtonToggle(checked: boolean) {
    updateField('protonBridge', checked);
    if (checked) {
      await runAutodiscover(form.email, true);
    } else {
      setForm((prev) => ({
        ...prev,
        protonBridge: false,
        imapHost: prev.imapHost === '127.0.0.1' ? '' : prev.imapHost,
        imapPort: prev.imapPort === '1143' ? '993' : prev.imapPort,
        smtpHost: prev.smtpHost === '127.0.0.1' ? '' : prev.smtpHost,
        smtpPort: prev.smtpPort === '1025' ? '465' : prev.smtpPort,
        tlsMode: prev.tlsMode === 'proton-bridge' ? 'tls' : prev.tlsMode,
      }));
      setDiscoverNote(null);
    }
  }

  async function handleTestConnection() {
    const input = buildInput();
    if (!input.email || !input.password || !input.imapHost) {
      setTestResult({ ok: false, error: 'Email, app password, and IMAP host are required.' });
      return;
    }

    setTesting(true);
    setTestResult(null);
    setSubmitError(null);
    try {
      const result = await window.mail.testImapConnection(input);
      setTestResult(result);
      setTestedSignature(result.ok ? getSignature(input) : null);
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Connection test failed.',
      });
      setTestedSignature(null);
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const input = buildInput();
    if (!input.email || !input.password || !input.imapHost) {
      setSubmitError('Please fill in your email, app password, and IMAP host.');
      return;
    }

    setSaving(true);
    setSubmitError(null);
    try {
      const signature = getSignature(input);
      if (testedSignature !== signature) {
        const result = await window.mail.testImapConnection(input);
        setTestResult(result);
        if (!result.ok) {
          setTestedSignature(null);
          setSubmitError(result.error ?? 'Connection test failed. Please check your settings.');
          return;
        }
        setTestedSignature(signature);
      }

      await window.mail.addImapAccount(input);
      await refreshAccounts();
      setForm(INITIAL_FORM);
      setDiscoverNote(null);
      setTestResult(null);
      setTestedSignature(null);
      setShowAccountModal(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not add account.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConnectGmail() {
    setConnectingGmail(true);
    setSubmitError(null);
    try {
      await window.mail.connectGmailAccount(gmailClientId.trim() || undefined);
      await refreshAccounts();
      setGmailClientId('');
      setShowAccountModal(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setConnectingGmail(false);
    }
  }

  async function handleConnectMicrosoft() {
    setConnectingMicrosoft(true);
    setSubmitError(null);
    try {
      await window.mail.connectMicrosoftAccount(microsoftClientId.trim() || undefined);
      await refreshAccounts();
      setMicrosoftClientId('');
      setShowAccountModal(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Microsoft sign-in failed.');
    } finally {
      setConnectingMicrosoft(false);
    }
  }

  function handleClose() {
    if (connectingGmail || connectingMicrosoft) {
      return;
    }
    setShowAccountModal(false);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          handleClose();
        }
      }}
    >
      <div className="animate-modal-in w-full max-w-md rounded-xl bg-white shadow-[0_20px_60px_rgba(0,0,0,0.2)] ring-1 ring-black/[0.08] dark:bg-[#18191D] dark:shadow-[0_24px_70px_rgba(0,0,0,0.65)] dark:ring-white/[0.1]">
        <div className="flex items-center justify-between border-b border-black/[0.06] px-5 py-3.5 dark:border-white/[0.07]">
          <h2
            id="account-modal-title"
            className="text-[14.5px] font-semibold tracking-[-0.015em] text-neutral-950 dark:text-[#EDEDEF]"
          >
            Connect Account
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="rounded-[6px] px-1.5 py-0.5 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-[#8E9099] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            ✕
          </button>
        </div>

        <div className="flex border-b border-neutral-200 px-5 pt-2 dark:border-neutral-800">
          <button
            type="button"
            disabled={connectingMicrosoft}
            onClick={() => {
              setProviderTab('gmail');
              setSubmitError(null);
            }}
            className={`border-b-2 px-3 pb-2 text-[13px] font-medium transition-colors ${
              providerTab === 'gmail'
                ? 'border-neutral-900 text-neutral-950 dark:border-neutral-100 dark:text-neutral-50'
                : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
            }`}
          >
            Gmail
          </button>
          <button
            type="button"
            disabled={connectingGmail}
            onClick={() => {
              setProviderTab('microsoft');
              setSubmitError(null);
            }}
            className={`border-b-2 px-3 pb-2 text-[13px] font-medium transition-colors ${
              providerTab === 'microsoft'
                ? 'border-neutral-900 text-neutral-950 dark:border-neutral-100 dark:text-neutral-50'
                : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
            }`}
          >
            Microsoft
          </button>
          <button
            type="button"
            disabled={connectingGmail || connectingMicrosoft}
            onClick={() => {
              setProviderTab('imap');
              setSubmitError(null);
            }}
            className={`border-b-2 px-3 pb-2 text-[13px] font-medium transition-colors ${
              providerTab === 'imap'
                ? 'border-neutral-900 text-neutral-950 dark:border-neutral-100 dark:text-neutral-50'
                : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
            }`}
          >
            IMAP / Proton
          </button>
        </div>

        {providerTab === 'gmail' ? (
          <div className="space-y-4 px-5 py-5">
            <p className="text-[13px] leading-relaxed text-neutral-600 dark:text-neutral-400">
              Sign in with Google via OAuth 2.0 PKCE in your system browser. Tokens stay encrypted
              in your local Keychain.
            </p>
            <button
              type="button"
              disabled={connectingGmail}
              onClick={() => void handleConnectGmail()}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-neutral-900 px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-neutral-200"
            >
              {connectingGmail ? 'Waiting for browser sign-in…' : 'Sign in with Google'}
            </button>
            <div>
              <label
                htmlFor="gmail-client-id"
                className="mb-1 block text-[11.5px] font-medium text-neutral-500 dark:text-neutral-400"
              >
                OAuth Client ID override (optional if set in .env)
              </label>
              <input
                id="gmail-client-id"
                type="text"
                value={gmailClientId}
                onChange={(e) => setGmailClientId(e.target.value)}
                placeholder="123456789-abc.apps.googleusercontent.com"
                className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-[12.5px] text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              />
            </div>
            {submitError && (
              <div className="rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {submitError}
              </div>
            )}
          </div>
        ) : providerTab === 'microsoft' ? (
          <div className="space-y-4 px-5 py-5">
            <p className="text-[13px] leading-relaxed text-neutral-600 dark:text-neutral-400">
              Sign in with Outlook.com, Hotmail, Live, or Microsoft 365 via OAuth 2.0 PKCE in your
              system browser. Tokens stay encrypted in your local Keychain.
            </p>
            <button
              type="button"
              disabled={connectingMicrosoft}
              onClick={() => void handleConnectMicrosoft()}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-neutral-900 px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-neutral-200"
            >
              {connectingMicrosoft ? 'Waiting for browser sign-in…' : 'Sign in with Microsoft'}
            </button>
            <div>
              <label
                htmlFor="microsoft-client-id"
                className="mb-1 block text-[11.5px] font-medium text-neutral-500 dark:text-neutral-400"
              >
                Azure Application (Client) ID (optional if set in .env)
              </label>
              <input
                id="microsoft-client-id"
                type="text"
                value={microsoftClientId}
                onChange={(e) => setMicrosoftClientId(e.target.value)}
                placeholder="00000000-0000-0000-0000-000000000000"
                className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-[12px] text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              />
              <p className="mt-1.5 text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                Register a free Mobile &amp; desktop app in Entra / Azure Portal with redirect URI{' '}
                <code className="font-mono">http://127.0.0.1</code> (no client secret needed).
              </p>
            </div>
            {submitError && (
              <div className="rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {submitError}
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5 px-5 py-4">
            <div>
              <label
                htmlFor="account-email"
                className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
              >
                Email address
              </label>
              <div className="flex gap-2">
                <input
                  id="account-email"
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => updateField('email', e.target.value)}
                  placeholder="you@example.com"
                  className="h-8 min-w-0 flex-1 rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
                <button
                  type="button"
                  disabled={discovering}
                  onClick={() => void runAutodiscover(form.email, form.protonBridge)}
                  className="h-8 shrink-0 rounded-md border border-neutral-300 bg-neutral-50 px-2.5 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                >
                  {discovering ? 'Detecting…' : 'Autodiscover'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="account-password"
                  className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  App Password
                </label>
                <input
                  id="account-password"
                  type="password"
                  required
                  value={form.password}
                  onChange={(e) => updateField('password', e.target.value)}
                  placeholder="••••••••••••"
                  className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>

              <div>
                <label
                  htmlFor="account-name"
                  className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  Display name
                </label>
                <input
                  id="account-name"
                  type="text"
                  value={form.displayName}
                  onChange={(e) => updateField('displayName', e.target.value)}
                  placeholder="Optional"
                  className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50/80 px-3 py-2 text-[12.5px] dark:border-neutral-800 dark:bg-neutral-950/60">
              <span className="font-medium text-neutral-800 dark:text-neutral-200">
                Proton Mail Bridge (127.0.0.1)
              </span>
              <input
                type="checkbox"
                checked={form.protonBridge}
                onChange={(e) => void handleProtonToggle(e.target.checked)}
                className="h-4 w-4 accent-blue-600"
              />
            </label>

            {discoverNote && (
              <p className="text-[12px] text-neutral-500 dark:text-neutral-400">{discoverNote}</p>
            )}

            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2">
                <label
                  htmlFor="imap-host"
                  className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  IMAP host
                </label>
                <input
                  id="imap-host"
                  type="text"
                  required
                  value={form.imapHost}
                  onChange={(e) => updateField('imapHost', e.target.value)}
                  placeholder="imap.example.com"
                  className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>
              <div>
                <label
                  htmlFor="imap-port"
                  className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  IMAP port
                </label>
                <input
                  id="imap-port"
                  type="number"
                  required
                  value={form.imapPort}
                  onChange={(e) => updateField('imapPort', e.target.value)}
                  className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2">
                <label
                  htmlFor="smtp-host"
                  className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  SMTP host
                </label>
                <input
                  id="smtp-host"
                  type="text"
                  value={form.smtpHost}
                  onChange={(e) => updateField('smtpHost', e.target.value)}
                  placeholder="smtp.example.com"
                  className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>
              <div>
                <label
                  htmlFor="smtp-port"
                  className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  SMTP port
                </label>
                <input
                  id="smtp-port"
                  type="number"
                  value={form.smtpPort}
                  onChange={(e) => updateField('smtpPort', e.target.value)}
                  className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="tls-mode"
                className="mb-1 block text-[12px] font-medium text-neutral-700 dark:text-neutral-300"
              >
                TLS mode
              </label>
              <select
                id="tls-mode"
                value={form.tlsMode}
                onChange={(e) => updateField('tlsMode', e.target.value as TlsMode)}
                className="h-8 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              >
                <option value="tls">TLS (implicit SSL/TLS)</option>
                <option value="starttls">STARTTLS</option>
                <option value="proton-bridge">Proton Mail Bridge (127.0.0.1)</option>
              </select>
            </div>

            {testResult && (
              <div
                className={`rounded-md border px-3 py-2 text-[12.5px] ${
                  testResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300'
                    : 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300'
                }`}
              >
                {testResult.ok ? (
                  <span>
                    ✓ Connected
                    {typeof testResult.folderCount === 'number'
                      ? ` · ${testResult.folderCount} ${testResult.folderCount === 1 ? 'folder' : 'folders'}`
                      : ''}
                  </span>
                ) : (
                  <span>✕ {testResult.error ?? 'Connection failed'}</span>
                )}
              </div>
            )}

            {submitError && (
              <p className="text-[12.5px] text-red-600 dark:text-red-400">{submitError}</p>
            )}

            <div className="flex items-center justify-between gap-2 border-t border-neutral-200 pt-3.5 dark:border-neutral-800">
              <button
                type="button"
                disabled={testing || saving}
                onClick={() => void handleTestConnection()}
                className="h-8 rounded-md border border-neutral-300 bg-white px-3 text-[12.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
              >
                {testing ? 'Testing…' : 'Test connection'}
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="h-8 rounded-md px-3 text-[12.5px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || testing}
                  className="h-8 rounded-md bg-neutral-900 px-3.5 text-[12.5px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
                >
                  {saving ? 'Adding…' : 'Add account'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
