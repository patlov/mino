import {
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_FLAG_COLOR,
  FLAG_COLOR_META,
  FLAG_COLORS,
  type FlagColor,
} from '../../shared/flags.js';
import type {
  BucketSource,
  CalendarInviteInfo,
  CalendarRsvpResult,
  CalendarRsvpStatus,
  MessageDetail,
  MoveSenderInput,
  StackRow,
  ThreadDetail,
  ThreadExtraction,
  ThreadListItem,
} from '../../shared/ipc.js';
import { splitPlainTextEmail } from '../lib/cleanEmailBody.js';
import { buildReaderSrcDoc, sanitizeEmailHtml } from '../lib/sanitizeHtml.js';
import { formatSnoozeUntil, getSnoozePresets } from '../lib/snoozePresets.js';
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

function getCalendarDayKey(timestampMs: number): string {
  if (!timestampMs) return '';
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDayDivider(timestampMs: number): string {
  if (!timestampMs) return '';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }
  return date.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

function getShortSenderLabel(name: string, address: string, isSelf: boolean): string {
  if (isSelf) return 'You';
  const clean = name.trim();
  if (clean) {
    const first = clean.split(/\s+/)[0] ?? clean;
    return first.length > 14 ? `${first.slice(0, 13)}…` : first;
  }
  const local = (address.split('@')[0] ?? 'Sender').trim();
  return local.length > 14 ? `${local.slice(0, 13)}…` : local;
}

function formatCollapsedSnippet(message: MessageDetail): string {
  const raw = message.snippet?.trim() || '';
  if (raw && !raw.startsWith('>')) {
    return raw;
  }
  if (message.bodyText) {
    const cleaned = splitPlainTextEmail(message.bodyText).mainText.replace(/\s+/g, ' ').trim();
    if (cleaned) return cleaned;
  }
  return raw || '(No preview)';
}

function estimateEmailHeightPx(
  message: MessageDetail,
  compactForReply: boolean,
  effectiveHtml?: string | null,
): number | null {
  const html = effectiveHtml ?? message.bodyHtml ?? '';
  const text = effectiveHtml ? '' : (message.bodyText ?? '');
  if (/<table|<img|style=.*height/i.test(html) || html.length > 2500) {
    return compactForReply ? 280 : null;
  }
  const plain =
    text ||
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  const lines = plain
    .split(/\r?\n/)
    .reduce((count, line) => count + Math.max(1, Math.ceil(line.trim().length / 72)), 0);
  const estimated = Math.max(108, Math.min(440, lines * 24 + 72));
  return compactForReply ? Math.min(estimated, 240) : estimated;
}

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length] ?? AVATAR_TONES[0];
}

function parseCalendarDate(iso: string): Date | null {
  if (!iso) {
    return null;
  }
  const trimmed = iso.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const d = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatCalendarRange(invite: CalendarInviteInfo): string {
  const start = parseCalendarDate(invite.startIso);
  if (!start) {
    return invite.allDay ? 'All day' : invite.startIso;
  }
  const now = new Date();
  const datePart = start.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: start.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
  if (invite.allDay) {
    return `${datePart} · All day`;
  }
  const startTime = start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const end = invite.endIso ? parseCalendarDate(invite.endIso) : null;
  if (!end) {
    return `${datePart}, ${startTime}`;
  }
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  const endTime = end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) {
    return `${datePart}, ${startTime} – ${endTime}`;
  }
  const endDatePart = end.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${datePart}, ${startTime} – ${endDatePart}, ${endTime}`;
}

function toLocalDateTimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface CalendarInviteCardProps {
  messageId: number;
  invite: CalendarInviteInfo;
  onRespond: (messageId: number, status: CalendarRsvpStatus) => Promise<CalendarRsvpResult>;
  onOpenAttachment: (attachmentId: number) => Promise<void>;
}

function CalendarInviteCard({
  messageId,
  invite,
  onRespond,
  onOpenAttachment,
}: CalendarInviteCardProps) {
  const [rsvpStatus, setRsvpStatus] = useState<CalendarRsvpStatus | 'NEEDS-ACTION' | null>(
    invite.myStatus ?? null,
  );
  const [submittingStatus, setSubmittingStatus] = useState<CalendarRsvpStatus | null>(null);

  useEffect(() => {
    setRsvpStatus(invite.myStatus ?? null);
  }, [invite.myStatus]);

  const startDate = parseCalendarDate(invite.startIso);
  const monthShort = startDate
    ? startDate.toLocaleDateString([], { month: 'short' }).toUpperCase()
    : 'CAL';
  const dayNumber = startDate ? String(startDate.getDate()) : '–';
  const rangeLabel = formatCalendarRange(invite);
  const location = invite.location?.trim() || null;
  const organizer = invite.organizerName?.trim() || invite.organizerEmail?.trim() || null;
  const attendeeCount = invite.attendees.length;
  const safeMeetingUrl =
    invite.meetingUrl && /^https?:\/\//i.test(invite.meetingUrl.trim())
      ? invite.meetingUrl.trim()
      : null;

  async function handleRsvp(status: CalendarRsvpStatus) {
    if (submittingStatus !== null) {
      return;
    }
    setSubmittingStatus(status);
    try {
      const res = await onRespond(messageId, status);
      if (res.ok) {
        setRsvpStatus(status);
      }
    } finally {
      setSubmittingStatus(null);
    }
  }

  const baseRsvpBtnClass =
    'inline-flex h-7 items-center gap-1 rounded-[6px] px-2.5 text-[12px] font-medium ring-1 ring-inset transition-colors disabled:cursor-default disabled:opacity-55';
  const neutralRsvpBtnClass =
    'bg-white text-neutral-700 shadow-2xs ring-black/[0.08] hover:bg-neutral-50 hover:text-neutral-950 dark:bg-white/[0.05] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.09] dark:hover:bg-white/[0.09] dark:hover:text-white';

  return (
    <div
      data-testid="calendar-invite-card"
      className="max-w-[680px] rounded-[10px] border border-black/[0.08] bg-[#FAFAFB] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-white/[0.08] dark:bg-[#191A1F] dark:shadow-none"
    >
      <div className="flex items-start gap-3.5">
        <div
          aria-hidden="true"
          className="flex h-12 w-11 shrink-0 flex-col items-center justify-center overflow-hidden rounded-[8px] border border-black/[0.08] bg-white shadow-2xs dark:border-white/[0.09] dark:bg-[#22242B] dark:shadow-none"
        >
          <span className="w-full bg-[#5E6AD2]/12 py-[2px] text-center text-[9.5px] font-semibold tracking-[0.06em] text-[#4752B8] dark:bg-[#717CE6]/20 dark:text-[#A9B1FA]">
            {monthShort}
          </span>
          <span className="flex flex-1 items-center justify-center tabular-nums text-[17px] font-semibold leading-none text-neutral-900 dark:text-[#F4F5F8]">
            {dayNumber}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="min-w-0 text-[13.5px] font-semibold leading-snug tracking-[-0.01em] text-neutral-950 dark:text-[#F4F5F8]">
              {invite.summary || 'Calendar invitation'}
            </h3>
            {safeMeetingUrl && (
              <a
                href={safeMeetingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-[#5E6AD2]/10 px-2.5 text-[11.5px] font-medium text-[#4752B8] ring-1 ring-inset ring-[#5E6AD2]/20 transition-colors hover:bg-[#5E6AD2]/18 dark:bg-[#717CE6]/18 dark:text-[#A9B1FA] dark:ring-[#717CE6]/28 dark:hover:bg-[#717CE6]/26"
              >
                Join meeting ↗
              </a>
            )}
          </div>

          <div className="mt-0.5 tabular-nums text-[12px] text-neutral-600 dark:text-[#B4B7C2]">
            {rangeLabel}
          </div>

          {(location || organizer || attendeeCount > 0) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-neutral-500 dark:text-[#8E9099]">
              {location && <span className="truncate">{location}</span>}
              {organizer && <span className="truncate">Organizer: {organizer}</span>}
              {attendeeCount > 0 && (
                <span className="shrink-0 tabular-nums">
                  {attendeeCount === 1 ? '1 attendee' : `${attendeeCount} attendees`}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.07]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="calendar-rsvp-accept"
            aria-pressed={rsvpStatus === 'ACCEPTED'}
            disabled={submittingStatus !== null}
            onClick={() => void handleRsvp('ACCEPTED')}
            className={`${baseRsvpBtnClass} ${
              rsvpStatus === 'ACCEPTED'
                ? 'bg-emerald-500/[0.12] text-emerald-700 ring-emerald-500/30 dark:bg-emerald-400/[0.16] dark:text-emerald-300 dark:ring-emerald-400/30'
                : neutralRsvpBtnClass
            }`}
          >
            {rsvpStatus === 'ACCEPTED' && (
              <svg
                aria-hidden="true"
                className="h-3 w-3"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m3.5 8.25 3 3 6-6.5" />
              </svg>
            )}
            <span>{submittingStatus === 'ACCEPTED' ? 'Sending…' : 'Accept'}</span>
          </button>

          <button
            type="button"
            data-testid="calendar-rsvp-maybe"
            aria-pressed={rsvpStatus === 'TENTATIVE'}
            disabled={submittingStatus !== null}
            onClick={() => void handleRsvp('TENTATIVE')}
            className={`${baseRsvpBtnClass} ${
              rsvpStatus === 'TENTATIVE'
                ? 'bg-amber-500/[0.13] text-amber-800 ring-amber-500/30 dark:bg-amber-400/[0.16] dark:text-amber-300 dark:ring-amber-400/30'
                : neutralRsvpBtnClass
            }`}
          >
            {rsvpStatus === 'TENTATIVE' && (
              <svg
                aria-hidden="true"
                className="h-3 w-3"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m3.5 8.25 3 3 6-6.5" />
              </svg>
            )}
            <span>{submittingStatus === 'TENTATIVE' ? 'Sending…' : 'Maybe'}</span>
          </button>

          <button
            type="button"
            data-testid="calendar-rsvp-decline"
            aria-pressed={rsvpStatus === 'DECLINED'}
            disabled={submittingStatus !== null}
            onClick={() => void handleRsvp('DECLINED')}
            className={`${baseRsvpBtnClass} ${
              rsvpStatus === 'DECLINED'
                ? 'bg-rose-500/[0.11] text-rose-700 ring-rose-500/25 dark:bg-rose-400/[0.15] dark:text-rose-300 dark:ring-rose-400/30'
                : neutralRsvpBtnClass
            }`}
          >
            {rsvpStatus === 'DECLINED' && (
              <svg
                aria-hidden="true"
                className="h-3 w-3"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m3.5 8.25 3 3 6-6.5" />
              </svg>
            )}
            <span>{submittingStatus === 'DECLINED' ? 'Sending…' : 'Decline'}</span>
          </button>
        </div>

        {invite.attachmentId !== null && (
          <button
            type="button"
            onClick={() => {
              if (invite.attachmentId !== null) {
                void onOpenAttachment(invite.attachmentId);
              }
            }}
            className="inline-flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-white"
          >
            Open .ics
          </button>
        )}
      </div>
    </div>
  );
}

interface MessageCardProps {
  message: MessageDetail;
  isExpanded: boolean;
  isSelf: boolean;
  canToggle: boolean;
  fillAvailableHeight: boolean;
  compactForReply?: boolean;
  highlighted?: boolean;
  cardRef?: (el: HTMLElement | null) => void;
  onToggleExpand: () => void;
}

function ConversationMessageCard({
  message,
  isExpanded,
  isSelf,
  canToggle,
  fillAvailableHeight,
  compactForReply = false,
  highlighted = false,
  cardRef,
  onToggleExpand,
}: MessageCardProps) {
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [showQuoted, setShowQuoted] = useState(false);
  const [showFlagPicker, setShowFlagPicker] = useState(false);
  const flagPickerRef = useRef<HTMLDivElement>(null);
  const [allowRemoteImagesOnce, setAllowRemoteImagesOnce] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [unsubscribing, setUnsubscribing] = useState(false);
  const [unsubscribed, setUnsubscribed] = useState(false);
  const activeView = useMailStore((s) => s.activeView);
  const allowedImageSenders = useMailStore((s) => s.allowedImageSenders);
  const allowImageSender = useMailStore((s) => s.allowImageSender);
  const unsubscribeMessage = useMailStore((s) => s.unsubscribeMessage);
  const respondCalendarInvite = useMailStore((s) => s.respondCalendarInvite);
  const flagMessage = useMailStore((s) => s.flagMessage);

  useEffect(() => {
    if (!showFlagPicker) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (flagPickerRef.current && !flagPickerRef.current.contains(event.target as Node)) {
        setShowFlagPicker(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowFlagPicker(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [showFlagPicker]);
  const isJunkView = activeView === 'spam';
  const showUnsubscribeBanner =
    Boolean(message.unsubscribe) && activeView !== 'spam' && activeView !== 'trash';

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
      hideQuoted: !showQuoted,
    });
  }, [isExpanded, message.bodyHtml, message.cidMap, allowRemoteImages, showingHtml, showQuoted]);

  const cleanedPlain = useMemo(() => {
    if (!isExpanded || showingHtml || !message.bodyText) {
      return null;
    }
    return splitPlainTextEmail(message.bodyText);
  }, [isExpanded, showingHtml, message.bodyText]);

  const srcDoc = useMemo(() => {
    if (!sanitized) {
      return '';
    }
    return buildReaderSrcDoc(sanitized.html, allowRemoteImages, {
      headStyles: sanitized.headStyles,
      isRichHtml: sanitized.isRichHtml,
      bodyBackground: sanitized.bodyBackground,
    });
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

  async function handleUnsubscribe() {
    if (unsubscribing || unsubscribed) {
      return;
    }
    setUnsubscribing(true);
    try {
      const res = await unsubscribeMessage(message.id);
      if (res.ok) {
        setUnsubscribed(true);
      }
    } finally {
      setUnsubscribing(false);
    }
  }

  const initials = getInitials(message.fromName, senderAddress);
  const avatarTone = isSelf
    ? 'bg-[#5E6AD2]/15 text-[#4752B8] ring-1 ring-inset ring-[#5E6AD2]/20 dark:bg-[#717CE6]/22 dark:text-[#B8C0FF] dark:ring-[#717CE6]/30'
    : getAvatarTone(senderAddress || senderName);
  const estimatedHeight = estimateEmailHeightPx(message, compactForReply, sanitized?.html);

  const collapsedAttachmentLabel =
    message.attachments.length === 1
      ? message.attachments[0]?.filename || '1 file'
      : message.attachments.length > 1
        ? `${message.attachments.length} files`
        : null;

  if (!isExpanded) {
    return (
      <button
        ref={cardRef}
        type="button"
        data-testid={`message-row-${message.id}`}
        onClick={onToggleExpand}
        aria-expanded="false"
        className={`flex w-full shrink-0 items-center justify-between gap-3 border-b border-black/[0.05] px-7 py-2.5 text-left transition-colors hover:bg-black/[0.025] dark:border-white/[0.06] dark:hover:bg-white/[0.03] ${
          isSelf ? 'bg-[#F9FAFE]/60 dark:bg-[#171923]/65' : ''
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold tracking-tight ${avatarTone}`}
          >
            {initials}
          </span>
          <span className="max-w-[180px] shrink-0 truncate text-[12.5px] font-medium text-neutral-800 dark:text-[#D5D7DE]">
            {isSelf ? 'You' : senderName}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-neutral-500 dark:text-[#8E9099]">
            {formatCollapsedSnippet(message)}
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-2 tabular-nums text-[11px] text-neutral-500 dark:text-[#8E9099]">
          {message.isStarred &&
            (() => {
              const msgColor = message.flagColor ?? DEFAULT_FLAG_COLOR;
              const meta = FLAG_COLOR_META[msgColor];
              return (
                <span
                  role="img"
                  aria-label={`Flagged (${meta.label})`}
                  title={`Flagged (${meta.label})`}
                  style={{ color: meta.dotHex }}
                  className="inline-flex items-center"
                >
                  <svg
                    aria-hidden="true"
                    className="h-3 w-3"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                    stroke="currentColor"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3.5 13.75V2.75" />
                    <path d="M3.5 3.25h8.25l-1.5 2.75 1.5 2.75H3.5" />
                  </svg>
                </span>
              );
            })()}
          {(collapsedAttachmentLabel || message.hasAttachments) && (
            <span className="inline-flex max-w-[160px] items-center gap-1 rounded-[4px] bg-black/[0.045] px-1.5 py-0.5 text-[10.5px] font-medium text-neutral-600 dark:bg-white/[0.07] dark:text-[#A9ACB5]">
              <svg
                aria-hidden="true"
                className="h-3 w-3 shrink-0"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M13.5 7.5 7.75 13.25a3.5 3.5 0 0 1-4.95-4.95l6.1-6.1a2.25 2.25 0 0 1 3.18 3.18l-6.1 6.1a1 1 0 0 1-1.41-1.41L10.1 4.5" />
              </svg>
              {collapsedAttachmentLabel && (
                <span className="truncate">{collapsedAttachmentLabel}</span>
              )}
            </span>
          )}
          <time>{formatShortDate(message.date)}</time>
        </span>
      </button>
    );
  }

  return (
    <article
      ref={cardRef}
      data-testid={`message-card-${message.id}`}
      className={`flex flex-col border-b border-black/[0.06] last:border-b-0 transition-shadow dark:border-white/[0.07] ${
        isSelf ? 'bg-[#F9FAFE] dark:bg-[#171923]' : 'bg-white dark:bg-[#141518]'
      } ${highlighted ? 'ring-2 ring-inset ring-[#5E6AD2]/45 dark:ring-[#717CE6]/55' : ''} ${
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
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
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
                {isSelf && (
                  <span className="inline-flex items-center rounded-[4px] bg-[#5E6AD2]/10 px-1.5 py-[1px] text-[10.5px] font-medium text-[#4752B8] dark:bg-[#717CE6]/18 dark:text-[#A9B1FA]">
                    You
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

            <div ref={flagPickerRef} className="relative">
              <button
                type="button"
                data-testid={`message-flag-btn-${message.id}`}
                onClick={() => setShowFlagPicker((prev) => !prev)}
                aria-label={
                  message.isStarred
                    ? `Message flagged (${FLAG_COLOR_META[message.flagColor ?? DEFAULT_FLAG_COLOR].label})`
                    : 'Flag this message'
                }
                aria-expanded={showFlagPicker}
                aria-haspopup="menu"
                title={
                  message.isStarred
                    ? `Flagged (${FLAG_COLOR_META[message.flagColor ?? DEFAULT_FLAG_COLOR].label}) — change or clear`
                    : 'Flag this message'
                }
                style={
                  message.isStarred
                    ? {
                        color: FLAG_COLOR_META[message.flagColor ?? DEFAULT_FLAG_COLOR].dotHex,
                        backgroundColor:
                          FLAG_COLOR_META[message.flagColor ?? DEFAULT_FLAG_COLOR].tintBg,
                      }
                    : undefined
                }
                className={`inline-flex h-6 w-6 items-center justify-center rounded-[5px] transition-colors ${
                  message.isStarred
                    ? 'hover:brightness-110'
                    : 'text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-700 dark:text-[#6B6E78] dark:hover:bg-white/[0.07] dark:hover:text-[#EDEDEF]'
                }`}
              >
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 16 16"
                  fill={message.isStarred ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3.5 13.75V2.75" />
                  <path d="M3.5 3.25h8.25l-1.5 2.75 1.5 2.75H3.5" />
                </svg>
              </button>

              {showFlagPicker && (
                <div
                  role="menu"
                  aria-label="Flag message color"
                  data-testid={`message-flag-picker-${message.id}`}
                  className="animate-modal-in absolute top-7 right-0 z-30 flex items-center gap-1 rounded-[8px] bg-white p-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_14px_38px_rgba(0,0,0,0.6)] dark:ring-white/[0.1]"
                >
                  {FLAG_COLORS.map((color) => {
                    const meta = FLAG_COLOR_META[color];
                    const isSelected =
                      message.isStarred && (message.flagColor ?? DEFAULT_FLAG_COLOR) === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        role="menuitem"
                        data-testid={`message-flag-color-${message.id}-${color}`}
                        aria-label={`Flag message ${meta.label}`}
                        title={meta.label}
                        onClick={() => {
                          setShowFlagPicker(false);
                          if (message.threadId !== null) {
                            void flagMessage(message.id, message.threadId, true, color);
                          }
                        }}
                        className={`flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-115 ${
                          isSelected ? 'ring-2 ring-neutral-900/40 dark:ring-white/60' : ''
                        }`}
                      >
                        <span
                          className="h-3 w-3 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                          style={{ backgroundColor: meta.dotHex }}
                        />
                      </button>
                    );
                  })}
                  {message.isStarred && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid={`message-flag-clear-${message.id}`}
                      aria-label="Remove message flag"
                      title="Remove flag"
                      onClick={() => {
                        setShowFlagPicker(false);
                        if (message.threadId !== null) {
                          void flagMessage(message.id, message.threadId, false, null);
                        }
                      }}
                      className="ml-0.5 flex h-5 w-5 items-center justify-center rounded-[4px] text-[12px] text-neutral-400 transition-colors hover:bg-black/[0.06] hover:text-neutral-800 dark:text-[#7E818B] dark:hover:bg-white/[0.1] dark:hover:text-white"
                    >
                      ×
                    </button>
                  )}
                </div>
              )}
            </div>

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

      {showUnsubscribeBanner &&
        message.unsubscribe &&
        (() => {
          const isSilentUnsub = message.unsubscribe.oneClick || Boolean(message.unsubscribe.mailto);
          const bannerLabel = message.unsubscribe.oneClick
            ? 'One-click unsubscribe available'
            : message.unsubscribe.mailto
              ? 'Silent unsubscribe available'
              : 'Mailing list';
          return (
            <div
              data-testid="unsubscribe-banner"
              className="flex shrink-0 items-center justify-between gap-3 border-b border-black/[0.05] bg-[#FAFAFB] px-7 py-1.5 text-[12px] dark:border-white/[0.06] dark:bg-[#18191D]"
            >
              <div className="flex min-w-0 items-center gap-2 text-neutral-500 dark:text-[#8E9099]">
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-[#6B6E78]"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="3.25" width="12" height="9.5" rx="1.5" />
                  <path d="m2.75 4.5 5.25 3.75 5.25-3.75" />
                </svg>
                <span className="truncate">{bannerLabel}</span>
              </div>

              <button
                type="button"
                data-testid="unsubscribe-btn"
                disabled={unsubscribing || unsubscribed}
                title={
                  isSilentUnsub
                    ? 'Unsubscribe silently in the background'
                    : 'Opens the sender’s unsubscribe page (silent one-click not advertised)'
                }
                onClick={() => void handleUnsubscribe()}
                className={
                  unsubscribed
                    ? 'inline-flex h-6 shrink-0 items-center gap-1 rounded-[5px] bg-emerald-500/[0.1] px-2 text-[11.5px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:bg-emerald-400/[0.12] dark:text-emerald-300 dark:ring-emerald-400/25'
                    : 'inline-flex h-6 shrink-0 items-center rounded-[5px] bg-white px-2.5 text-[11.5px] font-medium text-neutral-700 shadow-2xs ring-1 ring-black/[0.08] transition-colors hover:bg-neutral-50 hover:text-neutral-950 disabled:cursor-default disabled:opacity-55 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.1] dark:hover:bg-white/[0.1] dark:hover:text-white'
                }
              >
                {unsubscribed ? (
                  <>
                    <svg
                      aria-hidden="true"
                      className="h-3 w-3"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="m3.5 8.25 3 3 6-6.5" />
                    </svg>
                    <span>Unsubscribed</span>
                  </>
                ) : unsubscribing ? (
                  'Unsubscribing…'
                ) : isSilentUnsub ? (
                  'Unsubscribe'
                ) : (
                  'Unsubscribe ↗'
                )}
              </button>
            </div>
          );
        })()}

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

      {message.calendarInvite && (
        <div className="shrink-0 px-7 pt-4 pb-1">
          <CalendarInviteCard
            messageId={message.id}
            invite={message.calendarInvite}
            onRespond={respondCalendarInvite}
            onOpenAttachment={handleOpenAttachment}
          />
        </div>
      )}

      <div className={fillAvailableHeight ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col'}>
        {showingHtml ? (
          <>
            <iframe
              sandbox="allow-popups"
              srcDoc={srcDoc}
              style={estimatedHeight !== null ? { height: `${estimatedHeight}px` } : undefined}
              className={
                estimatedHeight !== null
                  ? 'w-full border-0'
                  : fillAvailableHeight
                    ? 'min-h-[360px] w-full flex-1 border-0'
                    : sanitized?.isRichHtml
                      ? 'h-[640px] w-full border-0'
                      : 'h-[400px] w-full border-0'
              }
              title={`Email body from ${senderName}`}
            />
            {sanitized?.hasQuotedHtml && (
              <div className="shrink-0 px-7 pb-4">
                <button
                  type="button"
                  data-testid="toggle-quoted-btn"
                  onClick={() => setShowQuoted((prev) => !prev)}
                  aria-expanded={showQuoted}
                  className="inline-flex h-6 items-center gap-1.5 rounded-[5px] bg-black/[0.045] px-2 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.08] hover:text-neutral-800 dark:bg-white/[0.06] dark:text-[#8E9099] dark:hover:bg-white/[0.1] dark:hover:text-[#E4E5E9]"
                >
                  <span aria-hidden="true" className="tracking-[0.12em]">
                    •••
                  </span>
                  <span>{showQuoted ? 'Hide quoted history' : 'Show quoted history'}</span>
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="max-w-[736px] px-7 py-5">
            <div className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.65] text-neutral-800 dark:text-[#E4E5E9]">
              {cleanedPlain ? cleanedPlain.mainText : message.bodyText || '(Empty message)'}
            </div>
            {cleanedPlain?.hiddenText && (
              <div className="mt-3">
                <button
                  type="button"
                  data-testid="toggle-quoted-btn"
                  onClick={() => setShowQuoted((prev) => !prev)}
                  aria-expanded={showQuoted}
                  className="inline-flex h-6 items-center gap-1.5 rounded-[5px] bg-black/[0.045] px-2 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.08] hover:text-neutral-800 dark:bg-white/[0.06] dark:text-[#8E9099] dark:hover:bg-white/[0.1] dark:hover:text-[#E4E5E9]"
                >
                  <span aria-hidden="true" className="tracking-[0.12em]">
                    •••
                  </span>
                  <span>
                    {showQuoted
                      ? `Hide ${cleanedPlain.hiddenLabel}`
                      : `Show ${cleanedPlain.hiddenLabel}`}
                  </span>
                </button>
                {showQuoted && (
                  <div
                    data-testid="expanded-quoted-text"
                    className="mt-2.5 whitespace-pre-wrap break-words border-l-2 border-black/[0.1] pl-3 text-[12.5px] leading-[1.55] text-neutral-500 dark:border-white/[0.12] dark:text-[#8E9099]"
                  >
                    {cleanedPlain.hiddenText}
                  </div>
                )}
              </div>
            )}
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

interface ReaderActionButtonProps {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  tone?: 'default' | 'accent' | 'amber' | 'danger';
  buttonStyle?: CSSProperties;
  tooltipAlign?: 'left' | 'center' | 'right';
  hideTooltip?: boolean;
  ariaPressed?: boolean;
  ariaExpanded?: boolean;
  ariaHaspopup?: 'dialog' | 'menu';
  testId?: string;
  children: ReactNode;
}

function ReaderActionButton({
  label,
  shortcut,
  onClick,
  disabled = false,
  active = false,
  tone = 'default',
  buttonStyle,
  tooltipAlign = 'center',
  hideTooltip = false,
  ariaPressed,
  ariaExpanded,
  ariaHaspopup,
  testId,
  children,
}: ReaderActionButtonProps) {
  let toneClasses: string;
  if (buttonStyle) {
    toneClasses = 'hover:brightness-110';
  } else if (active) {
    switch (tone) {
      case 'amber':
        toneClasses =
          'bg-amber-500/14 text-amber-500 hover:bg-amber-500/20 dark:bg-amber-400/16 dark:text-amber-400';
        break;
      case 'accent':
        toneClasses = 'bg-[#5E6AD2]/16 text-[#4752B8] dark:bg-[#717CE6]/24 dark:text-[#C0C6FF]';
        break;
      default:
        toneClasses = 'bg-black/[0.08] text-neutral-950 dark:bg-white/[0.12] dark:text-white';
        break;
    }
  } else {
    switch (tone) {
      case 'accent':
        toneClasses =
          'text-[#5E6AD2] hover:bg-[#5E6AD2]/12 hover:text-[#4752B8] dark:text-[#8B95F6] dark:hover:bg-[#717CE6]/18 dark:hover:text-[#B8C0FF]';
        break;
      case 'amber':
        toneClasses =
          'text-neutral-500 hover:bg-amber-500/12 hover:text-amber-700 dark:text-[#8E9099] dark:hover:bg-amber-500/15 dark:hover:text-amber-300';
        break;
      case 'danger':
        toneClasses =
          'text-neutral-500 hover:bg-red-500/10 hover:text-red-600 dark:text-[#8E9099] dark:hover:bg-red-500/15 dark:hover:text-red-400';
        break;
      default:
        toneClasses =
          'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-white';
        break;
    }
  }

  const alignClass =
    tooltipAlign === 'left'
      ? 'left-0'
      : tooltipAlign === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  return (
    <span className="group/tip relative inline-flex">
      <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-pressed={ariaPressed}
        aria-expanded={ariaExpanded}
        aria-haspopup={ariaHaspopup}
        style={buttonStyle}
        className={`inline-flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors disabled:cursor-default disabled:opacity-40 ${toneClasses}`}
      >
        {children}
      </button>
      {!hideTooltip && !disabled && (
        <span
          role="tooltip"
          className={`pointer-events-none absolute top-full z-40 mt-1.5 inline-flex items-center gap-1.5 whitespace-nowrap rounded-[6px] bg-neutral-900 px-2 py-1 text-[11px] font-medium leading-none text-white opacity-0 shadow-[0_4px_12px_rgba(0,0,0,0.18)] transition-all duration-100 ease-out delay-75 -translate-y-0.5 group-hover/tip:translate-y-0 group-hover/tip:opacity-100 group-focus-within/tip:translate-y-0 group-focus-within/tip:opacity-100 dark:bg-[#26272D] dark:text-[#F4F5F8] dark:shadow-[0_6px_18px_rgba(0,0,0,0.55)] dark:ring-1 dark:ring-white/[0.12] ${alignClass}`}
        >
          <span>{label}</span>
          {shortcut && (
            <kbd className="rounded bg-white/[0.16] px-1 py-[2px] font-mono text-[9.5px] leading-none text-white/85 dark:bg-white/[0.1] dark:text-[#C5C7D0]">
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </span>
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
  const [openPopover, setOpenPopover] = useState<'why' | 'move' | 'snooze' | 'flag' | null>(null);
  const [moveScope, setMoveScope] = useState<'address' | 'domain'>('address');
  const [isMoving, setIsMoving] = useState(false);
  const [customSnoozeValue, setCustomSnoozeValue] = useState('');
  const [isSnoozing, setIsSnoozing] = useState(false);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<number, boolean>>({});
  const [middleExpanded, setMiddleExpanded] = useState(false);
  const [focusedMessageId, setFocusedMessageId] = useState<number | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<number | null>(null);
  const messageRefs = useRef<Map<number, HTMLElement>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const activeView = useMailStore((s) => s.activeView);
  const archiveThreads = useMailStore((s) => s.archiveThreads);
  const starThreads = useMailStore((s) => s.starThreads);
  const markThreadsRead = useMailStore((s) => s.markThreadsRead);
  const trashThreads = useMailStore((s) => s.trashThreads);
  const markThreadsSpam = useMailStore((s) => s.markThreadsSpam);
  const restoreThreadsToInbox = useMailStore((s) => s.restoreThreadsToInbox);
  const snoozeThreads = useMailStore((s) => s.snoozeThreads);
  const unsnoozeThreads = useMailStore((s) => s.unsnoozeThreads);
  const printThread = useMailStore((s) => s.printThread);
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
  const isStarred =
    messages.length > 0 ? messages.some((m) => m.isStarred) : Boolean(summary?.isStarred);
  const activeFlagColor: FlagColor | null = isStarred
    ? ([...messages].reverse().find((m) => m.isStarred)?.flagColor ??
      summary?.flagColor ??
      DEFAULT_FLAG_COLOR)
    : null;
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
  const allExpanded = messages.length > 0 && expandedCount === messages.length;
  const latestMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const activeTimelineMessageId = focusedMessageId ?? latestMessage?.id ?? null;
  const showInlineComposer = Boolean(composer && composer.inlineThreadId === threadId);
  const isDraftingReply = detail !== null && draftingReplyThreadId === detail.id;

  const isSelfMessage = (msg: MessageDetail): boolean =>
    selfAddresses.has(msg.fromAddr.trim().toLowerCase());

  const hasMiddleBundle = messages.length >= 4 && !middleExpanded;
  const bundledMiddleMessages = hasMiddleBundle ? messages.slice(1, messages.length - 2) : [];
  const bundledAttachmentCount = bundledMiddleMessages.reduce(
    (sum, m) => sum + (m.attachments.length || (m.hasAttachments ? 1 : 0)),
    0,
  );
  const bundledDateSpan =
    bundledMiddleMessages.length > 0
      ? (() => {
          const first = formatShortDate(bundledMiddleMessages[0]?.date ?? 0);
          const last = formatShortDate(
            bundledMiddleMessages[bundledMiddleMessages.length - 1]?.date ?? 0,
          );
          if (!first && !last) return '';
          return first === last ? first : `${first} – ${last}`;
        })()
      : '';

  function handleJumpToMessage(msgId: number, index: number) {
    if (hasMiddleBundle && index >= 1 && index <= messages.length - 3) {
      setMiddleExpanded(true);
    }
    setExpandedOverrides((prev) => ({ ...prev, [msgId]: true }));
    setFocusedMessageId(msgId);
    setHighlightedMessageId(msgId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMessageId(null);
    }, 1600);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        messageRefs.current.get(msgId)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
  }

  function handleToggleExpandAll() {
    if (allExpanded) {
      const next: Record<number, boolean> = {};
      messages.forEach((m, i) => {
        next[m.id] = i === messages.length - 1;
      });
      setExpandedOverrides(next);
      setMiddleExpanded(false);
    } else {
      const next: Record<number, boolean> = {};
      for (const m of messages) {
        next[m.id] = true;
      }
      setExpandedOverrides(next);
      setMiddleExpanded(true);
    }
  }

  const snoozedUntil = detail?.snoozedUntil ?? summary?.snoozedUntil ?? null;
  const isSnoozed = activeView === 'snoozed' || Boolean(snoozedUntil && snoozedUntil > Date.now());
  const snoozePresets = openPopover === 'snooze' ? getSnoozePresets() : [];
  const customSnoozeParsed = customSnoozeValue ? new Date(customSnoozeValue).getTime() : Number.NaN;
  const customSnoozeTimestamp =
    Number.isFinite(customSnoozeParsed) && customSnoozeParsed > Date.now()
      ? customSnoozeParsed
      : null;

  function handleToggleSnoozePopover() {
    setOpenPopover((prev) => {
      if (prev === 'snooze') {
        return null;
      }
      if (!customSnoozeValue) {
        const defaultTarget = new Date();
        defaultTarget.setDate(defaultTarget.getDate() + 1);
        defaultTarget.setHours(9, 0, 0, 0);
        setCustomSnoozeValue(toLocalDateTimeInputValue(defaultTarget));
      }
      return 'snooze';
    });
  }

  async function handleSnoozeUntil(timestampMs: number) {
    if (isSnoozing || !Number.isFinite(timestampMs) || timestampMs <= Date.now()) {
      return;
    }
    setIsSnoozing(true);
    try {
      await snoozeThreads([threadId], timestampMs);
      setOpenPopover(null);
    } finally {
      setIsSnoozing(false);
    }
  }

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

  const unsnoozeButton = (
    <ReaderActionButton
      testId="reader-unsnooze"
      label="Unsnooze — move back to Inbox"
      tone="accent"
      active
      onClick={() => void unsnoozeThreads([threadId])}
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
        <circle cx="8" cy="8" r="5.75" />
        <path d="M8 4.75V8l2.25 1.5" />
      </svg>
    </ReaderActionButton>
  );

  const restoreInboxIcon = (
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
      <path d="M2.25 9.25h3.25l1 1.5h3l1-1.5h3.25" />
      <path d="M3.25 3.5h9.5l1 5.75v3a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-3l1-5.75Z" />
      <path d="M8 5.25v3m0 0-1.5-1.5M8 8.25l1.5-1.5" />
    </svg>
  );

  return (
    <>
      <header className="shrink-0 border-b border-black/[0.06] bg-white dark:border-white/[0.07] dark:bg-[#141518]">
        <div
          data-testid="reader-toolbar"
          className="flex items-center justify-between gap-2 border-b border-black/[0.05] px-6 py-1.5 dark:border-white/[0.06]"
        >
          <div className="flex shrink-0 items-center gap-0.5">
            <ReaderActionButton
              testId="reader-reply"
              label="Reply"
              shortcut="R"
              tooltipAlign="left"
              disabled={!latestMessage}
              active={showInlineComposer && composer?.mode === 'reply'}
              onClick={() => {
                if (latestMessage) {
                  void openReplyComposer(latestMessage.id, 'reply');
                }
              }}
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
            </ReaderActionButton>

            <ReaderActionButton
              testId="reader-reply-all"
              label="Reply all"
              shortcut="A"
              tooltipAlign="left"
              disabled={!latestMessage}
              active={showInlineComposer && composer?.mode === 'reply-all'}
              onClick={() => {
                if (latestMessage) {
                  void openReplyComposer(latestMessage.id, 'reply-all');
                }
              }}
            >
              <svg
                aria-hidden="true"
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5.5 4.25 2 7.75l3.5 3.5" />
                <path d="M8.5 4.25 5 7.75l3.5 3.5" />
                <path d="M5.25 7.75h4.5a3.75 3.75 0 0 1 3.75 3.75v.75" />
              </svg>
            </ReaderActionButton>

            <ReaderActionButton
              testId="reader-forward"
              label="Forward"
              shortcut="F"
              disabled={!latestMessage}
              active={showInlineComposer && composer?.mode === 'forward'}
              onClick={() => {
                if (latestMessage) {
                  void openReplyComposer(latestMessage.id, 'forward');
                }
              }}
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
            </ReaderActionButton>

            <ReaderActionButton
              testId="reader-draft-reply"
              label={isDraftingReply ? 'Drafting reply…' : 'Draft reply'}
              tone="accent"
              active={isDraftingReply}
              disabled={!latestMessage || !detail || isDraftingReply}
              onClick={() => {
                if (latestMessage && detail) {
                  void openSmartDraftReply(latestMessage.id, detail.id);
                }
              }}
            >
              <svg
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${isDraftingReply ? 'animate-pulse' : ''}`}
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
            </ReaderActionButton>
          </div>

          <div ref={controlsRef} className="relative flex shrink-0 items-center gap-0.5">
            {activeView === 'spam' ? (
              <ReaderActionButton
                testId="reader-not-junk"
                label="Not junk — move to Inbox"
                tone="accent"
                active
                onClick={() => void restoreThreadsToInbox([threadId])}
              >
                {restoreInboxIcon}
              </ReaderActionButton>
            ) : activeView === 'trash' || activeView === 'archive' ? (
              <ReaderActionButton
                testId="reader-restore-inbox"
                label={activeView === 'trash' ? 'Restore to Inbox' : 'Move to Inbox'}
                tone="accent"
                active
                onClick={() => void restoreThreadsToInbox([threadId])}
              >
                {restoreInboxIcon}
              </ReaderActionButton>
            ) : activeView === 'snoozed' ? (
              unsnoozeButton
            ) : (
              <ReaderActionButton
                testId="reader-archive"
                label="Archive"
                shortcut="E"
                onClick={() => void archiveThreads([threadId])}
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
              </ReaderActionButton>
            )}

            {isSnoozed && activeView !== 'snoozed' ? (
              unsnoozeButton
            ) : !isSnoozed && activeView !== 'trash' && activeView !== 'spam' ? (
              <ReaderActionButton
                testId="reader-snooze-trigger"
                label="Snooze"
                shortcut="H"
                active={openPopover === 'snooze'}
                hideTooltip={openPopover === 'snooze'}
                ariaExpanded={openPopover === 'snooze'}
                ariaHaspopup="dialog"
                onClick={handleToggleSnoozePopover}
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
                  <circle cx="8" cy="8" r="5.75" />
                  <path d="M8 4.75V8l2.25 1.5" />
                </svg>
              </ReaderActionButton>
            ) : null}

            <ReaderActionButton
              testId="reader-flag"
              label={
                activeFlagColor ? `Flagged (${FLAG_COLOR_META[activeFlagColor].label})` : 'Flag'
              }
              shortcut="S"
              active={isStarred || openPopover === 'flag'}
              hideTooltip={openPopover === 'flag'}
              buttonStyle={
                activeFlagColor
                  ? {
                      color: FLAG_COLOR_META[activeFlagColor].dotHex,
                      backgroundColor: FLAG_COLOR_META[activeFlagColor].tintBg,
                    }
                  : undefined
              }
              ariaPressed={isStarred}
              ariaExpanded={openPopover === 'flag'}
              ariaHaspopup="dialog"
              onClick={() => setOpenPopover((prev) => (prev === 'flag' ? null : 'flag'))}
            >
              <svg
                aria-hidden="true"
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill={isStarred ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3.5 13.75V2.75" />
                <path d="M3.5 3.25h8.25l-1.5 2.75 1.5 2.75H3.5" />
              </svg>
            </ReaderActionButton>

            <ReaderActionButton
              testId="reader-toggle-read"
              label={isUnread ? 'Mark as read' : 'Mark as unread'}
              shortcut="U"
              onClick={() => void markThreadsRead([threadId], isUnread)}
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
            </ReaderActionButton>

            {activeView !== 'spam' && activeView !== 'trash' && (
              <ReaderActionButton
                testId="reader-mark-junk"
                label="Mark as junk"
                tone="amber"
                onClick={() => void markThreadsSpam([threadId])}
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
              </ReaderActionButton>
            )}

            {activeView !== 'trash' && (
              <ReaderActionButton
                testId="reader-delete"
                label="Delete"
                shortcut="#"
                tone="danger"
                onClick={() => void trashThreads([threadId])}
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
              </ReaderActionButton>
            )}

            <ReaderActionButton
              testId="reader-print-btn"
              label="Print / Save PDF"
              shortcut="⌘P"
              tooltipAlign="right"
              onClick={() => void printThread(threadId)}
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
                <path d="M4.5 5.5V2.75a.5.5 0 0 1 .5-.5h6a.5.5 0 0 1 .5.5V5.5" />
                <path d="M4.5 11.25H3a1 1 0 0 1-1-1v-3.5A1.25 1.25 0 0 1 3.25 5.5h9.5A1.25 1.25 0 0 1 14 6.75v3.5a1 1 0 0 1-1 1h-1.5" />
                <rect x="4.5" y="9.25" width="7" height="4.5" rx="0.5" />
              </svg>
            </ReaderActionButton>

            <span
              aria-hidden="true"
              className="mx-1 h-4 w-px bg-black/[0.08] dark:bg-white/[0.09]"
            />

            <ReaderActionButton
              testId="reader-why"
              label="Why is this here?"
              tooltipAlign="right"
              active={openPopover === 'why'}
              hideTooltip={openPopover === 'why'}
              ariaExpanded={openPopover === 'why'}
              ariaHaspopup="dialog"
              onClick={() => setOpenPopover((prev) => (prev === 'why' ? null : 'why'))}
            >
              <span className="text-[12px] font-semibold leading-none">?</span>
            </ReaderActionButton>

            <ReaderActionButton
              testId="reader-move"
              label="Move sender to…"
              shortcut="M"
              tooltipAlign="right"
              disabled={!primarySenderAddr}
              active={openPopover === 'move'}
              hideTooltip={openPopover === 'move'}
              ariaExpanded={openPopover === 'move'}
              ariaHaspopup="dialog"
              onClick={() => setOpenPopover((prev) => (prev === 'move' ? null : 'move'))}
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
                <path d="M2.25 4.25a1 1 0 0 1 1-1h3l1.35 1.5h5.15a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-7.5Z" />
                <path d="M6.25 8.75h3.5M8.25 7.25 9.75 8.75l-1.5 1.5" />
              </svg>
            </ReaderActionButton>

            {openPopover === 'flag' && (
              <div
                role="dialog"
                aria-label="Flag conversation"
                data-testid="flag-color-popover"
                className="animate-modal-in absolute top-9 right-0 z-30 w-52 rounded-[10px] bg-white p-2 text-left shadow-[0_12px_36px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_16px_44px_rgba(0,0,0,0.6)] dark:ring-white/[0.1]"
              >
                <div className="px-2 pt-0.5 pb-1.5 text-[11.5px] font-semibold text-neutral-900 dark:text-neutral-100">
                  Flag conversation
                </div>
                <div className="space-y-0.5">
                  {FLAG_COLORS.map((color) => {
                    const meta = FLAG_COLOR_META[color];
                    const isCurrent = activeFlagColor === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        data-testid={`reader-flag-color-${color}`}
                        onClick={() => {
                          setOpenPopover(null);
                          void starThreads([threadId], true, color);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                          isCurrent
                            ? 'bg-black/[0.06] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-white'
                            : 'text-neutral-800 hover:bg-black/[0.045] dark:text-neutral-200 dark:hover:bg-white/[0.07]'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                            style={{ backgroundColor: meta.dotHex }}
                          />
                          <span>{meta.label}</span>
                        </span>
                        {isCurrent && (
                          <span className="text-[11px] text-neutral-400 dark:text-[#8E9099]">
                            ✓
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {isStarred && (
                  <div className="mt-1.5 border-t border-black/[0.06] pt-1.5 dark:border-white/[0.07]">
                    <button
                      type="button"
                      data-testid="reader-flag-clear"
                      onClick={() => {
                        setOpenPopover(null);
                        void starThreads([threadId], false, null);
                      }}
                      className="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-left text-[12px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.045] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-white"
                    >
                      <span>Remove flag</span>
                      <kbd className="font-mono text-[10px] opacity-75">S</kbd>
                    </button>
                  </div>
                )}
              </div>
            )}

            {openPopover === 'snooze' && (
              <div
                role="dialog"
                aria-label="Snooze conversation"
                className="animate-modal-in absolute top-9 right-0 z-30 w-72 rounded-[10px] bg-white p-2.5 text-left shadow-[0_12px_36px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.08] dark:bg-[#1C1D21] dark:shadow-[0_16px_44px_rgba(0,0,0,0.6)] dark:ring-white/[0.1]"
              >
                <div className="px-2 pt-0.5 pb-1.5 text-[11.5px] font-semibold text-neutral-900 dark:text-neutral-100">
                  Snooze until…
                </div>
                <div className="space-y-0.5">
                  {snoozePresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={isSnoozing}
                      onClick={() => void handleSnoozeUntil(preset.getTimestamp())}
                      className="flex w-full items-center justify-between gap-3 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] text-neutral-800 transition-colors hover:bg-black/[0.045] disabled:opacity-55 dark:text-neutral-200 dark:hover:bg-white/[0.07]"
                    >
                      <span className="font-medium">{preset.label}</span>
                      <span className="tabular-nums text-[11.5px] text-neutral-400 dark:text-[#7E818B]">
                        {preset.sublabel}
                      </span>
                    </button>
                  ))}
                </div>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (customSnoozeTimestamp !== null) {
                      void handleSnoozeUntil(customSnoozeTimestamp);
                    }
                  }}
                  className="mt-2 border-t border-black/[0.06] pt-2 dark:border-white/[0.07]"
                >
                  <div className="mb-1.5 px-0.5 text-[11px] font-medium text-neutral-400 dark:text-[#7E818B]">
                    Pick date &amp; time
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="datetime-local"
                      aria-label="Custom snooze date and time"
                      value={customSnoozeValue}
                      min={toLocalDateTimeInputValue(new Date())}
                      onChange={(event) => setCustomSnoozeValue(event.target.value)}
                      className="h-7 min-w-0 flex-1 rounded-[6px] border border-black/[0.1] bg-white px-2 text-[11.5px] tabular-nums text-neutral-800 outline-none transition-colors focus:border-[#5E6AD2] dark:border-white/[0.12] dark:bg-[#141518] dark:text-[#E4E5E9] dark:focus:border-[#717CE6]"
                    />
                    <button
                      type="submit"
                      disabled={isSnoozing || customSnoozeTimestamp === null}
                      className="inline-flex h-7 shrink-0 items-center rounded-[6px] bg-[#5E6AD2] px-2.5 text-[11.5px] font-medium text-white transition-colors hover:bg-[#4F5BC3] disabled:cursor-default disabled:opacity-45 dark:bg-[#6672E2] dark:hover:bg-[#7480EA]"
                    >
                      Set
                    </button>
                  </div>
                </form>
              </div>
            )}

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

        <div className="px-7 py-3.5">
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
            {isSnoozed && snoozedUntil && (
              <span className="inline-flex items-center gap-1 rounded-[5px] bg-amber-500/[0.1] px-1.5 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-inset ring-amber-500/20 dark:bg-amber-400/[0.12] dark:text-amber-300 dark:ring-amber-400/22">
                <svg
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="8" r="5.75" />
                  <path d="M8 4.75V8l2.25 1.5" />
                </svg>
                <span>Snoozed until {formatSnoozeUntil(snoozedUntil)}</span>
              </span>
            )}
            {messages.length > 1 && (
              <>
                <span className="tabular-nums text-[11.5px] text-neutral-400 dark:text-[#6B6E78]">
                  {messages.length} messages
                </span>
                <button
                  type="button"
                  data-testid="toggle-expand-all"
                  onClick={handleToggleExpandAll}
                  className="rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-[#8E9099] dark:hover:bg-white/[0.07] dark:hover:text-[#E4E5E9]"
                >
                  {allExpanded ? 'Collapse earlier' : 'Expand all'}
                </button>
              </>
            )}
          </div>
        </div>

        {messages.length >= 4 && (
          <nav
            data-testid="thread-timeline"
            aria-label="Conversation timeline"
            className="flex items-center gap-1.5 overflow-x-auto border-t border-black/[0.05] bg-[#FAFAFB]/70 px-7 py-2 dark:border-white/[0.06] dark:bg-[#111216]/70"
          >
            {messages.map((msg, index) => {
              const self = isSelfMessage(msg);
              const isCurrent = msg.id === activeTimelineMessageId;
              const hasAtt = msg.hasAttachments || msg.attachments.length > 0;
              const attTitle =
                msg.attachments.length > 0
                  ? ` · ${msg.attachments.map((a) => a.filename || 'attachment').join(', ')}`
                  : hasAtt
                    ? ' · Attachment'
                    : '';
              return (
                <button
                  key={msg.id}
                  type="button"
                  data-testid={`timeline-turn-${index + 1}`}
                  onClick={() => handleJumpToMessage(msg.id, index)}
                  aria-current={isCurrent ? 'step' : undefined}
                  title={`#${index + 1} ${self ? 'You' : msg.fromName || msg.fromAddr} (${formatFullDate(msg.date)})${attTitle}`}
                  className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[5px] px-2 text-[11px] tabular-nums transition-colors ${
                    isCurrent
                      ? 'bg-[#5E6AD2]/12 font-medium text-[#4752B8] ring-1 ring-inset ring-[#5E6AD2]/30 dark:bg-[#717CE6]/20 dark:text-[#C0C6FF] dark:ring-[#717CE6]/35'
                      : 'bg-white text-neutral-600 ring-1 ring-inset ring-black/[0.07] hover:bg-neutral-50 hover:text-neutral-950 dark:bg-white/[0.04] dark:text-[#9A9CA5] dark:ring-white/[0.08] dark:hover:bg-white/[0.09] dark:hover:text-white'
                  }`}
                >
                  <span className="font-mono text-[10px] opacity-65">#{index + 1}</span>
                  <span className={self ? 'font-medium text-[#4752B8] dark:text-[#A9B1FA]' : ''}>
                    {getShortSenderLabel(msg.fromName, msg.fromAddr, self)}
                  </span>
                  {msg.isStarred && (
                    <span
                      aria-hidden="true"
                      style={{ color: FLAG_COLOR_META[msg.flagColor ?? DEFAULT_FLAG_COLOR].dotHex }}
                      className="inline-flex items-center"
                    >
                      <svg
                        aria-hidden="true"
                        className="h-2.5 w-2.5"
                        viewBox="0 0 16 16"
                        fill="currentColor"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M3.5 13.75V2.75" />
                        <path d="M3.5 3.25h8.25l-1.5 2.75 1.5 2.75H3.5" />
                      </svg>
                    </span>
                  )}
                  {hasAtt && (
                    <svg
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 opacity-75"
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
                  <span className="text-[10.5px] opacity-65">{formatShortDate(msg.date)}</span>
                </button>
              );
            })}
          </nav>
        )}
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
            {(() => {
              const items: ReactNode[] = [];
              let prevDayKey = '';

              const renderMessageItem = (msg: MessageDetail, index: number) => {
                const isExpanded = expandedStates[index];
                const self = isSelfMessage(msg);
                const fillAvailableHeight =
                  !showInlineComposer && isExpanded && expandedCount === 1;
                const dayKey = getCalendarDayKey(msg.date);
                const showDayDivider =
                  messages.length > 1 &&
                  dayKey.length > 0 &&
                  prevDayKey.length > 0 &&
                  dayKey !== prevDayKey;
                prevDayKey = dayKey || prevDayKey;

                if (showDayDivider) {
                  items.push(
                    <div
                      key={`day-${msg.id}`}
                      className="flex shrink-0 items-center gap-3 bg-[#FAFAFB]/60 px-7 py-1.5 text-[10.5px] font-medium text-neutral-400 dark:bg-[#111216]/50 dark:text-[#6B6E78]"
                    >
                      <span
                        aria-hidden="true"
                        className="h-px flex-1 bg-black/[0.06] dark:bg-white/[0.06]"
                      />
                      <span className="tabular-nums">{formatDayDivider(msg.date)}</span>
                      <span
                        aria-hidden="true"
                        className="h-px flex-1 bg-black/[0.06] dark:bg-white/[0.06]"
                      />
                    </div>,
                  );
                }

                items.push(
                  <ConversationMessageCard
                    key={msg.id}
                    message={msg}
                    isExpanded={isExpanded}
                    isSelf={self}
                    canToggle={messages.length > 1}
                    fillAvailableHeight={fillAvailableHeight}
                    compactForReply={showInlineComposer}
                    highlighted={highlightedMessageId === msg.id}
                    cardRef={(el) => {
                      if (el) {
                        messageRefs.current.set(msg.id, el);
                      } else {
                        messageRefs.current.delete(msg.id);
                      }
                    }}
                    onToggleExpand={() => {
                      setFocusedMessageId(msg.id);
                      setExpandedOverrides((prev) => ({
                        ...prev,
                        [msg.id]: !isExpanded,
                      }));
                    }}
                  />,
                );
              };

              if (hasMiddleBundle) {
                const first = messages[0];
                if (first) {
                  renderMessageItem(first, 0);
                }
                items.push(
                  <div
                    key="middle-bundle"
                    className="shrink-0 border-b border-black/[0.05] px-7 py-2 dark:border-white/[0.06]"
                  >
                    <button
                      type="button"
                      data-testid="thread-middle-bundle"
                      onClick={() => setMiddleExpanded(true)}
                      className="flex w-full items-center justify-center gap-2 rounded-[7px] border border-dashed border-black/[0.12] bg-black/[0.015] px-3 py-1.5 text-[11.5px] font-medium text-neutral-500 transition-colors hover:border-black/[0.2] hover:bg-black/[0.035] hover:text-neutral-900 dark:border-white/[0.12] dark:bg-white/[0.02] dark:text-[#8E9099] dark:hover:border-white/[0.22] dark:hover:bg-white/[0.05] dark:hover:text-[#E4E5E9]"
                    >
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
                        <path d="m4 6 4 4 4-4" />
                      </svg>
                      <span>
                        Show {bundledMiddleMessages.length} earlier{' '}
                        {bundledMiddleMessages.length === 1 ? 'message' : 'messages'}
                        {bundledDateSpan ? ` · ${bundledDateSpan}` : ''}
                        {bundledAttachmentCount > 0
                          ? ` · ${bundledAttachmentCount} ${bundledAttachmentCount === 1 ? 'attachment' : 'attachments'}`
                          : ''}
                      </span>
                    </button>
                  </div>,
                );
                for (let i = messages.length - 2; i < messages.length; i += 1) {
                  const m = messages[i];
                  if (m) {
                    renderMessageItem(m, i);
                  }
                }
              } else {
                messages.forEach((msg, index) => {
                  renderMessageItem(msg, index);
                });
              }

              return items;
            })()}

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
  const folderThreads = useMailStore((s) => s.folderThreads);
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
    for (const list of Object.values(folderThreads)) {
      const found = list.find((t) => t.id === selectedThreadId);
      if (found) {
        return found;
      }
    }
    const fromSearch = searchResults.find((t) => t.id === selectedThreadId);
    if (fromSearch) {
      return fromSearch;
    }
    return null;
  }, [
    personalThreads,
    stackGroups,
    starredThreads,
    folderThreads,
    searchResults,
    selectedThreadId,
  ]);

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
