import { type MutableRefObject, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BucketSource,
  MessageDetail,
  MoveSenderInput,
  StackRow,
  ThreadDetail,
  ThreadExtraction,
  ThreadListItem,
} from '../../shared/ipc.js';
import { buildReaderSrcDoc, sanitizeEmailHtml } from '../lib/sanitizeHtml.js';
import { useMailStore } from '../store.js';
import { Composer } from './Composer.js';

function formatFullDate(timestampMs: number): string {
  if (!timestampMs) {
    return '';
  }
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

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

  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

function formatRecipients(list: Array<{ name: string; address: string }>): string {
  return list
    .map((entry) => (entry.name.trim() ? `${entry.name.trim()} <${entry.address}>` : entry.address))
    .join(', ');
}

function getBucketTitle(bucket: string, stacksMeta: StackRow[]): string {
  if (bucket === 'personal') {
    return 'Personal';
  }
  return stacksMeta.find((s) => s.key === bucket)?.title ?? bucket;
}

function getBucketSourceLabel(source: BucketSource): string {
  switch (source) {
    case 'user':
      return 'user (manual override)';
    case 'header':
      return 'header (mail headers)';
    case 'rule':
      return 'rule (heuristic)';
    case 'llm':
      return 'llm (model)';
  }
}

function extractDomain(email: string): string {
  const normalized = email.trim().toLowerCase();
  const atIdx = normalized.lastIndexOf('@');
  if (atIdx < 0 || atIdx === normalized.length - 1) {
    return '';
  }
  return normalized.slice(atIdx + 1);
}

function getInitials(name: string, address: string): string {
  const clean = name.trim();
  if (clean) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
  }
  const local = address.split('@')[0] ?? '?';
  return local.slice(0, 2).toUpperCase();
}

const AVATAR_TONES = [
  'bg-indigo-600/90 text-white dark:bg-indigo-500/85',
  'bg-emerald-600/90 text-white dark:bg-emerald-500/85',
  'bg-amber-600/90 text-white dark:bg-amber-500/85',
  'bg-rose-600/90 text-white dark:bg-rose-500/85',
  'bg-sky-600/90 text-white dark:bg-sky-500/85',
  'bg-violet-600/90 text-white dark:bg-violet-500/85',
];

function estimateEmailHeightPx(message: MessageDetail, compactForReply: boolean): number | null {
  const html = message.bodyHtml ?? '';
  const text = message.bodyText ?? '';
  if (/<table|<img|style=.*height/i.test(html) || html.length > 2500) {
    return compactForReply ? 280 : null;
  }
  const plain = text || html.replace(/<[^>]+>/g, '\n');
  const lines = plain
    .split(/\r?\n/)
    .reduce((count, line) => count + Math.max(1, Math.ceil(line.trim().length / 72)), 0);
  const estimated = Math.max(130, Math.min(440, lines * 24 + 68));
  return compactForReply ? Math.min(estimated, 240) : estimated;
}

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length] ?? AVATAR_TONES[0];
}

interface MessageCardProps {
  message: MessageDetail;
  isExpanded: boolean;
  canToggle: boolean;
  fillAvailableHeight: boolean;
  compactForReply?: boolean;
  onToggleExpand: () => void;
}

function ConversationMessageCard({
  message,
  isExpanded,
  canToggle,
  fillAvailableHeight,
  compactForReply = false,
  onToggleExpand,
}: MessageCardProps) {
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [allowRemoteImagesOnce, setAllowRemoteImagesOnce] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const activeView = useMailStore((s) => s.activeView);
  const allowedImageSenders = useMailStore((s) => s.allowedImageSenders);
  const allowImageSender = useMailStore((s) => s.allowImageSender);
  const isJunkView = activeView === 'spam';

  const senderName = message.fromName.trim() || message.fromAddr || '(Unknown sender)';
  const senderAddress = message.fromAddr || '';
  const senderNormalized = senderAddress.trim().toLowerCase();
  const isSenderAllowlisted =
    senderNormalized.length > 0 &&
    allowedImageSenders.some((item) => item.address === senderNormalized);
  const allowRemoteImages = !isJunkView && (allowRemoteImagesOnce || isSenderAllowlisted);

  const hasHtml = Boolean(message.bodyHtml?.trim());
  const hasText = Boolean(message.bodyText?.trim());
  const showingHtml = hasHtml && (viewMode === 'html' || !hasText);

  const sanitized = useMemo(() => {
    if (!isExpanded || !message.bodyHtml || !showingHtml) {
      return null;
    }
    return sanitizeEmailHtml(message.bodyHtml, {
      allowRemoteImages,
      cidMap: message.cidMap ?? {},
    });
  }, [isExpanded, message.bodyHtml, message.cidMap, allowRemoteImages, showingHtml]);

  const srcDoc = useMemo(() => {
    if (!sanitized) {
      return '';
    }
    return buildReaderSrcDoc(sanitized.html, allowRemoteImages);
  }, [sanitized, allowRemoteImages]);

  async function handleOpenAttachment(attachmentId: number) {
    setAttachmentNotice(null);
    const res = await window.mail.openAttachment(attachmentId);
    if (!res.ok) {
      setAttachmentNotice(res.error ?? 'Could not open attachment.');
    }
  }

  async function handleSaveAttachment(attachmentId: number) {
    setAttachmentNotice(null);
    const res = await window.mail.saveAttachment(attachmentId);
    if (!res.ok && res.error) {
      setAttachmentNotice(res.error);
    } else if (res.ok && res.path) {
      setAttachmentNotice(`Saved to ${res.path}`);
    }
  }

  const initials = getInitials(message.fromName, senderAddress);
  const avatarTone = getAvatarTone(senderAddress || senderName);
  const estimatedHeight = estimateEmailHeightPx(message, compactForReply);

  if (!isExpanded) {
    return (
      <button
        type="button"
        onClick={onToggleExpand}
        aria-expanded="false"
        className="flex w-full shrink-0 items-center justify-between gap-3 border-b border-black/[0.05] px-7 py-2.5 text-left transition-colors hover:bg-black/[0.025] dark:border-white/[0.06] dark:hover:bg-white/[0.03]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold tracking-tight ${avatarTone}`}
          >
            {initials}
          </span>
          <span className="max-w-[180px] shrink-0 truncate text-[12.5px] font-medium text-neutral-800 dark:text-[#D5D7DE]">
            {senderName}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-neutral-500 dark:text-[#8E9099]">
            {message.snippet || '(No preview)'}
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-[11px] text-neutral-500 dark:text-[#8E9099]">
          {message.hasAttachments && (
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M13.5 7.5 7.75 13.25a3.5 3.5 0 0 1-4.95-4.95l6.1-6.1a2.25 2.25 0 0 1 3.18 3.18l-6.1 6.1a1 1 0 0 1-1.41-1.41L10.1 4.5" />
            </svg>
          )}
          <time>{formatShortDate(message.date)}</time>
        </span>
      </button>
    );
  }

  return (
    <article
      className={`flex flex-col border-b border-black/[0.06] bg-white last:border-b-0 dark:border-white/[0.07] dark:bg-[#141518] ${
        fillAvailableHeight && estimatedHeight === null ? 'min-h-[380px] flex-1' : 'shrink-0'
      }`}
    >
      <div className="shrink-0 border-b border-black/[0.05] px-7 py-3.5 dark:border-white/[0.06]">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <span
              aria-hidden="true"
              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${avatarTone}`}
            >
              {initials}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px]">
                {canToggle ? (
                  <button
                    type="button"
                    onClick={onToggleExpand}
                    aria-expanded="true"
                    title="Collapse message"
                    className="inline-flex items-center gap-1.5 text-left font-semibold tracking-[-0.01em] text-neutral-900 transition-colors hover:text-[#5E6AD2] dark:text-[#EDEDEF] dark:hover:text-[#8B95F6]"
                  >
                    <span>{senderName}</span>
                  </button>
                ) : (
                  <span className="font-semibold tracking-[-0.01em] text-neutral-900 dark:text-[#EDEDEF]">
                    {senderName}
                  </span>
                )}
                {message.fromName.trim() && senderAddress && (
                  <span className="text-[12px] text-neutral-400 dark:text-[#7E818B]">
                    &lt;{senderAddress}&gt;
                  </span>
                )}
              </div>

              {(message.to.length > 0 || message.cc.length > 0) && (
                <div className="mt-0.5 space-y-0.5 text-[11.5px] text-neutral-500 dark:text-[#7E818B]">
                  {message.to.length > 0 && (
                    <div className="truncate">
                      <span className="text-neutral-400 dark:text-[#5F626C]">To: </span>
                      <span>{formatRecipients(message.to)}</span>
                    </div>
                  )}
                  {message.cc.length > 0 && (
                    <div className="truncate">
                      <span className="text-neutral-400 dark:text-[#5F626C]">Cc: </span>
                      <span>{formatRecipients(message.cc)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <time className="tabular-nums text-[11.5px] text-neutral-400 dark:text-[#6B6E78]">
              {formatFullDate(message.date)}
            </time>

            {hasHtml && hasText && (
              <fieldset
                aria-label="Message format"
                className="inline-flex shrink-0 rounded-[6px] bg-black/[0.045] p-0.5 text-[11px] dark:bg-white/[0.05]"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('html')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium transition-all ${
                    viewMode === 'html'
                      ? 'bg-white text-neutral-900 shadow-2xs ring-1 ring-black/[0.05] dark:bg-white/[0.1] dark:text-[#EDEDEF] dark:ring-white/[0.08]'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-[#8E9099] dark:hover:text-[#D5D7DE]'
                  }`}
                >
                  HTML
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium transition-all ${
                    viewMode === 'text'
                      ? 'bg-white text-neutral-900 shadow-2xs ring-1 ring-black/[0.05] dark:bg-white/[0.1] dark:text-[#EDEDEF] dark:ring-white/[0.08]'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-[#8E9099] dark:hover:text-[#D5D7DE]'
                  }`}
                >
                  Plain
                </button>
              </fieldset>
            )}

            {canToggle && (
              <button
                type="button"
                onClick={onToggleExpand}
                title="Collapse message"
                aria-label="Collapse message"
                className="rounded-[5px] p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-[#6B6E78] dark:hover:bg-white/[0.07] dark:hover:text-[#EDEDEF]"
              >
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m4 10 4-4 4 4" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>

      {showingHtml && sanitized && !allowRemoteImages && sanitized.blockedRemoteImages > 0 && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 bg-neutral-50 px-6 py-2 text-[12.5px] text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900/70 dark:text-neutral-300">
          <span>
            {isJunkView
              ? 'Remote images stay blocked in Junk — mark “Not junk” to load images'
              : 'Remote images blocked to protect your privacy'}
            {sanitized.blockedRemoteImages > 1 ? ` (${sanitized.blockedRemoteImages})` : ''}
          </span>
          {!isJunkView && (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAllowRemoteImagesOnce(true)}
                className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-800 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700"
              >
                Load once
              </button>
              {senderNormalized && (
                <button
                  type="button"
                  onClick={() => void allowImageSender(senderNormalized)}
                  className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-800 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700"
                >
                  Always for this sender
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {showingHtml && sanitized && sanitized.deceptiveLinks.length > 0 && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50/90 px-6 py-2 text-[12.5px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <span aria-hidden="true">⚠</span>
          <span>
            {sanitized.deceptiveLinks.length === 1
              ? 'Suspicious link detected: visible link text does not match its real destination.'
              : `${sanitized.deceptiveLinks.length} suspicious links detected: visible link text does not match their real destinations.`}
          </span>
        </div>
      )}

      <div className={fillAvailableHeight ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col'}>
        {showingHtml ? (
          <iframe
            sandbox="allow-popups"
            srcDoc={srcDoc}
            style={estimatedHeight !== null ? { height: `${estimatedHeight}px` } : undefined}
            className={
              estimatedHeight !== null
                ? 'w-full border-0'
                : fillAvailableHeight
                  ? 'min-h-[360px] w-full flex-1 border-0'
                  : 'h-[400px] w-full border-0'
            }
            title={`Email body from ${senderName}`}
          />
        ) : (
          <div className="max-w-[736px] px-7 py-5">
            <pre className="whitespace-pre-wrap break-words font-sans text-[13.5px] leading-[1.65] text-neutral-800 dark:text-[#E4E5E9]">
              {message.bodyText || '(Empty message)'}
            </pre>
          </div>
        )}
      </div>

      {message.attachments.length > 0 && (
        <div className="shrink-0 border-t border-neutral-200 bg-neutral-50/80 px-6 py-3 dark:border-neutral-800 dark:bg-neutral-900/60">
          <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-neutral-500 dark:text-neutral-400">
            <span>
              {message.attachments.length === 1
                ? '1 attachment'
                : `${message.attachments.length} attachments`}
            </span>
            {attachmentNotice && (
              <span className="truncate pl-4 font-normal text-neutral-600 dark:text-neutral-300">
                {attachmentNotice}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {message.attachments.map((att) => (
              <div
                key={att.id}
                className="flex max-w-full items-center gap-2.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-[12.5px] dark:border-neutral-700/80 dark:bg-neutral-900"
              >
                <div className="min-w-0">
                  <div className="max-w-[200px] truncate font-medium text-neutral-800 dark:text-neutral-200">
                    {att.filename || 'attachment'}
                  </div>
                  <div className="text-[11px] text-neutral-400 dark:text-neutral-500">
                    {formatBytes(att.size)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleOpenAttachment(att.id)}
                    className="rounded px-2 py-0.5 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveAttachment(att.id)}
                    className="rounded px-2 py-0.5 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
                  >
                    Save
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}
function formatInvoiceAmount(value: number, currency?: string | null): string {
  const formatted = value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  switch (currency?.toUpperCase()) {
    case 'EUR':
      return `€${formatted}`;
    case 'USD':
      return `$${formatted}`;
    case 'GBP':
      return `£${formatted}`;
    case 'CHF':
      return `CHF ${formatted}`;
    default:
      return currency ? `${currency} ${formatted}` : formatted;
  }
}

interface IntelligenceStripProps {
  extraction: ThreadExtraction;
  threadId: number;
  latestMessageId: number | null;
  isDraftingReply: boolean;
  onCopy: (value: string, toastLabel: string) => void;
  onDraftFollowup: (messageId: number, threadId: number, instruction?: string) => void;
}

function IntelligenceStrip({
  extraction,
  threadId,
  latestMessageId,
  isDraftingReply,
  onCopy,
  onDraftFollowup,
}: IntelligenceStripProps) {
  const actionBtnClass =
    'inline-flex h-6 shrink-0 items-center rounded-[5px] bg-white px-2 text-[11.5px] font-medium text-neutral-700 shadow-2xs ring-1 ring-black/[0.08] transition-colors hover:bg-neutral-50 hover:text-neutral-950 disabled:cursor-default disabled:opacity-50 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.1] dark:hover:bg-white/[0.1] dark:hover:text-white';

  let kindTag: string;
  let tagClass: string;

  switch (extraction.kind) {
    case 'otp':
      kindTag = 'Verification code';
      tagClass =
        'bg-[#5E6AD2]/10 text-[#4752B8] ring-[#5E6AD2]/20 dark:bg-[#717CE6]/16 dark:text-[#A9B1FA] dark:ring-[#717CE6]/30';
      break;
    case 'invoice':
      kindTag = 'Invoice';
      tagClass =
        'bg-black/[0.045] text-neutral-700 ring-black/[0.08] dark:bg-white/[0.07] dark:text-[#C5C7D0] dark:ring-white/[0.1]';
      break;
    case 'delivery': {
      const isDelivered = extraction.status?.toLowerCase() === 'delivered';
      kindTag = 'Delivery';
      tagClass = isDelivered
        ? 'bg-emerald-500/[0.09] text-emerald-700 ring-emerald-500/20 dark:bg-emerald-400/[0.12] dark:text-emerald-300 dark:ring-emerald-400/20'
        : 'bg-sky-500/[0.09] text-sky-700 ring-sky-500/20 dark:bg-sky-400/[0.12] dark:text-sky-300 dark:ring-sky-400/20';
      break;
    }
    case 'followup':
      kindTag = 'Follow-up';
      tagClass =
        'bg-amber-500/[0.1] text-amber-800 ring-amber-500/22 dark:bg-amber-400/[0.12] dark:text-amber-300 dark:ring-amber-400/22';
      break;
  }

  const code = extraction.code?.trim() || null;
  const vendor = extraction.vendor?.trim() || null;
  const formattedAmount =
    extraction.amountValue != null
      ? formatInvoiceAmount(extraction.amountValue, extraction.amountCurrency)
      : null;
  const dueDate = extraction.dueDate?.trim() || null;
  const carrier = extraction.carrier?.trim() || null;
  const status = extraction.status?.trim() || null;
  const trackingNumber = extraction.trackingNumber?.trim() || null;
  const trackingUrl = extraction.trackingUrl?.trim() || null;
  const safeTrackingUrl = trackingUrl?.startsWith('https://') ? trackingUrl : null;
  const followupSummary =
    extraction.followupDirection === 'awaiting_reply'
      ? extraction.waitingDays != null
        ? `Waiting ${extraction.waitingDays}d`
        : extraction.label || 'Awaiting reply'
      : extraction.followupDirection === 'needs_your_reply'
        ? 'Needs your reply'
        : extraction.label;

  return (
    <div
      data-testid="intelligence-strip"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-black/[0.06] bg-[#FAFAFB] px-7 py-2 text-[12px] dark:border-white/[0.07] dark:bg-[#18191D]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <span
          className={`inline-flex shrink-0 items-center rounded-[4px] px-1.5 py-[3px] text-[10.5px] font-medium leading-none ring-1 ring-inset ${tagClass}`}
        >
          {kindTag}
        </span>

        {extraction.kind === 'otp' &&
          (code ? (
            <>
              <span className="shrink-0 font-mono text-[13px] font-semibold tracking-[0.06em] text-neutral-950 dark:text-[#F4F5F8]">
                {code}
              </span>
              {vendor && (
                <>
                  <span aria-hidden="true" className="text-neutral-300 dark:text-[#454852]">
                    ·
                  </span>
                  <span className="truncate text-neutral-500 dark:text-[#8E9099]">{vendor}</span>
                </>
              )}
            </>
          ) : (
            <span className="truncate text-neutral-700 dark:text-[#D5D7DE]">
              {extraction.label}
            </span>
          ))}

        {extraction.kind === 'invoice' &&
          (vendor || formattedAmount || dueDate ? (
            <>
              {vendor && (
                <span className="truncate font-medium text-neutral-800 dark:text-[#E4E5E9]">
                  {vendor}
                </span>
              )}
              {formattedAmount && (
                <>
                  {vendor && (
                    <span aria-hidden="true" className="text-neutral-300 dark:text-[#454852]">
                      ·
                    </span>
                  )}
                  <span className="shrink-0 tabular-nums font-semibold text-neutral-950 dark:text-[#F4F5F8]">
                    {formattedAmount}
                  </span>
                </>
              )}
              {dueDate && (
                <>
                  {(vendor || formattedAmount) && (
                    <span aria-hidden="true" className="text-neutral-300 dark:text-[#454852]">
                      ·
                    </span>
                  )}
                  <span className="shrink-0 tabular-nums text-neutral-500 dark:text-[#8E9099]">
                    Due {dueDate}
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="truncate text-neutral-700 dark:text-[#D5D7DE]">
              {extraction.label}
            </span>
          ))}

        {extraction.kind === 'delivery' &&
          (carrier || status || trackingNumber ? (
            <>
              {carrier && (
                <span className="shrink-0 font-medium text-neutral-900 dark:text-[#EDEDEF]">
                  {carrier}
                </span>
              )}
              {status && (
                <>
                  {carrier && (
                    <span aria-hidden="true" className="text-neutral-300 dark:text-[#454852]">
                      ·
                    </span>
                  )}
                  <span className="shrink-0 text-neutral-700 dark:text-[#C5C7D0]">{status}</span>
                </>
              )}
              {trackingNumber && (
                <>
                  {(carrier || status) && (
                    <span aria-hidden="true" className="text-neutral-300 dark:text-[#454852]">
                      ·
                    </span>
                  )}
                  <span className="truncate font-mono text-[11.5px] text-neutral-500 dark:text-[#8E9099]">
                    {trackingNumber}
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="truncate text-neutral-700 dark:text-[#D5D7DE]">
              {extraction.label}
            </span>
          ))}

        {extraction.kind === 'followup' && (
          <>
            <span className="shrink-0 font-medium text-neutral-800 dark:text-[#E4E5E9]">
              {followupSummary}
            </span>
            {vendor && (
              <>
                <span aria-hidden="true" className="text-neutral-300 dark:text-[#454852]">
                  ·
                </span>
                <span className="truncate text-neutral-500 dark:text-[#8E9099]">{vendor}</span>
              </>
            )}
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {extraction.kind === 'otp' && code && (
          <button
            type="button"
            onClick={() => onCopy(code, `Copied code ${code}`)}
            className={actionBtnClass}
          >
            Copy code
          </button>
        )}

        {extraction.kind === 'delivery' && trackingNumber && (
          <button
            type="button"
            onClick={() => onCopy(trackingNumber, `Copied tracking ${trackingNumber}`)}
            className={actionBtnClass}
          >
            Copy tracking
          </button>
        )}

        {extraction.kind === 'delivery' && safeTrackingUrl && (
          <a href={safeTrackingUrl} target="_blank" rel="noreferrer" className={actionBtnClass}>
            Track ↗
          </a>
        )}

        {extraction.kind === 'followup' && latestMessageId !== null && (
          <button
            type="button"
            disabled={isDraftingReply}
            onClick={() =>
              onDraftFollowup(
                latestMessageId,
                threadId,
                extraction.followupDirection === 'awaiting_reply'
                  ? 'Write a brief polite follow-up checking in on my previous message.'
                  : undefined,
              )
            }
            className={actionBtnClass}
          >
            {isDraftingReply ? 'Drafting…' : 'Draft follow-up'}
          </button>
        )}
      </div>
    </div>
  );
}

interface ThreadViewProps {
  threadId: number;
  summary: ThreadListItem | null;
  detail: ThreadDetail | null;
  isLoading: boolean;
  stacksMeta: StackRow[];
  movePopoverNonce: number;
  lastHandledMoveNonceRef: MutableRefObject<number>;
  onMoveSender: (input: MoveSenderInput) => Promise<void>;
}

function ThreadView({
  threadId,
  summary,
  detail,
  isLoading,
  stacksMeta,
  movePopoverNonce,
  lastHandledMoveNonceRef,
  onMoveSender,
}: ThreadViewProps) {
  const [openPopover, setOpenPopover] = useState<'why' | 'move' | null>(null);
  const [moveScope, setMoveScope] = useState<'address' | 'domain'>('address');
  const [isMoving, setIsMoving] = useState(false);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<number, boolean>>({});

  const activeView = useMailStore((s) => s.activeView);
  const archiveThreads = useMailStore((s) => s.archiveThreads);
  const starThreads = useMailStore((s) => s.starThreads);
  const markThreadsRead = useMailStore((s) => s.markThreadsRead);
  const trashThreads = useMailStore((s) => s.trashThreads);
  const markThreadsSpam = useMailStore((s) => s.markThreadsSpam);
  const restoreThreadsToInbox = useMailStore((s) => s.restoreThreadsToInbox);
  const composer = useMailStore((s) => s.composer);
  const openReplyComposer = useMailStore((s) => s.openReplyComposer);
  const openSmartDraftReply = useMailStore((s) => s.openSmartDraftReply);
  const draftingReplyThreadId = useMailStore((s) => s.draftingReplyThreadId);
  const showToast = useMailStore((s) => s.showToast);

  const controlsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openPopover === null) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(event.target as Node)) {
        setOpenPopover(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpenPopover(null);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [openPopover]);

  const subject = detail?.subject ?? summary?.subject ?? '';
  const bucket = detail?.bucket ?? summary?.bucket ?? 'personal';
  const bucketSource: BucketSource = detail?.bucketSource ?? summary?.bucketSource ?? 'rule';
  const bucketReasons = detail?.bucketReasons ?? summary?.bucketReasons ?? [];
  const bucketTitle = getBucketTitle(bucket, stacksMeta);

  const messages = detail?.messages ?? [];
  const isStarred = summary ? summary.isStarred : messages.some((m) => m.isStarred);
  const isUnread = summary ? summary.unreadCount > 0 : messages.some((m) => !m.isRead);

  const accounts = useMailStore((s) => s.accounts);
  const selfAddresses = useMemo(
    () => new Set(accounts.map((a) => a.email.trim().toLowerCase())),
    [accounts],
  );
  // Match classifier's primary sender: first message not sent by the user's own account.
  const primaryMsg =
    messages.find((m) => {
      const addr = m.fromAddr.trim().toLowerCase();
      return addr.length > 0 && !selfAddresses.has(addr);
    }) ??
    messages[0] ??
    null;
  const primarySenderAddr = (primaryMsg?.fromAddr || summary?.fromAddr || '').trim().toLowerCase();
  const primarySenderDomain = extractDomain(primarySenderAddr);

  useEffect(() => {
    if (movePopoverNonce !== lastHandledMoveNonceRef.current) {
      lastHandledMoveNonceRef.current = movePopoverNonce;
      if (primarySenderAddr) {
        setOpenPopover('move');
      }
    }
  }, [movePopoverNonce, lastHandledMoveNonceRef, primarySenderAddr]);

  const reasonEntries = useMemo(() => {
    const counts = new Map<string, number>();
    return bucketReasons.map((reason) => {
      const count = (counts.get(reason) ?? 0) + 1;
      counts.set(reason, count);
      return { id: `${reason}::${count}`, text: reason };
    });
  }, [bucketReasons]);

  const bucketOptions = useMemo(() => {
    const sortedStacks = [...stacksMeta].sort((a, b) => a.sortOrder - b.sortOrder);
    return [
      { key: 'personal', title: 'Personal' },
      ...sortedStacks.map((s) => ({ key: s.key, title: s.title })),
    ];
  }, [stacksMeta]);

  const expandedStates = messages.map((msg, index) => {
    const override = expandedOverrides[msg.id];
    if (override !== undefined) {
      return override;
    }
    return index === messages.length - 1;
  });

  const expandedCount = expandedStates.filter(Boolean).length;
  const latestMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const showInlineComposer = Boolean(composer && composer.inlineThreadId === threadId);
  const isDraftingReply = detail !== null && draftingReplyThreadId === detail.id;

  function handleCopyText(value: string, toastLabel: string) {
    void navigator.clipboard?.writeText(value).catch(() => {});
    showToast(toastLabel, undefined, false);
  }

  async function handleSelectBucket(targetBucket: string) {
    if (!primarySenderAddr || isMoving) {
      return;
    }
    const effectiveScope = moveScope === 'domain' && primarySenderDomain ? 'domain' : 'address';
    const matchValue = effectiveScope === 'domain' ? primarySenderDomain : primarySenderAddr;

    setIsMoving(true);
    try {
      await onMoveSender({
        matchKind: effectiveScope,
        matchValue,
        bucket: targetBucket,
      });
      setOpenPopover(null);
    } finally {
      setIsMoving(false);
    }
  }

  return (
    <>
      <header className="shrink-0 border-b border-black/[0.06] bg-white px-7 py-4 dark:border-white/[0.07] dark:bg-[#141518]">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-[17px] font-semibold leading-snug tracking-[-0.02em] text-neutral-950 dark:text-[#F4F5F8]">
              {subject || '(No subject)'}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium ${
                  bucket === 'personal'
                    ? 'bg-[#5E6AD2]/10 text-[#4752B8] dark:bg-[#717CE6]/18 dark:text-[#A9B1FA]'
                    : 'bg-black/[0.05] text-neutral-600 dark:bg-white/[0.07] dark:text-[#9A9CA5]'
                }`}
              >
                {bucketTitle}
              </span>
              {messages.length > 1 && (
                <span className="tabular-nums text-[11.5px] text-neutral-400 dark:text-[#6B6E78]">
                  {messages.length} messages
                </span>
              )}
            </div>
          </div>

          <div ref={controlsRef} className="relative flex shrink-0 items-center gap-0.5">
            {activeView === 'spam' ? (
              <button
                type="button"
                data-testid="reader-not-junk"
                onClick={() => void restoreThreadsToInbox([threadId])}
                aria-label="Not junk"
                title="Not junk — move back to Inbox"
                className="inline-flex h-7 items-center gap-1.5 rounded-[6px] bg-[#5E6AD2]/10 px-2.5 text-[12px] font-medium text-[#4752B8] transition-colors hover:bg-[#5E6AD2]/18 dark:bg-[#717CE6]/18 dark:text-[#A9B1FA] dark:hover:bg-[#717CE6]/28"
              >
                <span>Not junk</span>
              </button>
            ) : activeView === 'trash' || activeView === 'archive' ? (
              <button
                type="button"
                data-testid="reader-restore-inbox"
                onClick={() => void restoreThreadsToInbox([threadId])}
                aria-label={activeView === 'trash' ? 'Restore to Inbox' : 'Move to Inbox'}
                title={
                  activeView === 'trash'
                    ? 'Restore conversation back to Inbox'
                    : 'Move conversation back to Inbox'
                }
                className="inline-flex h-7 items-center gap-1.5 rounded-[6px] bg-[#5E6AD2]/10 px-2.5 text-[12px] font-medium text-[#4752B8] transition-colors hover:bg-[#5E6AD2]/18 dark:bg-[#717CE6]/18 dark:text-[#A9B1FA] dark:hover:bg-[#717CE6]/28"
              >
                <span>{activeView === 'trash' ? 'Restore to Inbox' : 'Move to Inbox'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void archiveThreads([threadId])}
                aria-label="Archive"
                title="Archive (E)"
                className="inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-[#9A9CA5] dark:hover:bg-white/[0.07] dark:hover:text-white"
              >
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="2.5" width="12" height="3" rx="0.75" />
                  <path d="M3 5.5v7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-7" />
                  <path d="M6.25 8.75h3.5" />
                </svg>
                <span>Archive</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void starThreads([threadId], !isStarred)}
              aria-label={isStarred ? 'Unstar' : 'Star'}
              aria-pressed={isStarred}
              title={isStarred ? 'Remove star (S)' : 'Star (S)'}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors ${
                isStarred
                  ? 'bg-amber-500/12 text-amber-500 hover:bg-amber-500/20 dark:bg-amber-400/15 dark:text-amber-400'
                  : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-white'
              }`}
            >
              <svg
                aria-hidden="true"
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill={isStarred ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m8 2.2 1.76 3.56 3.94.57-2.85 2.78.67 3.92L8 11.18l-3.52 1.85.67-3.92L2.3 6.33l3.94-.57L8 2.2Z" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => void markThreadsRead([threadId], isUnread)}
              aria-label={isUnread ? 'Mark as read' : 'Mark as unread'}
              title={isUnread ? 'Mark as read (U)' : 'Mark as unread (U)'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-white"
            >
              <svg
                aria-hidden="true"
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {isUnread ? (
                  <>
                    <path d="M2.25 6.25 8 2.75l5.75 3.5v6a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-6Z" />
                    <path d="m2.5 6.5 5.5 3.5 5.5-3.5" />
                  </>
                ) : (
                  <>
                    <rect x="2.25" y="3.5" width="11.5" height="9" rx="1" />
                    <path d="m2.75 4.25 5.25 4 5.25-4" />
                  </>
                )}
              </svg>
            </button>

            {activeView !== 'spam' && activeView !== 'trash' && (
              <button
                type="button"
                data-testid="reader-mark-junk"
                onClick={() => void markThreadsSpam([threadId])}
                aria-label="Mark as junk"
                title="Mark as junk"
                className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-neutral-500 transition-colors hover:bg-amber-500/12 hover:text-amber-700 dark:text-[#8E9099] dark:hover:bg-amber-500/15 dark:hover:text-amber-300"
              >
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 2.25 13 4.25v3.5c0 3.05-2.05 5.15-5 6-2.95-.85-5-2.95-5-6v-3.5L8 2.25Z" />
                  <path d="M8 5.75v2.75" />
                  <circle cx="8" cy="10.75" r="0.55" fill="currentColor" stroke="none" />
                </svg>
              </button>
            )}

            {activeView !== 'trash' && (
              <button
                type="button"
                onClick={() => void trashThreads([threadId])}
                aria-label="Delete"
                title="Delete (#)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-neutral-500 transition-colors hover:bg-red-500/10 hover:text-red-600 dark:text-[#8E9099] dark:hover:bg-red-500/15 dark:hover:text-red-400"
              >
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2.75 4.25h10.5" />
                  <path d="M6 4.25V3a.75.75 0 0 1 .75-.75h2.5A.75.75 0 0 1 10 3v1.25" />
                  <path d="M4.25 4.25 4.9 12.6a1 1 0 0 0 1 .9h4.2a1 1 0 0 0 1-.9l.65-8.35" />
                </svg>
              </button>
            )}

            <span
              aria-hidden="true"
              className="mx-1 h-4 w-px bg-black/[0.08] dark:bg-white/[0.09]"
            />

            <button
              type="button"
              onClick={() => setOpenPopover((prev) => (prev === 'why' ? null : 'why'))}
              aria-expanded={openPopover === 'why'}
              aria-haspopup="dialog"
              title="Why is this here?"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[12px] font-semibold transition-colors ${
                openPopover === 'why'
                  ? 'bg-black/[0.08] text-neutral-950 dark:bg-white/[0.12] dark:text-white'
                  : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-white'
              }`}
            >
              ?
            </button>

            <button
              type="button"
              onClick={() => setOpenPopover((prev) => (prev === 'move' ? null : 'move'))}
              disabled={!primarySenderAddr}
              aria-expanded={openPopover === 'move'}
              aria-haspopup="dialog"
              title="Move sender to… (M)"
              className={`inline-flex h-7 items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium transition-colors disabled:cursor-default disabled:opacity-45 ${
                openPopover === 'move'
                  ? 'bg-black/[0.08] text-neutral-950 dark:bg-white/[0.12] dark:text-white'
                  : 'text-neutral-600 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-[#9A9CA5] dark:hover:bg-white/[0.07] dark:hover:text-white'
              }`}
            >
              <span>Move to…</span>
              <svg
                aria-hidden="true"
                className="h-3 w-3 text-neutral-400"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m4 6 4 4 4-4" />
              </svg>
            </button>

            {openPopover === 'why' && (
              <div
                role="dialog"
                aria-label="Why is this thread here?"
                className="animate-modal-in absolute top-9 right-0 z-30 w-80 rounded-[10px] bg-white p-3.5 text-left shadow-[0_12px_36px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_16px_44px_rgba(0,0,0,0.6)] dark:ring-white/[0.1]"
              >
                <div className="text-[12px] font-semibold text-neutral-900 dark:text-neutral-100">
                  Why is this here?
                </div>

                <dl className="mt-2.5 space-y-1.5 text-[12px]">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-neutral-400 dark:text-neutral-500">Bucket</dt>
                    <dd className="font-mono text-[11.5px] text-neutral-800 dark:text-neutral-200">
                      {bucketTitle} ({bucket})
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-neutral-400 dark:text-neutral-500">Decision source</dt>
                    <dd className="font-mono text-[11.5px] text-neutral-800 dark:text-neutral-200">
                      {getBucketSourceLabel(bucketSource)}
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 border-t border-neutral-100 pt-2.5 dark:border-neutral-800">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                    Reasons
                  </div>
                  {reasonEntries.length > 0 ? (
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[12px] leading-snug text-neutral-700 dark:text-neutral-300">
                      {reasonEntries.map((entry) => (
                        <li key={entry.id}>{entry.text}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[12px] text-neutral-400 dark:text-neutral-500">
                      No detailed reasons recorded.
                    </p>
                  )}
                </div>
              </div>
            )}

            {openPopover === 'move' && (
              <div
                role="dialog"
                aria-label="Move sender to bucket"
                className="animate-modal-in absolute top-9 right-0 z-30 w-80 rounded-[10px] bg-white p-3 text-left shadow-[0_12px_36px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_16px_44px_rgba(0,0,0,0.6)] dark:ring-white/[0.1]"
              >
                <div className="text-[12px] font-semibold text-neutral-900 dark:text-neutral-100">
                  Always move mail from
                </div>

                <fieldset
                  aria-label="Override scope"
                  className="mt-2 grid grid-cols-2 gap-1 rounded-md border border-neutral-200 bg-neutral-100/80 p-0.5 text-[11.5px] dark:border-neutral-700 dark:bg-neutral-950"
                >
                  <button
                    type="button"
                    onClick={() => setMoveScope('address')}
                    className={`min-w-0 rounded px-2 py-1 text-left transition-colors ${
                      moveScope === 'address'
                        ? 'bg-white text-neutral-900 shadow-2xs dark:bg-neutral-800 dark:text-neutral-100'
                        : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                    }`}
                    title={primarySenderAddr}
                  >
                    <div className="font-medium">This sender</div>
                    <div className="truncate font-mono text-[10.5px] opacity-75">
                      {primarySenderAddr}
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={!primarySenderDomain}
                    onClick={() => setMoveScope('domain')}
                    className={`min-w-0 rounded px-2 py-1 text-left transition-colors disabled:opacity-40 ${
                      moveScope === 'domain'
                        ? 'bg-white text-neutral-900 shadow-2xs dark:bg-neutral-800 dark:text-neutral-100'
                        : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                    }`}
                    title={primarySenderDomain ? `@${primarySenderDomain}` : undefined}
                  >
                    <div className="font-medium">Whole domain</div>
                    <div className="truncate font-mono text-[10.5px] opacity-75">
                      {primarySenderDomain ? `@${primarySenderDomain}` : 'Unavailable'}
                    </div>
                  </button>
                </fieldset>

                <div className="mt-2.5 space-y-0.5 border-t border-neutral-100 pt-2 dark:border-neutral-800">
                  {bucketOptions.map((option) => {
                    const isCurrent = option.key === bucket;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        disabled={isMoving}
                        onClick={() => void handleSelectBucket(option.key)}
                        className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors disabled:opacity-60 ${
                          isCurrent
                            ? 'bg-blue-50 font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                            : 'text-neutral-800 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800'
                        }`}
                      >
                        <span>{option.title}</span>
                        {isCurrent && (
                          <span className="text-[11px] text-blue-600 dark:text-blue-400">
                            Current
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {detail?.extraction && (
        <IntelligenceStrip
          extraction={detail.extraction}
          threadId={detail.id}
          latestMessageId={latestMessage?.id ?? null}
          isDraftingReply={isDraftingReply}
          onCopy={handleCopyText}
          onDraftFollowup={(msgId, tId, instruction) =>
            void openSmartDraftReply(msgId, tId, instruction)
          }
        />
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center text-[13px] text-neutral-400 dark:text-neutral-500">
            Loading conversation…
          </div>
        ) : !detail || messages.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[13px] text-neutral-400 dark:text-neutral-500">
            Conversation unavailable.
          </div>
        ) : (
          <>
            {messages.map((msg, index) => {
              const isExpanded = expandedStates[index];
              const fillAvailableHeight = !showInlineComposer && isExpanded && expandedCount === 1;
              return (
                <ConversationMessageCard
                  key={msg.id}
                  message={msg}
                  isExpanded={isExpanded}
                  canToggle={messages.length > 1}
                  fillAvailableHeight={fillAvailableHeight}
                  compactForReply={showInlineComposer}
                  onToggleExpand={() =>
                    setExpandedOverrides((prev) => ({
                      ...prev,
                      [msg.id]: !isExpanded,
                    }))
                  }
                />
              );
            })}

            {latestMessage && !showInlineComposer && (
              <div className="flex shrink-0 items-center gap-2 px-7 pt-2 pb-6">
                <button
                  type="button"
                  onClick={() => void openReplyComposer(latestMessage.id, 'reply')}
                  title="Reply (R)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-white px-3 text-[12.5px] font-medium text-neutral-700 shadow-[0_1px_1.5px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.08] transition-all hover:bg-neutral-50 hover:text-neutral-950 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.08] dark:hover:bg-white/[0.1] dark:hover:text-white"
                >
                  <svg
                    aria-hidden="true"
                    className="h-3.5 w-3.5 text-neutral-500 dark:text-[#8E9099]"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M6.5 4.25 2.75 8l3.75 3.75" />
                    <path d="M3 8h6.25a4 4 0 0 1 4 4v.5" />
                  </svg>
                  <span>Reply</span>
                  <kbd className="rounded bg-black/[0.05] px-1 py-0.25 font-mono text-[10px] leading-none text-neutral-500 dark:bg-white/[0.08] dark:text-[#8E9099]">
                    R
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => void openReplyComposer(latestMessage.id, 'reply-all')}
                  title="Reply all (A)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-white px-3 text-[12.5px] font-medium text-neutral-700 shadow-[0_1px_1.5px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.08] transition-all hover:bg-neutral-50 hover:text-neutral-950 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.08] dark:hover:bg-white/[0.1] dark:hover:text-white"
                >
                  <span>Reply all</span>
                  <kbd className="rounded bg-black/[0.05] px-1 py-0.25 font-mono text-[10px] leading-none text-neutral-500 dark:bg-white/[0.08] dark:text-[#8E9099]">
                    A
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => void openReplyComposer(latestMessage.id, 'forward')}
                  title="Forward (F)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-white px-3 text-[12.5px] font-medium text-neutral-700 shadow-[0_1px_1.5px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.08] transition-all hover:bg-neutral-50 hover:text-neutral-950 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.08] dark:hover:bg-white/[0.1] dark:hover:text-white"
                >
                  <svg
                    aria-hidden="true"
                    className="h-3.5 w-3.5 text-neutral-500 dark:text-[#8E9099]"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M9.5 4.25 13.25 8 9.5 11.75" />
                    <path d="M13 8H6.75a4 4 0 0 0-4 4v.5" />
                  </svg>
                  <span>Forward</span>
                  <kbd className="rounded bg-black/[0.05] px-1 py-0.25 font-mono text-[10px] leading-none text-neutral-500 dark:bg-white/[0.08] dark:text-[#8E9099]">
                    F
                  </kbd>
                </button>

                <button
                  type="button"
                  disabled={isDraftingReply}
                  onClick={() => void openSmartDraftReply(latestMessage.id, detail.id)}
                  title="Draft a reply to review before sending"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-[#5E6AD2]/[0.08] px-3 text-[12.5px] font-medium text-[#4752B8] ring-1 ring-[#5E6AD2]/20 transition-all hover:bg-[#5E6AD2]/[0.14] hover:text-[#3A44A0] disabled:cursor-default disabled:opacity-55 dark:bg-[#717CE6]/[0.14] dark:text-[#A9B1FA] dark:ring-[#717CE6]/28 dark:hover:bg-[#717CE6]/[0.22] dark:hover:text-white"
                >
                  <svg
                    aria-hidden="true"
                    className="h-3.5 w-3.5"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M8 2.25 9.25 6l3.75 1.25-3.75 1.25L8 12.25 6.75 8.5 3 7.25 6.75 6 8 2.25Z" />
                    <path d="M12.5 11.25v2.25M11.375 12.375h2.25" />
                  </svg>
                  <span>{isDraftingReply ? 'Drafting…' : 'Draft reply'}</span>
                </button>
              </div>
            )}

            {showInlineComposer && (
              <div className="max-w-[736px] shrink-0 px-7 pt-2 pb-6">
                <Composer variant="inline" />
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

export function ReaderPane() {
  const selectedThreadId = useMailStore((s) => s.selectedThreadId);
  const personalThreads = useMailStore((s) => s.personalThreads);
  const stackGroups = useMailStore((s) => s.stackGroups);
  const starredThreads = useMailStore((s) => s.starredThreads);
  const searchResults = useMailStore((s) => s.searchResults);
  const stacksMeta = useMailStore((s) => s.stacksMeta);
  const threadDetails = useMailStore((s) => s.threadDetails);
  const loadingThreadId = useMailStore((s) => s.loadingThreadId);
  const movePopoverNonce = useMailStore((s) => s.movePopoverNonce);
  const hoveredLinkUrl = useMailStore((s) => s.hoveredLinkUrl);
  const moveSenderToBucket = useMailStore((s) => s.moveSenderToBucket);

  const lastHandledMoveNonceRef = useRef(movePopoverNonce);

  const selectedSummary = useMemo<ThreadListItem | null>(() => {
    if (selectedThreadId === null) {
      return null;
    }
    const personal = personalThreads.find((t) => t.id === selectedThreadId);
    if (personal) {
      return personal;
    }
    for (const group of stackGroups) {
      const found = group.threads.find((t) => t.id === selectedThreadId);
      if (found) {
        return found;
      }
    }
    const starred = starredThreads.find((t) => t.id === selectedThreadId);
    if (starred) {
      return starred;
    }
    const fromSearch = searchResults.find((t) => t.id === selectedThreadId);
    if (fromSearch) {
      return fromSearch;
    }
    return null;
  }, [personalThreads, stackGroups, starredThreads, searchResults, selectedThreadId]);

  const detail = selectedThreadId !== null ? (threadDetails[selectedThreadId] ?? null) : null;
  const isLoading = selectedThreadId !== null && loadingThreadId === selectedThreadId && !detail;

  if (selectedThreadId === null) {
    return (
      <section className="relative flex min-w-0 flex-1 flex-col items-center justify-center bg-white px-8 text-center dark:bg-[#141518]">
        <div className="flex flex-col items-center gap-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-black/[0.035] text-neutral-400 dark:bg-white/[0.045] dark:text-[#63666F]">
            <svg
              aria-hidden="true"
              className="h-5 w-5"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2.5" y="4.25" width="15" height="11.5" rx="2.25" />
              <path d="m3.5 5.75 6.5 4.75 6.5-4.75" />
            </svg>
          </div>
          <p className="text-[13.5px] font-medium tracking-[-0.01em] text-neutral-500 dark:text-[#8E9099]">
            Select a conversation to read
          </p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11.5px] text-neutral-400 dark:text-[#5F626C]">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/[0.06]">
                J
              </kbd>
              <kbd className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/[0.06]">
                K
              </kbd>
              <span>Navigate</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/[0.06]">
                C
              </kbd>
              <span>Compose</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/[0.06]">
                ⌘K
              </kbd>
              <span>Commands</span>
            </span>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="relative flex min-w-0 flex-1 flex-col bg-white dark:bg-[#141518]">
      <ThreadView
        key={selectedThreadId}
        threadId={selectedThreadId}
        summary={selectedSummary}
        detail={detail}
        isLoading={isLoading}
        stacksMeta={stacksMeta}
        movePopoverNonce={movePopoverNonce}
        lastHandledMoveNonceRef={lastHandledMoveNonceRef}
        onMoveSender={moveSenderToBucket}
      />

      {hoveredLinkUrl && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute bottom-3 left-3 z-20 max-w-[75%] truncate rounded-md border border-neutral-200/90 bg-white/95 px-2.5 py-1 font-mono text-[11.5px] text-neutral-700 shadow-sm backdrop-blur-xs dark:border-neutral-700 dark:bg-neutral-900/95 dark:text-neutral-200"
        >
          {hoveredLinkUrl}
        </div>
      )}
    </section>
  );
}
