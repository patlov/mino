import { type MutableRefObject, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BucketSource,
  MessageDetail,
  MoveSenderInput,
  StackRow,
  ThreadDetail,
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

interface MessageCardProps {
  message: MessageDetail;
  isExpanded: boolean;
  canToggle: boolean;
  fillAvailableHeight: boolean;
  onToggleExpand: () => void;
}

function ConversationMessageCard({
  message,
  isExpanded,
  canToggle,
  fillAvailableHeight,
  onToggleExpand,
}: MessageCardProps) {
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [allowRemoteImagesOnce, setAllowRemoteImagesOnce] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const allowedImageSenders = useMailStore((s) => s.allowedImageSenders);
  const allowImageSender = useMailStore((s) => s.allowImageSender);

  const senderName = message.fromName.trim() || message.fromAddr || '(Unknown sender)';
  const senderAddress = message.fromAddr || '';
  const senderNormalized = senderAddress.trim().toLowerCase();
  const isSenderAllowlisted =
    senderNormalized.length > 0 &&
    allowedImageSenders.some((item) => item.address === senderNormalized);
  const allowRemoteImages = allowRemoteImagesOnce || isSenderAllowlisted;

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

  if (!isExpanded) {
    return (
      <button
        type="button"
        onClick={onToggleExpand}
        aria-expanded="false"
        className="flex shrink-0 items-center gap-3 border-b border-neutral-200/80 bg-neutral-50/50 px-6 py-2.5 text-left transition-colors hover:bg-neutral-100/70 dark:border-neutral-800 dark:bg-neutral-900/35 dark:hover:bg-neutral-900/80"
      >
        <span className="max-w-[180px] shrink-0 truncate text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
          {senderName}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-neutral-500 dark:text-neutral-400">
          {message.snippet || '(No preview)'}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-[11.5px] text-neutral-400 dark:text-neutral-500">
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
      className={`flex flex-col border-b border-neutral-200 bg-white last:border-b-0 dark:border-neutral-800 dark:bg-neutral-950 ${
        fillAvailableHeight ? 'min-h-[420px] flex-1' : 'shrink-0'
      }`}
    >
      <div className="shrink-0 border-b border-neutral-100 px-6 py-3 dark:border-neutral-800/80">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px]">
              {canToggle ? (
                <button
                  type="button"
                  onClick={onToggleExpand}
                  aria-expanded="true"
                  title="Collapse message"
                  className="inline-flex items-center gap-1.5 text-left font-medium text-neutral-900 transition-colors hover:text-blue-600 dark:text-neutral-100 dark:hover:text-blue-400"
                >
                  <span>{senderName}</span>
                </button>
              ) : (
                <span className="font-medium text-neutral-900 dark:text-neutral-100">
                  {senderName}
                </span>
              )}
              {message.fromName.trim() && senderAddress && (
                <span className="text-[12.5px] text-neutral-500 dark:text-neutral-400">
                  &lt;{senderAddress}&gt;
                </span>
              )}
            </div>

            {(message.to.length > 0 || message.cc.length > 0) && (
              <div className="mt-1 space-y-0.5 text-[12px] text-neutral-500 dark:text-neutral-400">
                {message.to.length > 0 && (
                  <div className="truncate">
                    <span className="text-neutral-400 dark:text-neutral-500">To: </span>
                    <span>{formatRecipients(message.to)}</span>
                  </div>
                )}
                {message.cc.length > 0 && (
                  <div className="truncate">
                    <span className="text-neutral-400 dark:text-neutral-500">Cc: </span>
                    <span>{formatRecipients(message.cc)}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <time className="text-[12px] text-neutral-400 dark:text-neutral-500">
              {formatFullDate(message.date)}
            </time>

            {hasHtml && hasText && (
              <fieldset
                aria-label="Message format"
                className="inline-flex shrink-0 rounded-md border border-neutral-200 bg-neutral-100/80 p-0.5 text-[11.5px] dark:border-neutral-700 dark:bg-neutral-900"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('html')}
                  className={`rounded px-2 py-0.5 font-medium transition-colors ${
                    viewMode === 'html'
                      ? 'bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-neutral-100'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                  }`}
                >
                  HTML
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  className={`rounded px-2 py-0.5 font-medium transition-colors ${
                    viewMode === 'text'
                      ? 'bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-neutral-100'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                  }`}
                >
                  Plain text
                </button>
              </fieldset>
            )}

            {canToggle && (
              <button
                type="button"
                onClick={onToggleExpand}
                title="Collapse message"
                aria-label="Collapse message"
                className="rounded p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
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
            Remote images blocked to protect your privacy
            {sanitized.blockedRemoteImages > 1 ? ` (${sanitized.blockedRemoteImages})` : ''}
          </span>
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
            className={
              fillAvailableHeight
                ? 'min-h-[320px] w-full flex-1 border-0'
                : 'h-[420px] w-full border-0'
            }
            title={`Email body from ${senderName}`}
          />
        ) : (
          <div className="px-6 py-5">
            <pre className="whitespace-pre-wrap break-words font-sans text-[14px] leading-relaxed text-neutral-800 dark:text-neutral-200">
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

  const archiveThreads = useMailStore((s) => s.archiveThreads);
  const starThreads = useMailStore((s) => s.starThreads);
  const markThreadsRead = useMailStore((s) => s.markThreadsRead);
  const trashThreads = useMailStore((s) => s.trashThreads);
  const composer = useMailStore((s) => s.composer);
  const openReplyComposer = useMailStore((s) => s.openReplyComposer);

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
      <header className="shrink-0 border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-[17px] font-semibold leading-snug tracking-tight text-neutral-950 dark:text-neutral-50">
              {subject || '(No subject)'}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11.5px] font-medium ${
                  bucket === 'personal'
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300'
                }`}
              >
                {bucketTitle}
              </span>
              {messages.length > 1 && (
                <span className="text-[12px] text-neutral-400 dark:text-neutral-500">
                  {messages.length} messages
                </span>
              )}
            </div>
          </div>

          <div ref={controlsRef} className="relative flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void archiveThreads([threadId])}
              aria-label="Archive"
              title="Archive (E)"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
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

            <button
              type="button"
              onClick={() => void starThreads([threadId], !isStarred)}
              aria-label={isStarred ? 'Unstar' : 'Star'}
              aria-pressed={isStarred}
              title={isStarred ? 'Remove star (S)' : 'Star (S)'}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
                isStarred
                  ? 'border-amber-300 bg-amber-50 text-amber-500 hover:bg-amber-100/80 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400 dark:hover:bg-amber-950/80'
                  : 'border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200'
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
              className="inline-flex h-7 items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 text-[12px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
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
              <span>{isUnread ? 'Read' : 'Unread'}</span>
            </button>

            <button
              type="button"
              onClick={() => void trashThreads([threadId])}
              aria-label="Delete"
              title="Delete (#)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-500 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400 dark:hover:border-red-900/70 dark:hover:bg-red-950/50 dark:hover:text-red-400"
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

            <span
              aria-hidden="true"
              className="mx-0.5 h-4 w-px bg-neutral-200 dark:bg-neutral-800"
            />

            <button
              type="button"
              onClick={() => setOpenPopover((prev) => (prev === 'why' ? null : 'why'))}
              aria-expanded={openPopover === 'why'}
              aria-haspopup="dialog"
              title="Why is this here?"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border text-[12px] font-semibold transition-colors ${
                openPopover === 'why'
                  ? 'border-neutral-400 bg-neutral-100 text-neutral-900 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100'
                  : 'border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200'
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
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[12px] font-medium transition-colors disabled:cursor-default disabled:opacity-50 ${
                openPopover === 'move'
                  ? 'border-neutral-400 bg-neutral-100 text-neutral-900 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100'
                  : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800'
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
                className="absolute top-9 right-0 z-30 w-80 rounded-lg border border-neutral-200 bg-white p-3.5 text-left shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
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
                className="absolute top-9 right-0 z-30 w-80 rounded-lg border border-neutral-200 bg-white p-3 text-left shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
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
              <div className="flex shrink-0 items-center gap-2 border-t border-neutral-200 bg-neutral-50/60 px-6 py-3 dark:border-neutral-800 dark:bg-neutral-900/40">
                <button
                  type="button"
                  onClick={() => void openReplyComposer(latestMessage.id, 'reply')}
                  title="Reply (R)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-[12.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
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
                    <path d="M6.5 4.25 2.75 8l3.75 3.75" />
                    <path d="M3 8h6.25a4 4 0 0 1 4 4v.5" />
                  </svg>
                  <span>Reply</span>
                  <kbd className="rounded border border-neutral-200 bg-neutral-100 px-1 py-0.25 font-mono text-[10px] leading-none text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400">
                    R
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => void openReplyComposer(latestMessage.id, 'reply-all')}
                  title="Reply all (A)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-[12.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
                >
                  <span>Reply all</span>
                  <kbd className="rounded border border-neutral-200 bg-neutral-100 px-1 py-0.25 font-mono text-[10px] leading-none text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400">
                    A
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => void openReplyComposer(latestMessage.id, 'forward')}
                  title="Forward (F)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-[12.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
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
                    <path d="M9.5 4.25 13.25 8 9.5 11.75" />
                    <path d="M13 8H6.75a4 4 0 0 0-4 4v.5" />
                  </svg>
                  <span>Forward</span>
                  <kbd className="rounded border border-neutral-200 bg-neutral-100 px-1 py-0.25 font-mono text-[10px] leading-none text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400">
                    F
                  </kbd>
                </button>
              </div>
            )}

            {showInlineComposer && <Composer variant="inline" />}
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
      <section className="relative flex min-w-0 flex-1 flex-col items-center justify-center bg-white px-8 text-center dark:bg-neutral-950">
        <p className="text-[14px] text-neutral-400 dark:text-neutral-500">
          Select a conversation to read
        </p>
      </section>
    );
  }

  return (
    <section className="relative flex min-w-0 flex-1 flex-col bg-white dark:bg-neutral-950">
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
