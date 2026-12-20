import { type FormEvent, useEffect, useRef, useState } from 'react';
import type {
  AgentRule,
  AgentRulePreview,
  AskInboxCitation,
  AskInboxResult,
  StackRow,
} from '../../shared/ipc.js';
import { useMailStore } from '../store.js';

const ASK_STARTER_CHIPS = [
  'Recent invoices',
  'Active deliveries',
  'Latest verification codes',
  'Unanswered threads',
] as const;

const RULE_EXAMPLE_CHIPS = [
  'Archive marketing emails older than 7 days',
  'Star any invoice over 100 EUR',
  'Archive OTP codes older than 1 day',
  'Move emails from riedel.com to marketing',
] as const;

function formatShortDate(timestampMs: number): string {
  if (!timestampMs) {
    return '';
  }
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) {
    return 'Yesterday';
  }

  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatRelativeTime(timestampMs: number): string {
  if (!timestampMs) {
    return '';
  }
  const diffMs = Math.max(0, Date.now() - timestampMs);
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) {
    return 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) {
    return `${diffDays}d ago`;
  }
  return formatShortDate(timestampMs);
}

function formatBucketLabel(bucket: string, stacksMeta: StackRow[]): string {
  if (!bucket) {
    return 'Inbox';
  }
  if (bucket === 'personal') {
    return 'Personal';
  }
  const match = stacksMeta.find((s) => s.key === bucket);
  if (match?.title) {
    return match.title;
  }
  return bucket.charAt(0).toUpperCase() + bucket.slice(1).replace(/[-_]/g, ' ');
}

export function AgentModal() {
  const showAgentModal = useMailStore((s) => s.showAgentModal);
  const agentModalTab = useMailStore((s) => s.agentModalTab);
  const agentRules = useMailStore((s) => s.agentRules);
  const stacksMeta = useMailStore((s) => s.stacksMeta);
  const expandedStackKey = useMailStore((s) => s.expandedStackKey);
  const selectedAccountId = useMailStore((s) => s.selectedAccountId);

  const setShowAgentModal = useMailStore((s) => s.setShowAgentModal);
  const refreshAgentRules = useMailStore((s) => s.refreshAgentRules);
  const selectThread = useMailStore((s) => s.selectThread);
  const setActiveView = useMailStore((s) => s.setActiveView);
  const toggleStack = useMailStore((s) => s.toggleStack);
  const collapseStack = useMailStore((s) => s.collapseStack);
  const refreshInbox = useMailStore((s) => s.refreshInbox);
  const showToast = useMailStore((s) => s.showToast);

  // Ask Inbox state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState<AskInboxResult | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const askNonceRef = useRef(0);
  const askInputRef = useRef<HTMLInputElement>(null);

  // Agent Rules state
  const [rulePrompt, setRulePrompt] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<AgentRulePreview | null>(null);
  const [previewPrompt, setPreviewPrompt] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [runningRuleId, setRunningRuleId] = useState<number | null>(null);
  const [togglingRuleId, setTogglingRuleId] = useState<number | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<number | null>(null);
  const previewNonceRef = useRef(0);
  const ruleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!showAgentModal) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowAgentModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [showAgentModal, setShowAgentModal]);

  useEffect(() => {
    if (!showAgentModal) return;
    const frame = window.requestAnimationFrame(() => {
      if (agentModalTab === 'ask') {
        askInputRef.current?.focus();
      } else {
        ruleInputRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showAgentModal, agentModalTab]);

  if (!showAgentModal) {
    return null;
  }

  const enabledRulesCount = agentRules.filter((rule) => rule.enabled).length;

  async function runAsk(rawQuestion: string) {
    const trimmed = rawQuestion.trim();
    if (!trimmed) return;
    const reqId = ++askNonceRef.current;
    setAsking(true);
    setAskError(null);
    try {
      const result = await window.mail.askInbox(trimmed, selectedAccountId);
      if (reqId !== askNonceRef.current) return;
      setAskResult(result);
    } catch (err) {
      if (reqId !== askNonceRef.current) return;
      setAskError(err instanceof Error ? err.message : 'Could not answer your question.');
    } finally {
      if (reqId === askNonceRef.current) {
        setAsking(false);
      }
    }
  }

  function handleAskSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runAsk(question);
  }

  function handleAskChipClick(chip: string) {
    setQuestion(chip);
    void runAsk(chip);
  }

  function handleOpenCitation(citation: AskInboxCitation) {
    setShowAgentModal(false);
    setActiveView('inbox');
    if (citation.bucket === 'personal') {
      collapseStack();
    } else if (expandedStackKey !== citation.bucket) {
      toggleStack(citation.bucket);
    }
    void selectThread(citation.threadId);
  }

  async function runPreview(rawPrompt: string) {
    const trimmed = rawPrompt.trim();
    if (!trimmed) return;
    const reqId = ++previewNonceRef.current;
    setPreviewing(true);
    setRuleError(null);
    try {
      const result = await window.mail.previewAgentRule(trimmed);
      if (reqId !== previewNonceRef.current) return;
      setPreview(result);
      setPreviewPrompt(trimmed);
    } catch (err) {
      if (reqId !== previewNonceRef.current) return;
      setPreview(null);
      setRuleError(err instanceof Error ? err.message : 'Could not preview this rule.');
    } finally {
      if (reqId === previewNonceRef.current) {
        setPreviewing(false);
      }
    }
  }

  async function handleSaveRule(promptToSave: string) {
    const trimmed = promptToSave.trim();
    if (!trimmed || savingRule) return;
    setSavingRule(true);
    setRuleError(null);
    try {
      const res = await window.mail.createAgentRule(trimmed);
      if (res.error || !res.rule) {
        setRuleError(res.error || 'Could not create rule. Try specifying an action and condition.');
        return;
      }
      await refreshAgentRules();
      setRulePrompt('');
      setPreview(null);
      setPreviewPrompt('');
      showToast(`Saved rule "${res.rule.name}"`);
    } catch (err) {
      setRuleError(err instanceof Error ? err.message : 'Could not create rule.');
    } finally {
      setSavingRule(false);
    }
  }

  function handleRuleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runPreview(rulePrompt);
  }

  function handleRuleExampleClick(example: string) {
    setRulePrompt(example);
    void runPreview(example);
  }

  async function handleToggleRule(rule: AgentRule) {
    setTogglingRuleId(rule.id);
    try {
      await window.mail.toggleAgentRule(rule.id, !rule.enabled);
      await refreshAgentRules();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update rule');
    } finally {
      setTogglingRuleId((current) => (current === rule.id ? null : current));
    }
  }

  async function handleRunRule(rule: AgentRule) {
    setRunningRuleId(rule.id);
    try {
      const res = await window.mail.runAgentRule(rule.id);
      await Promise.all([refreshInbox(), refreshAgentRules()]);
      showToast(res.summary);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not run rule');
    } finally {
      setRunningRuleId((current) => (current === rule.id ? null : current));
    }
  }

  async function handleDeleteRule(rule: AgentRule) {
    setDeletingRuleId(rule.id);
    try {
      await window.mail.deleteAgentRule(rule.id);
      await refreshAgentRules();
      showToast(`Deleted rule "${rule.name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete rule');
    } finally {
      setDeletingRuleId((current) => (current === rule.id ? null : current));
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mino Agent"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setShowAgentModal(false);
        }
      }}
    >
      <div className="animate-modal-in flex max-h-[78vh] w-[64vw] max-w-[780px] min-w-[540px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_24px_70px_rgba(0,0,0,0.24)] ring-1 ring-black/[0.08] dark:bg-[#16171B] dark:shadow-[0_28px_80px_rgba(0,0,0,0.72)] dark:ring-white/[0.1]">
        {/* Top header bar */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-black/[0.06] px-5 py-3 dark:border-white/[0.07]">
          <div className="flex items-center gap-3">
            <div
              role="tablist"
              aria-label="Mino Agent sections"
              className="inline-flex rounded-[7px] bg-black/[0.05] p-0.5 dark:bg-white/[0.06]"
            >
              <button
                type="button"
                role="tab"
                id="agent-tab-ask"
                aria-selected={agentModalTab === 'ask'}
                aria-controls="agent-panel-ask"
                onClick={() => setShowAgentModal(true, 'ask')}
                className={`rounded-[5px] px-3 py-1 text-[12.5px] font-medium transition-colors ${
                  agentModalTab === 'ask'
                    ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                    : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                }`}
              >
                Ask Inbox
              </button>
              <button
                type="button"
                role="tab"
                id="agent-tab-rules"
                aria-selected={agentModalTab === 'rules'}
                aria-controls="agent-panel-rules"
                onClick={() => setShowAgentModal(true, 'rules')}
                className={`inline-flex items-center gap-1.5 rounded-[5px] px-3 py-1 text-[12.5px] font-medium transition-colors ${
                  agentModalTab === 'rules'
                    ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#25272F] dark:text-[#F4F5F8]'
                    : 'text-neutral-600 hover:text-neutral-900 dark:text-[#9A9CA5] dark:hover:text-[#EDEDEF]'
                }`}
              >
                <span>Agent Rules</span>
                {enabledRulesCount > 0 && (
                  <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#5E6AD2]/14 px-1.5 py-0.25 font-mono text-[10.5px] font-semibold tabular-nums text-[#4752B8] dark:bg-[#717CE6]/22 dark:text-[#A9B1FA]">
                    {enabledRulesCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <kbd className="rounded-[5px] border border-black/[0.08] bg-neutral-50 px-1.5 py-0.5 font-sans text-[11px] font-medium text-neutral-500 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-[#8E9099]">
              ⌘J
            </kbd>
            <button
              type="button"
              onClick={() => setShowAgentModal(false)}
              aria-label="Close Mino Agent"
              className="rounded-[6px] px-2 py-1 text-[13px] text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Tab 1: Ask Inbox */}
        {agentModalTab === 'ask' && (
          <div
            id="agent-panel-ask"
            role="tabpanel"
            aria-labelledby="agent-tab-ask"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <form
              onSubmit={handleAskSubmit}
              className="flex shrink-0 items-center gap-2 border-b border-black/[0.06] bg-[#F8F8F9]/75 px-5 py-3.5 dark:border-white/[0.07] dark:bg-[#121317]/80"
            >
              <input
                ref={askInputRef}
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask anything about your mail… e.g. How much did I pay ImmoScout24?"
                className="h-9 flex-1 rounded-lg border border-neutral-200 bg-white px-3 text-[13px] text-neutral-900 placeholder-neutral-400 outline-none transition-colors focus:border-[#5E6AD2] dark:border-white/[0.1] dark:bg-[#1A1B20] dark:text-[#EDEDEF] dark:placeholder-[#6F727C] dark:focus:border-[#717CE6]"
              />
              {askResult && !asking && (
                <button
                  type="button"
                  onClick={() => {
                    askNonceRef.current += 1;
                    setQuestion('');
                    setAskResult(null);
                    setAskError(null);
                    askInputRef.current?.focus();
                  }}
                  className="h-9 shrink-0 rounded-[7px] px-2.5 text-[12px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-800 dark:text-[#8E9099] dark:hover:bg-white/[0.06] dark:hover:text-[#EDEDEF]"
                >
                  Clear
                </button>
              )}
              <button
                type="submit"
                disabled={asking || !question.trim()}
                className="h-9 shrink-0 rounded-[7px] bg-[#5E6AD2] px-4 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[#525EC4] disabled:opacity-45 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
              >
                {asking ? 'Asking…' : 'Ask'}
              </button>
            </form>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
              {/* Starter chips when no answer yet */}
              {!askResult && !asking && (
                <div className="space-y-3">
                  <p className="text-[11.5px] font-medium tracking-[0.01em] text-neutral-500 dark:text-[#8E9099]">
                    Try asking
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {ASK_STARTER_CHIPS.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => handleAskChipClick(chip)}
                        className="rounded-lg border border-black/[0.08] bg-neutral-50/80 px-3 py-1.5 text-[12.5px] font-medium text-neutral-700 transition-colors hover:border-[#5E6AD2]/40 hover:bg-[#5E6AD2]/[0.06] hover:text-[#4752B8] dark:border-white/[0.09] dark:bg-white/[0.03] dark:text-[#D5D7DE] dark:hover:border-[#717CE6]/45 dark:hover:bg-[#717CE6]/[0.12] dark:hover:text-[#C4CAFF]"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Error banner */}
              {askError && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3.5 py-2.5 text-[12.5px] text-red-700 dark:text-red-300"
                >
                  {askError}
                </div>
              )}

              {/* Loading skeleton */}
              {asking && (
                <div
                  role="status"
                  aria-live="polite"
                  className="space-y-4 rounded-xl border border-black/[0.07] bg-neutral-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.025]"
                >
                  <div className="flex items-center gap-2 text-[12px] font-medium text-[#5E6AD2] dark:text-[#A9B1FA]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#5E6AD2] dark:bg-[#8B95F6]" />
                    <span>Searching your inbox…</span>
                  </div>
                  <div className="space-y-2">
                    <div className="h-3 w-11/12 animate-pulse rounded bg-black/[0.07] dark:bg-white/[0.08]" />
                    <div className="h-3 w-4/5 animate-pulse rounded bg-black/[0.06] dark:bg-white/[0.06]" />
                    <div className="h-3 w-2/3 animate-pulse rounded bg-black/[0.05] dark:bg-white/[0.05]" />
                  </div>
                </div>
              )}

              {/* Answer + Citations */}
              {askResult && !asking && (
                <div className="space-y-5">
                  <div className="rounded-xl border border-black/[0.08] bg-neutral-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.025]">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-semibold tracking-[0.01em] text-neutral-500 uppercase dark:text-[#8E9099]">
                        Answer
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 font-mono text-[10.5px] font-medium ${
                          askResult.usedLlm
                            ? 'bg-[#5E6AD2]/12 text-[#4752B8] dark:bg-[#717CE6]/20 dark:text-[#A9B1FA]'
                            : 'bg-black/[0.055] text-neutral-600 dark:bg-white/[0.08] dark:text-[#9A9CA5]'
                        }`}
                      >
                        {askResult.usedLlm ? askResult.model || 'LLM' : 'Local index'}
                      </span>
                    </div>
                    <p className="whitespace-pre-line text-[13px] leading-[1.6] text-neutral-900 dark:text-[#EDEDEF]">
                      {askResult.answer}
                    </p>
                  </div>

                  {askResult.citations.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h3 className="text-[11.5px] font-semibold tracking-[0.01em] text-neutral-500 dark:text-[#8E9099]">
                          Sources · {askResult.citations.length}
                        </h3>
                        <span className="text-[11px] text-neutral-400 dark:text-[#6F727C]">
                          Click a source to open thread
                        </span>
                      </div>
                      <ul className="divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] dark:divide-white/[0.07] dark:border-white/[0.08]">
                        {askResult.citations.map((citation) => {
                          const sender = citation.fromName || citation.fromAddr;
                          const bucketLabel = formatBucketLabel(citation.bucket, stacksMeta);
                          return (
                            <li key={citation.threadId}>
                              <button
                                type="button"
                                onClick={() => handleOpenCitation(citation)}
                                className="group flex w-full flex-col gap-1 bg-white px-4 py-3 text-left transition-colors hover:bg-neutral-50 focus-visible:bg-neutral-50 focus-visible:outline-none dark:bg-[#16171B] dark:hover:bg-white/[0.04] dark:focus-visible:bg-white/[0.04]"
                              >
                                <div className="flex items-center justify-between gap-3">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-[12.5px] font-semibold text-neutral-900 group-hover:text-[#5E6AD2] dark:text-[#EDEDEF] dark:group-hover:text-[#A9B1FA]">
                                      {sender}
                                    </span>
                                    <span className="shrink-0 rounded bg-black/[0.055] px-1.5 text-[10.5px] font-medium leading-[16px] text-neutral-600 dark:bg-white/[0.08] dark:text-[#9A9CA5]">
                                      {bucketLabel}
                                    </span>
                                  </div>
                                  <span className="shrink-0 text-[11px] tabular-nums text-neutral-500 dark:text-[#8E9099]">
                                    {formatShortDate(citation.date)}
                                  </span>
                                </div>
                                <p className="truncate text-[12.5px] font-medium text-neutral-800 dark:text-[#D5D7DE]">
                                  {citation.subject || '(No subject)'}
                                </p>
                                {citation.snippet && (
                                  <p className="line-clamp-2 text-[12px] leading-snug text-neutral-500 dark:text-[#8E9099]">
                                    {citation.snippet}
                                  </p>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 2: Agent Rules */}
        {agentModalTab === 'rules' && (
          <div
            id="agent-panel-rules"
            role="tabpanel"
            aria-labelledby="agent-tab-rules"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {/* Rule composer bar */}
            <div className="shrink-0 space-y-2.5 border-b border-black/[0.06] bg-[#F8F8F9]/75 px-5 py-3.5 dark:border-white/[0.07] dark:bg-[#121317]/80">
              <form onSubmit={handleRuleFormSubmit} className="flex items-center gap-2">
                <input
                  ref={ruleInputRef}
                  type="text"
                  value={rulePrompt}
                  onChange={(e) => {
                    setRulePrompt(e.target.value);
                    if (ruleError) setRuleError(null);
                  }}
                  placeholder='Describe a rule… e.g. "Archive marketing emails older than 7 days"'
                  className="h-9 flex-1 rounded-lg border border-neutral-200 bg-white px-3 text-[13px] text-neutral-900 placeholder-neutral-400 outline-none transition-colors focus:border-[#5E6AD2] dark:border-white/[0.1] dark:bg-[#1A1B20] dark:text-[#EDEDEF] dark:placeholder-[#6F727C] dark:focus:border-[#717CE6]"
                />
                <button
                  type="submit"
                  disabled={previewing || !rulePrompt.trim()}
                  className="h-9 shrink-0 rounded-[7px] bg-white px-3 text-[12.5px] font-medium text-neutral-700 shadow-2xs ring-1 ring-black/[0.08] transition-colors hover:bg-neutral-50 disabled:opacity-45 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.09] dark:hover:bg-white/[0.1]"
                >
                  {previewing ? 'Previewing…' : 'Preview'}
                </button>
                <button
                  type="button"
                  disabled={savingRule || !rulePrompt.trim()}
                  onClick={() => void handleSaveRule(rulePrompt)}
                  className="h-9 shrink-0 rounded-[7px] bg-[#5E6AD2] px-3.5 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[#525EC4] disabled:opacity-45 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                >
                  {savingRule ? 'Creating…' : 'Create rule'}
                </button>
              </form>

              {/* Example chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                {RULE_EXAMPLE_CHIPS.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => handleRuleExampleClick(example)}
                    className="rounded-[6px] border border-black/[0.07] bg-white px-2.5 py-1 text-[11.5px] text-neutral-600 transition-colors hover:border-[#5E6AD2]/35 hover:bg-[#5E6AD2]/[0.06] hover:text-[#4752B8] dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-[#9A9CA5] dark:hover:border-[#717CE6]/45 dark:hover:bg-[#717CE6]/[0.12] dark:hover:text-[#C4CAFF]"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>

            {/* Scrollable body: Live preview + Saved rules */}
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
              {ruleError && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] text-amber-800 dark:text-amber-300"
                >
                  {ruleError}
                </div>
              )}

              {/* Live Preview card */}
              {previewing && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 rounded-xl border border-black/[0.07] bg-neutral-50/70 px-4 py-3 text-[12.5px] text-neutral-600 dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#9A9CA5]"
                >
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#5E6AD2] dark:bg-[#8B95F6]" />
                  <span>Evaluating rule against your inbox…</span>
                </div>
              )}

              {preview && !previewing && (
                <div
                  className={`rounded-xl border p-4 ${
                    preview.error
                      ? 'border-amber-500/30 bg-amber-500/[0.07] dark:border-amber-400/25 dark:bg-amber-500/[0.08]'
                      : 'border-[#5E6AD2]/25 bg-[#5E6AD2]/[0.04] dark:border-[#717CE6]/30 dark:bg-[#717CE6]/[0.07]'
                  }`}
                >
                  {preview.error ? (
                    <div className="space-y-1.5">
                      <p className="text-[12.5px] font-semibold text-amber-800 dark:text-amber-300">
                        Couldn’t understand that rule yet
                      </p>
                      <p className="text-[12.5px] text-amber-700/90 dark:text-amber-200/90">
                        {preview.error}
                      </p>
                      <p className="text-[11.5px] text-amber-700/75 dark:text-amber-300/75">
                        Try combining an action (archive, star, mark read, or move to a stack) with
                        a condition (bucket, sender domain, age in days, invoice amount, or OTP).
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] font-semibold tracking-[0.02em] text-[#5E6AD2] uppercase dark:text-[#A9B1FA]">
                              Preview
                            </span>
                            <span className="inline-flex items-center rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium tabular-nums text-neutral-700 ring-1 ring-black/[0.08] dark:bg-[#16171B] dark:text-[#D5D7DE] dark:ring-white/[0.1]">
                              Matches {preview.matchedCount} inbox thread
                              {preview.matchedCount === 1 ? '' : 's'}
                            </span>
                          </div>
                          <p className="text-[13px] font-medium text-neutral-900 dark:text-[#EDEDEF]">
                            {preview.explanation}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={savingRule}
                          onClick={() => void handleSaveRule(previewPrompt || rulePrompt)}
                          className="shrink-0 rounded-[7px] bg-[#5E6AD2] px-3.5 py-1.5 text-[12px] font-medium text-white shadow-xs transition-colors hover:bg-[#525EC4] disabled:opacity-50 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
                        >
                          {savingRule ? 'Saving…' : 'Save rule'}
                        </button>
                      </div>

                      {preview.sampleThreads.length > 0 && (
                        <ul className="divide-y divide-black/[0.06] overflow-hidden rounded-lg border border-black/[0.07] bg-white/90 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#16171B]/90">
                          {preview.sampleThreads.slice(0, 4).map((thread) => (
                            <li
                              key={thread.id}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="max-w-[180px] shrink-0 truncate font-medium text-neutral-900 dark:text-[#EDEDEF]">
                                  {thread.fromName || thread.fromAddr}
                                </span>
                                <span className="truncate text-neutral-600 dark:text-[#9A9CA5]">
                                  {thread.subject || '(No subject)'}
                                </span>
                              </div>
                              <span className="shrink-0 text-[11px] tabular-nums text-neutral-400 dark:text-[#6F727C]">
                                {formatShortDate(thread.lastDate)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Saved Rules list */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11.5px] font-semibold tracking-[0.01em] text-neutral-500 uppercase dark:text-[#8E9099]">
                    Saved Rules{agentRules.length > 0 ? ` · ${agentRules.length}` : ''}
                  </h3>
                  <span className="text-[11px] text-neutral-400 dark:text-[#6F727C]">
                    Auto-runs after sync · Never deletes mail
                  </span>
                </div>

                {agentRules.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-black/[0.1] px-5 py-7 text-center dark:border-white/[0.1]">
                    <p className="text-[13px] font-medium text-neutral-800 dark:text-[#EDEDEF]">
                      No agent rules yet
                    </p>
                    <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-neutral-500 dark:text-[#8E9099]">
                      Describe a plain-language rule above to archive old noise, star high-value
                      invoices, or route senders automatically. Enabled rules run after every sync
                      and never delete your mail.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] dark:divide-white/[0.07] dark:border-white/[0.08]">
                    {agentRules.map((rule) => {
                      const isRunning = runningRuleId === rule.id;
                      const isToggling = togglingRuleId === rule.id;
                      const isDeleting = deletingRuleId === rule.id;
                      return (
                        <li
                          key={rule.id}
                          className="flex items-start justify-between gap-4 bg-white px-4 py-3 dark:bg-[#16171B]"
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              disabled={isToggling}
                              aria-label={`Enable rule ${rule.name}`}
                              onChange={() => void handleToggleRule(rule)}
                              className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[#5E6AD2] disabled:opacity-50"
                            />
                            <div className={`min-w-0 ${rule.enabled ? '' : 'opacity-55'}`}>
                              <p className="truncate text-[13px] font-medium text-neutral-900 dark:text-[#EDEDEF]">
                                {rule.name}
                              </p>
                              <p className="mt-0.5 text-[12px] text-neutral-500 dark:text-[#8E9099]">
                                {rule.prompt}
                              </p>
                              <p className="mt-1 text-[11px] tabular-nums text-neutral-400 dark:text-[#6F727C]">
                                {rule.lastRunAt
                                  ? `Ran ${formatRelativeTime(rule.lastRunAt)} · ${rule.totalAffected} affected`
                                  : 'Not run yet'}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                            <button
                              type="button"
                              disabled={isRunning || isDeleting}
                              onClick={() => void handleRunRule(rule)}
                              className="rounded-[6px] border border-neutral-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#D5D7DE] dark:hover:bg-white/[0.08]"
                            >
                              {isRunning ? 'Running…' : 'Run now'}
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting || isRunning}
                              onClick={() => void handleDeleteRule(rule)}
                              className="rounded-[6px] px-2 py-1 text-[11.5px] font-medium text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/50"
                            >
                              {isDeleting ? 'Deleting…' : 'Delete'}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
