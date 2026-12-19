import { useMemo, useState } from 'react';
import { buildReaderSrcDoc, sanitizeEmailHtml } from '../lib/sanitizeHtml.js';
import { useMailStore } from '../store.js';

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

export function ReaderPane() {
  const selectedMessageId = useMailStore((s) => s.selectedMessageId);
  const messages = useMailStore((s) => s.messages);
  const messageDetails = useMailStore((s) => s.messageDetails);
  const loadingDetailId = useMailStore((s) => s.loadingDetailId);
  const hoveredLinkUrl = useMailStore((s) => s.hoveredLinkUrl);

  const [viewModes, setViewModes] = useState<Record<number, 'html' | 'text'>>({});
  const [allowedRemoteIds, setAllowedRemoteIds] = useState<Record<number, boolean>>({});
  const [attachmentNoticeState, setAttachmentNoticeState] = useState<{
    messageId: number;
    text: string;
  } | null>(null);

  const selectedSummary = useMemo(
    () => messages.find((m) => m.id === selectedMessageId) ?? null,
    [messages, selectedMessageId],
  );
  const detail = selectedMessageId !== null ? (messageDetails[selectedMessageId] ?? null) : null;
  const isLoading = selectedMessageId !== null && loadingDetailId === selectedMessageId && !detail;

  const viewMode: 'html' | 'text' =
    selectedMessageId !== null ? (viewModes[selectedMessageId] ?? 'html') : 'html';
  const attachmentNotice =
    attachmentNoticeState && attachmentNoticeState.messageId === selectedMessageId
      ? attachmentNoticeState.text
      : null;

  const allowRemoteImages =
    selectedMessageId !== null ? Boolean(allowedRemoteIds[selectedMessageId]) : false;

  const hasHtml = Boolean(detail?.bodyHtml?.trim());
  const hasText = Boolean(detail?.bodyText?.trim());
  const showingHtml = hasHtml && (viewMode === 'html' || !hasText);

  const sanitized = useMemo(() => {
    if (!detail?.bodyHtml || !showingHtml) {
      return null;
    }
    return sanitizeEmailHtml(detail.bodyHtml, {
      allowRemoteImages,
      cidMap: detail.cidMap ?? {},
    });
  }, [detail?.bodyHtml, detail?.cidMap, allowRemoteImages, showingHtml]);

  const srcDoc = useMemo(() => {
    if (!sanitized) {
      return '';
    }
    return buildReaderSrcDoc(sanitized.html, allowRemoteImages);
  }, [sanitized, allowRemoteImages]);

  async function handleOpenAttachment(attachmentId: number) {
    if (selectedMessageId === null) return;
    setAttachmentNoticeState(null);
    const res = await window.mail.openAttachment(attachmentId);
    if (!res.ok) {
      setAttachmentNoticeState({
        messageId: selectedMessageId,
        text: res.error ?? 'Could not open attachment.',
      });
    }
  }

  async function handleSaveAttachment(attachmentId: number) {
    if (selectedMessageId === null) return;
    setAttachmentNoticeState(null);
    const res = await window.mail.saveAttachment(attachmentId);
    if (!res.ok && res.error) {
      setAttachmentNoticeState({ messageId: selectedMessageId, text: res.error });
    } else if (res.ok && res.path) {
      setAttachmentNoticeState({ messageId: selectedMessageId, text: `Saved to ${res.path}` });
    }
  }

  if (selectedMessageId === null) {
    return (
      <section className="relative flex flex-1 min-w-0 flex-col items-center justify-center bg-white px-8 text-center dark:bg-neutral-950">
        <p className="text-[14px] text-neutral-400 dark:text-neutral-500">
          Select a message to read
        </p>
      </section>
    );
  }

  const headerSource = detail ?? selectedSummary;
  const senderName = headerSource?.fromName.trim() || headerSource?.fromAddr || '';
  const senderAddress = headerSource?.fromAddr || '';

  return (
    <section className="relative flex flex-1 min-w-0 flex-col bg-white dark:bg-neutral-950">
      {headerSource && (
        <div className="shrink-0 border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div className="flex items-start justify-between gap-4">
            <h1 className="min-w-0 text-[17px] font-semibold leading-snug tracking-tight text-neutral-950 dark:text-neutral-50">
              {headerSource.subject || '(No subject)'}
            </h1>

            {hasHtml && hasText && (
              <fieldset
                aria-label="Message format"
                className="inline-flex shrink-0 rounded-md border border-neutral-200 bg-neutral-100/80 p-0.5 text-[11.5px] dark:border-neutral-700 dark:bg-neutral-900"
              >
                <button
                  type="button"
                  onClick={() => setViewModes((prev) => ({ ...prev, [selectedMessageId]: 'html' }))}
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
                  onClick={() => setViewModes((prev) => ({ ...prev, [selectedMessageId]: 'text' }))}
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
          </div>

          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
            <div className="min-w-0">
              <span className="font-medium text-neutral-900 dark:text-neutral-100">
                {senderName}
              </span>
              {headerSource.fromName.trim() && senderAddress && (
                <span className="ml-1.5 text-neutral-500 dark:text-neutral-400">
                  &lt;{senderAddress}&gt;
                </span>
              )}
            </div>
            <time className="shrink-0 text-[12px] text-neutral-400 dark:text-neutral-500">
              {formatFullDate(headerSource.date)}
            </time>
          </div>

          {detail && (detail.to.length > 0 || detail.cc.length > 0) && (
            <div className="mt-1.5 space-y-0.5 text-[12px] text-neutral-500 dark:text-neutral-400">
              {detail.to.length > 0 && (
                <div className="truncate">
                  <span className="text-neutral-400 dark:text-neutral-500">To: </span>
                  <span>{formatRecipients(detail.to)}</span>
                </div>
              )}
              {detail.cc.length > 0 && (
                <div className="truncate">
                  <span className="text-neutral-400 dark:text-neutral-500">Cc: </span>
                  <span>{formatRecipients(detail.cc)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showingHtml && sanitized && !allowRemoteImages && sanitized.blockedRemoteImages > 0 && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 bg-neutral-50 px-6 py-2 text-[12.5px] text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900/70 dark:text-neutral-300">
          <span>
            Remote images blocked to protect your privacy
            {sanitized.blockedRemoteImages > 1 ? ` (${sanitized.blockedRemoteImages})` : ''}
          </span>
          <button
            type="button"
            onClick={() => {
              if (selectedMessageId !== null) {
                setAllowedRemoteIds((prev) => ({ ...prev, [selectedMessageId]: true }));
              }
            }}
            className="shrink-0 rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-800 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700"
          >
            Load images
          </button>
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

      <div className="min-h-0 flex-1 overflow-hidden">
        {isLoading ? (
          <div className="flex h-full items-center justify-center text-[13px] text-neutral-400 dark:text-neutral-500">
            Loading message…
          </div>
        ) : !detail ? (
          <div className="flex h-full items-center justify-center text-[13px] text-neutral-400 dark:text-neutral-500">
            Message unavailable.
          </div>
        ) : showingHtml ? (
          <iframe
            sandbox="allow-popups"
            srcDoc={srcDoc}
            className="h-full w-full border-0"
            title="Email body"
          />
        ) : (
          <div className="h-full overflow-y-auto px-6 py-5">
            <pre className="whitespace-pre-wrap break-words font-sans text-[14px] leading-relaxed text-neutral-800 dark:text-neutral-200">
              {detail.bodyText || '(Empty message)'}
            </pre>
          </div>
        )}
      </div>

      {detail && detail.attachments.length > 0 && (
        <div className="shrink-0 border-t border-neutral-200 bg-neutral-50/80 px-6 py-3 dark:border-neutral-800 dark:bg-neutral-900/60">
          <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-neutral-500 dark:text-neutral-400">
            <span>
              {detail.attachments.length === 1
                ? '1 attachment'
                : `${detail.attachments.length} attachments`}
            </span>
            {attachmentNotice && (
              <span className="truncate pl-4 font-normal text-neutral-600 dark:text-neutral-300">
                {attachmentNotice}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {detail.attachments.map((att) => (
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
